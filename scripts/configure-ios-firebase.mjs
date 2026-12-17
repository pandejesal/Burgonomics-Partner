import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// SwiftPM names a path package after its last folder, so the plugin's "app-check"
// collides with github.com/google/app-check, which firebase-ios-sdk depends on, and
// the package graph cannot resolve. Build from a copy under a folder of its own.
const appCheckPlugin = 'node_modules/@capacitor-firebase/app-check';
const appCheckCopy = 'LocalPackages/capacitor-firebase-app-check';

// firebase-ios-sdk is pinned with `.exact`, not `.upToNextMajor(from:)`.
//
// The old `.upToNextMajor(from: "12.7.0")` admitted any 12.x release, so every
// `xcodebuild -resolvePackageDependencies` on a machine without a committed
// Package.resolved could resolve a different Firebase SDK than the build that
// was tested -- silent checkout drift with no diff to review.
//
// 12.7.0 is the version this app already declared and builds with; the customer
// app's generator declares the same constant, so both apps resolve one SDK.
export const FIREBASE_IOS_SDK_VERSION = '12.7.0';
const FIREBASE_IOS_SDK_URL = 'https://github.com/firebase/firebase-ios-sdk.git';

/**
 * Matches the whole requirement on the Firebase package (any SwiftPM form:
 * `.upToNextMajor(from:)`, `.upToNextMinor(from:)`, `.exact(...)`, `from:`,
 * `exact:`, branch/revision) so it can be normalised in place. Lazy up to `),`,
 * which is what stops the first `)` of `.upToNextMajor(from: "12.7.0")` from
 * ending the match early.
 */
const FIREBASE_REQUIREMENT =
  /(\.package\(url: "https:\/\/github\.com\/firebase\/firebase-ios-sdk\.git",\s*)([^\n]*?)(\),)/;

export function configurePackage(source) {
  let result = source;
  if (FIREBASE_REQUIREMENT.test(result)) {
    result = result.replace(
      FIREBASE_REQUIREMENT,
      (_match, prefix, _requirement, suffix) => `${prefix}.exact("${FIREBASE_IOS_SDK_VERSION}")${suffix}`,
    );
  } else if (result.includes('firebase-ios-sdk.git')) {
    // A requirement exists in a shape this script cannot pin, so the build would
    // silently keep whatever range it declares. Refuse instead of guessing.
    throw new Error(
      'ios/App/CapApp-SPM/Package.swift declares firebase-ios-sdk in an unrecognised form; ' +
        `expected a single .package(url: "${FIREBASE_IOS_SDK_URL}", .exact("${FIREBASE_IOS_SDK_VERSION}")) line.`,
    );
  } else {
    result = result.replace(
      '    dependencies: [',
      `    dependencies: [\n        .package(url: "${FIREBASE_IOS_SDK_URL}", .exact("${FIREBASE_IOS_SDK_VERSION}")),`,
    );
  }
  for (const name of ['FirebaseCore', 'FirebaseMessaging']) {
    if (!result.includes(`.product(name: "${name}"`)) result = result.replace('            dependencies: [', `            dependencies: [\n                .product(name: "${name}", package: "firebase-ios-sdk"),`);
  }
  return result.replace(`path: "../../../${appCheckPlugin}"`, `path: "../${appCheckCopy}"`);
}

export const GOOGLE_SERVICE_INFO_PLIST = 'ios/App/App/GoogleService-Info.plist';

/**
 * Fail closed on a fresh clone: GoogleService-Info.plist is gitignored, so
 * `cap sync ios` alone produces an Xcode project referencing a missing
 * resource. Generate from GOOGLE_SERVICE_INFO_PLIST_BASE64 when supplied,
 * keep an existing file, otherwise throw before any mutation.
 */
export function ensureGoogleServiceInfoPlist(env = process.env, plistPath = GOOGLE_SERVICE_INFO_PLIST, io = {}) {
  const read = io.read ?? ((p) => readFileSync(p, 'utf8'));
  const write = io.write ?? ((p, s) => writeFileSync(p, s, { mode: 0o600 }));
  const exists = io.exists ?? ((p) => existsSync(p));
  const encoded = env.GOOGLE_SERVICE_INFO_PLIST_BASE64;
  if (encoded) {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    if (!decoded.includes('<plist') || !decoded.includes('BUNDLE_ID')) {
      throw new Error('GOOGLE_SERVICE_INFO_PLIST_BASE64 must decode to a GoogleService-Info.plist');
    }
    write(plistPath, decoded);
    return 'generated';
  }
  if (exists(plistPath)) {
    if (!read(plistPath).includes('<plist')) {
      throw new Error(`${plistPath} exists but is not a plist -- refusing to continue with a broken Firebase configuration`);
    }
    return 'existing';
  }
  throw new Error(
    `${plistPath} is absent (fresh clone: it is gitignored). Supply GOOGLE_SERVICE_INFO_PLIST_BASE64 or place a real plist there -- refusing to configure a broken iOS Firebase build.`,
  );
}

function copyAppCheckPlugin() {
  const target = `ios/App/${appCheckCopy}`;
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(`${appCheckPlugin}/Package.swift`, `${target}/Package.swift`);
  cpSync(`${appCheckPlugin}/ios`, `${target}/ios`, { recursive: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    ensureGoogleServiceInfoPlist();
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
  const file = 'ios/App/CapApp-SPM/Package.swift';
  writeFileSync(file, configurePackage(readFileSync(file, 'utf8')));
  copyAppCheckPlugin();
}
