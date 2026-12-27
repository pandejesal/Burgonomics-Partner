'use strict';
// Static pins for the partner release pipeline's native config (2026-12-16):
// mac-build ordering, no unused fetch background mode, data-extraction
// exclusion, App Link path segmentation, capacitor.config drift, and the
// cert-verify script. Pure file reads -- no build, no Gradle.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { requirePythonInterpreter, resolvePythonInterpreter } = require('./python-runner.cjs');

let yaml;
try {
  yaml = require('js-yaml');
} catch {
  yaml = null;
}

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Parsed workflow YAML. js-yaml may decode the `on:` key as boolean true. */
function loadWorkflow(rel) {
  assert.ok(yaml, 'js-yaml not resolvable — cannot parse workflows statically');
  return yaml.load(read(rel));
}

function triggers(doc) {
  return doc.on !== undefined ? doc.on : doc[true];
}
test('mac-build.sh: configure-ios-firebase runs after cap sync ios', () => {
  const script = read('mac-build.sh');
  const sync = script.indexOf('npx cap sync ios');
  const configure = script.indexOf('node scripts/configure-ios-firebase.mjs');
  assert.ok(sync !== -1 && configure > sync, 'configure must follow cap sync ios');
});

test('partner Info.plist declares no unused fetch background mode', () => {
  const plist = read('ios/App/App/Info.plist');
  assert.ok(!/<string>fetch<\/string>/.test(plist), 'fetch background mode must not be declared');
  assert.ok(plist.includes('<string>remote-notification</string>'), 'remote-notification (FCM) must stay');
});

test('AndroidManifest excludes backup/transfer and segments App Link paths to the partner AASA set', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.ok(manifest.includes('android:dataExtractionRules="@xml/data_extraction_rules"'));
  const rules = read('android/app/src/main/res/xml/data_extraction_rules.xml');
  assert.ok(rules.includes('<cloud-backup>') && rules.includes('<device-transfer>'));
  const prefixes = [...new Set([...manifest.matchAll(/android:pathPrefix="([^"]+)"/g)].map((m) => m[1]))].sort();
  assert.deepEqual(prefixes, ['/orders/', '/tickets/']);
});

test('capacitor.config.json (when generated) does not drift from capacitor.config.ts', () => {
  const ts = read('capacitor.config.ts');
  const appId = /appId:\s*'([^']+)'/.exec(ts)[1];
  const webDir = /webDir:\s*'([^']+)'/.exec(ts)[1];
  const jsonPath = path.join(ROOT, 'capacitor.config.json');
  if (fs.existsSync(jsonPath)) {
    const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.strictEqual(json.appId, appId, 'generated capacitor.config.json appId drifted from the .ts source');
    assert.strictEqual(json.webDir, webDir, 'generated capacitor.config.json webDir drifted from the .ts source');
  }
});

test('partner Gradle hard-fails every build without valid Firebase config (preflight task)', () => {
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes("verifyMobileFirebaseConfig"), 'mobile preflight task missing');
  assert.ok(gradle.includes('RELEASE_CERT_SHA256'), 'release cert pin support missing');
});

test('verify-release-cert.sh fails closed without a 64-hex pin', () => {
  const script = read('scripts/verify-release-cert.sh');
  assert.ok(script.includes('RELEASE_CERT_SHA256'), 'pin env missing');
  assert.ok(script.includes('refusing to upload'), 'fail-closed upload refusal missing');
  assert.ok(script.includes('apksigner'), 'apksigner path missing');
});

test('verify-release-cert.sh hardens version-sorted apksigner, AAB-only keytool and dash-prefixed paths', () => {
  const code = read('scripts/verify-release-cert.sh')
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  assert.match(code, /must not start with '-/, 'dash-prefixed artifact paths must be refused');
  assert.match(code, /sort -V \| tail -n 1/, 'apksigner must be selected by version, newest last');
  const apkCase = code.slice(code.indexOf('*.apk)'), code.indexOf('*.aab)'));
  assert.ok(apkCase.includes('find_apksigner'), 'APK branch must use the version-sorted lookup');
  assert.ok(!/keytool\s+-printcert/.test(apkCase), 'keytool does not verify APK signature schemes; no APK fallback');
  const aabCase = code.slice(code.indexOf('*.aab)'));
  assert.match(aabCase, /keytool -printcert -jarfile/, 'the JAR-signed AAB is verified with keytool');
  assert.match(code, /unsupported release artifact type/, 'an unknown extension must fail closed');
});

// ---------------------------------------------------------------------------
// Signed-release gate + supply-chain pins (R4-F1/F4/F10/F11/F20, 2026-12-17).
// ---------------------------------------------------------------------------

test('release-aab gate mirrors the iOS distribution gate (input + variable + ref + environment)', () => {
  const ci = read('.github/workflows/ci.yml');
  // R4-F1: the boolean input used to be the only conjunct.
  const conjuncts = [
    [/inputs\.release_android == true/, 'release_android input'],
    [/vars\.ANDROID_RELEASE_ENABLED == 'true'/, 'ANDROID_RELEASE_ENABLED repository variable'],
    [
      /github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/,
      'default-branch ref check',
    ],
    [/environment: android-release/, 'named android-release environment'],
    [/group: android-release/, 'android-release concurrency group'],
    [/cancel-in-progress: false/, 'cancel-in-progress: false'],
  ];
  for (const [pattern, label] of conjuncts) {
    assert.match(ci, pattern, `release gate lost ${label}`);
  }
  // The strict preflight must be the first step of the job (exact-value Python),
  // and production preparation must come after it.
  const jobStart = ci.indexOf('  release-aab:');
  const strictAt = ci.indexOf('Verify approval, ref and enablement', jobStart);
  const prepareAt = ci.indexOf('prepare-native-config.mjs android', jobStart);
  assert.ok(strictAt !== -1, 'strict approval preflight missing');
  assert.ok(prepareAt !== -1 && strictAt < prepareAt, 'strict preflight must precede production preparation');
});

// ---------------------------------------------------------------------------
// W5-R4-F1 (2026-12-18): concurrency was documented as if it prevented
// duplicate build numbers. It does not: the bump is never committed, so two
// sequential dispatches from the same commit both read the same committed value
// and both derive committed + 1 + offset. With the default offset 0 that is the
// SAME candidate; the store rejects the second upload. Only an explicit
// version_offset > 0 (or a higher explicit version_code) distinguishes a repeat
// release from the same commit. This pins the corrected prose in the doc and in
// both signed workflows; bump-release-version.test.mjs pins the arithmetic.
// ---------------------------------------------------------------------------

test('release docs say concurrency only serialises runs; a repeat needs offset > 0', () => {
  const doc = read('NATIVE-RELEASE.md');
  assert.ok(
    !/keeps a queued second run from minting/i.test(doc),
    'the doc must not claim concurrency prevents a duplicate build number',
  );
  assert.match(doc, /concurrency only serialises/i, 'the doc must state what concurrency actually does');
  assert.match(doc, /same commit/i, 'the repeat-from-the-same-commit case must be named');
  assert.match(doc, /same candidate build number/i, 'the doc must say offset 0 yields the same candidate');
  assert.match(doc, /version_offset > 0/, 'the doc must name the explicit escape hatch');
  assert.match(doc, /rejects the duplicate/i, 'the doc must say the store rejects the duplicate');

  for (const relative of ['.github/workflows/ci.yml', '.github/workflows/ios-distribution.yml']) {
    const workflow = read(relative);
    assert.ok(
      !/would otherwise mint the same/i.test(workflow),
      `${relative}: the comment must not imply concurrency allocates distinct build numbers`,
    );
    assert.match(workflow, /serialises runs/i, `${relative}: the comment must say concurrency only serialises runs`);
    assert.match(workflow, /version_offset > 0/, `${relative}: the repeat-release procedure must be stated`);
    assert.match(workflow, /SAME candidate|SAME CURRENT_PROJECT_VERSION|SAME/, `${relative}: the same-commit hazard must be named`);
  }

  // The operator-facing input text must carry the same fact, not just a comment.
  for (const relative of ['.github/workflows/ci.yml', '.github/workflows/ios-distribution.yml']) {
    const inputs = (triggers(loadWorkflow(relative)).workflow_dispatch || {}).inputs || {};
    const offset = String((inputs.version_offset || {}).description || '');
    const code = String((inputs.version_code || {}).description || '');
    assert.match(offset, /repeat release from the same commit/i, `${relative}: version_offset description must name a repeat release`);
    assert.match(offset, /> 0/, `${relative}: version_offset description must require > 0 for a repeat`);
    assert.match(code, /repeat from the same commit/i, `${relative}: version_code description must warn about a repeat`);
  }
});

test('the dead org.gradle.java.home neutraliser is replaced by an absence check', () => {
  const ci = read('.github/workflows/ci.yml');
  // R4-F11: `sed -i '/^org.gradle.java.home=/d'` deleted nothing on a clean
  // checkout and hid a re-added pin. Comments may mention it; no executable
  // line may run it.
  const executable = ci
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  assert.ok(!/sed -i/.test(executable), 'the dead sed step must not come back');
  assert.match(ci, /Ensure no Windows-only org\.gradle\.java\.home pin/);
  assert.match(executable, /grep -q '\^org\.gradle\.java\.home=' android\/gradle\.properties/);
});

test('the Gradle wrapper verifies its distribution with a pinned SHA-256', () => {
  const wrapper = read('android/gradle/wrapper/gradle-wrapper.properties');
  const url = /distributionUrl=.*gradle-([0-9.]+)-all\.zip/.exec(wrapper);
  assert.ok(url, 'distributionUrl missing');
  const sha = /distributionSha256Sum=([0-9a-f]{64})/.exec(wrapper);
  assert.ok(sha, 'distributionSha256Sum must pin the declared distribution (64 lowercase hex)');
  assert.strictEqual(sha[1], 'ed1a8d686605fd7c23bdf62c7fc7add1c5b23b2bbc3721e661934ef4a4911d7c',
    'wrapper checksum changed; re-fetch <distributionUrl>.sha256 and update deliberately');
  assert.ok(wrapper.includes(`gradle-${url[1]}-all.zip`), 'checksum must describe the declared version');
});

test('MainActivity surfaces a failed Firebase initialisation instead of discarding it', () => {
  const java = read('android/app/src/main/java/com/burgonomics/partner/MainActivity.java');
  // R4-F10: `FirebaseApp.initializeApp(this);` alone meant a missing
  // google-services.json produced a shell that silently never got a push.
  assert.match(java, /FirebaseApp app = FirebaseApp\.initializeApp\(this\)/);
  assert.match(java, /app == null/);
  assert.match(java, /IllegalStateException/);
  assert.match(java, /Log\.e\(/);
});

test('the root clean task no longer uses the deprecated rootProject.buildDir', () => {
  const gradle = read('android/build.gradle');
  // R4-F20: `task clean(type: Delete) { delete rootProject.buildDir }`
  assert.ok(!/delete rootProject\.buildDir/.test(gradle), 'deprecated rootProject.buildDir accessor must be gone');
  assert.match(gradle, /tasks\.register\('clean', Delete\)/);
  assert.match(gradle, /delete rootProject\.layout\.buildDirectory/);
});

// ---------------------------------------------------------------------------
// Firebase Android SDK pins (2026-12-16). This app used to carry a
// firebase-bom:33.4.0 (messaging 24.0.2, app-check 18.0.0) while the Capacitor
// plugins request 25.0.1/19.0.1, so the declared graph was older than the
// resolved one and only Gradle's "highest wins" rule reconciled it. The BoM is
// gone; one variables.gradle pin now drives the app module AND both plugins.
// ---------------------------------------------------------------------------

const FIREBASE_PINS = {
  firebaseMessagingVersion: '25.0.1',
  firebaseAppCheckVersion: '19.0.1',
  firebaseAppCheckPlayIntegrityVersion: '19.0.1',
  firebaseAppCheckDebugVersion: '19.0.1',
};

/** The `firebase*Version = 'x.y.z'` entries declared by a variables.gradle. */
const firebasePins = (variablesGradle) =>
  Object.fromEntries(
    [...variablesGradle.matchAll(/^[ \t]*(firebase[A-Za-z]+Version)\s*=\s*'([^']+)'/gm)].map((m) => [m[1], m[2]]),
  );

/** Every Firebase dependency line of an app module, trimmed, without comments. */
const firebaseDependencyLines = (gradle) =>
  gradle
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(implementation|api)\s+"com\.google\.firebase:/.test(line));

/** Non-comment lines only: pins are asserted on code, never on prose. */
const codeLines = (text) =>
  text
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\/\/|#|\/\*|\*)/.test(line))
    .join('\n');

test('Firebase Android versions come from one variables.gradle pin with no BoM', () => {
  const variables = read('android/variables.gradle');
  const gradle = read('android/app/build.gradle');
  assert.deepStrictEqual(firebasePins(variables), FIREBASE_PINS);
  const gradleCode = codeLines(gradle);
  assert.ok(!/firebase-bom/.test(gradleCode), 'a BoM would re-pin the plugin modules behind this app');
  assert.ok(!/com\.google\.firebase:.*:\d/.test(gradleCode), 'no hardcoded Firebase version');

  const deps = firebaseDependencyLines(gradle);
  assert.strictEqual(deps.length, 3, `expected 3 Firebase dependencies, got ${deps.join('; ')}`);
  for (const dep of deps) {
    const variable = /"com\.google\.firebase:[a-z-]+:\$(firebase[A-Za-z]+Version)"/.exec(dep);
    assert.ok(variable, `${dep} must take its version from an ext property`);
    assert.ok(FIREBASE_PINS[variable[1]], `${dep} names an undeclared variable`);
  }
  // MainActivity imports com.google.firebase.FirebaseApp, and a plugin's
  // `implementation` dependencies are not on the app's compile classpath, so
  // firebase-messaging must stay a direct dependency of this module.
  assert.ok(
    deps.some((dep) => dep.includes('firebase-messaging:')),
    'firebase-messaging must remain a direct dependency for FirebaseApp',
  );
});

test("the Firebase pins equal the Capacitor plugins' own defaults", (t) => {
  const expectations = [
    ['node_modules/@capacitor/push-notifications/android/build.gradle', 'firebaseMessagingVersion'],
    ['node_modules/@capacitor-firebase/app-check/android/build.gradle', 'firebaseAppCheckPlayIntegrityVersion'],
    ['node_modules/@capacitor-firebase/app-check/android/build.gradle', 'firebaseAppCheckDebugVersion'],
  ];
  const available = expectations.filter(([relative]) => fs.existsSync(path.join(ROOT, relative)));
  if (available.length === 0) {
    t.skip('node_modules not installed; cannot cross-check the plugin defaults');
    return;
  }
  const pins = firebasePins(read('android/variables.gradle'));
  for (const [relative, key] of available) {
    const text = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    // The plugin reads rootProject.ext.<key> when present, otherwise this
    // literal. Our pin replaces the literal and must not change the version the
    // plugin was compiled against.
    const fallback = new RegExp(
      `${key}\\s*=\\s*project\\.hasProperty\\('${key}'\\)\\s*\\?\\s*rootProject\\.ext\\.${key}\\s*:\\s*'([^']+)'`,
    ).exec(text);
    assert.ok(fallback, `${key} not declared by ${relative}`);
    assert.strictEqual(pins[key], fallback[1], `${key} drifted from the plugin default`);
  }
});

test('the customer app declares the same Firebase pins and the same dependencies', (t) => {
  const sibling = path.resolve(ROOT, '..', 'burgonomics-foundation-core');
  const siblingVariables = path.join(sibling, 'android', 'variables.gradle');
  if (!fs.existsSync(siblingVariables)) {
    t.skip('customer app not checked out beside the partner app');
    return;
  }
  assert.deepStrictEqual(
    firebasePins(fs.readFileSync(siblingVariables, 'utf8')),
    FIREBASE_PINS,
    'both apps must pin one Firebase stack',
  );
  assert.deepStrictEqual(
    firebaseDependencyLines(fs.readFileSync(path.join(sibling, 'android', 'app', 'build.gradle'), 'utf8')),
    firebaseDependencyLines(read('android/app/build.gradle')),
    'both app modules must declare the same versioned Firebase dependencies',
  );
});

// ---------------------------------------------------------------------------
// iOS orientation + Firebase SPM pins.
//
// Orientation: this app is a landscape-capable console and has no Android
// screenOrientation lock (android/app/src/main/AndroidManifest.xml declares
// none), so its iPhone array keeps both landscape orientations. iPad keeps all
// four for App Review. The customer app is the opposite case (portrait-locked
// on both platforms) and its own suite pins that.
// ---------------------------------------------------------------------------

const plistArray = (plist, key) => {
  const keyIndex = plist.indexOf(`<key>${key}</key>`);
  assert.ok(keyIndex !== -1, `${key} missing from Info.plist`);
  const start = plist.indexOf('<array>', keyIndex);
  const end = plist.indexOf('</array>', start);
  assert.ok(start !== -1 && end > start, `${key} has no <array> block`);
  return [...plist.slice(start, end).matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1]);
};

test('partner orientation arrays match its unlocked Android build', () => {
  const plist = read('ios/App/App/Info.plist');
  // Intentional landscape support: no Android screenOrientation lock exists.
  assert.ok(
    !/android:screenOrientation=/.test(read('android/app/src/main/AndroidManifest.xml')),
    'a portrait lock here would contradict the iPhone landscape orientations',
  );
  assert.deepStrictEqual(plistArray(plist, 'UISupportedInterfaceOrientations').sort(), [
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
    'UIInterfaceOrientationPortrait',
  ]);
  assert.deepStrictEqual(plistArray(plist, 'UISupportedInterfaceOrientations~ipad').sort(), [
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
    'UIInterfaceOrientationPortrait',
    'UIInterfaceOrientationPortraitUpsideDown',
  ]);
});

test('firebase-ios-sdk is an exact pin in the generator and the committed package', (t) => {
  const generator = read('scripts/configure-ios-firebase.mjs');
  const version = /export const FIREBASE_IOS_SDK_VERSION = '([^']+)'/.exec(generator)?.[1];
  assert.ok(version, 'configure-ios-firebase must export FIREBASE_IOS_SDK_VERSION');
  const generatorCode = codeLines(generator);
  assert.ok(
    !/\.upToNextMajor\(from: "/.test(generatorCode) && !/\.upToNextMinor\(from: "/.test(generatorCode),
    'the generator must not write a floating major/minor Firebase requirement',
  );
  const spm = read('ios/App/CapApp-SPM/Package.swift');
  const exact = new RegExp(`firebase-ios-sdk\\.git", \\.exact\\("${version.replace(/\./g, '\\.')}"\\)`);
  assert.ok(exact.test(spm), `committed Package.swift must pin firebase-ios-sdk .exact("${version}")`);
  assert.ok(!/firebase-ios-sdk\.git", \.upToNextMajor/.test(spm), 'no floating Firebase range may ship');

  const sibling = path.resolve(ROOT, '..', 'burgonomics-foundation-core');
  const siblingGenerator = path.join(sibling, 'scripts', 'configure-ios-firebase.mjs');
  if (!fs.existsSync(siblingGenerator)) {
    t.skip('customer app not checked out beside the partner app');
    return;
  }
  const siblingVersion = /export const FIREBASE_IOS_SDK_VERSION = "([^"]+)"/.exec(
    fs.readFileSync(siblingGenerator, 'utf8'),
  )?.[1];
  assert.strictEqual(siblingVersion, version, 'both apps must pin the same Firebase iOS SDK');
});

// ---------------------------------------------------------------------------
// R4-F1 (2026-12-17): line-ending policy for the native/tooling files.
//
// A Windows checkout with core.autocrlf=true put CRLF into mac-build.sh,
// scripts/select-xcode-toolchain.sh and android/gradlew. `* text=auto` only
// normalises the REPOSITORY blob; it does not stop the working-tree checkout
// from being CRLF, so a shell script copied off this machine failed with
// "bad interpreter: /bin/sh^M" and the Gradle wrapper did the same on macOS.
// The explicit eol=lf rules are what fix the checkout; this test pins them and
// checks the repository blobs really are LF (renormalising the working tree is
// a one-off git step, not something this test can perform).
// ---------------------------------------------------------------------------

const LF_PATTERNS = [
  '*.sh',
  '*.py',
  'gradlew',
  '*.plist',
  '*.properties',
  '*.java',
  '*.swift',
  '*.kt',
  '*.txt',
];

/** pattern -> attribute tokens, parsed from .gitattributes (comments dropped). */
function gitattributesRules(text) {
  const rules = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [pattern, ...attributes] = line.split(/\s+/);
    rules.set(pattern, attributes);
  }
  return rules;
}

const LF_SENSITIVE_FILES = [
  'mac-build.sh',
  'scripts/select-xcode-toolchain.sh',
  'scripts/archive_ios.py',
  'android/gradlew',
  'android/app/src/main/AndroidManifest.xml',
  'android/app/src/main/java/com/burgonomics/partner/MainActivity.java',
  'ios/App/App/Info.plist',
  'MAC_INSTRUCTIONS.txt',
];

const gitAvailable = () => {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8' });
  return !probe.error && probe.status === 0;
};

test('.gitattributes forces LF for shell, python, plist, java, swift, kotlin and gradlew', () => {
  const rules = gitattributesRules(read('.gitattributes'));
  for (const pattern of LF_PATTERNS) {
    const attributes = rules.get(pattern);
    assert.ok(attributes, `${pattern} has no .gitattributes rule`);
    assert.ok(attributes.includes('text'), `${pattern} must be marked text`);
    assert.ok(
      attributes.includes('eol=lf'),
      `${pattern} must force eol=lf, otherwise a core.autocrlf=true checkout writes CRLF`,
    );
  }
  // `text=auto` alone is not a substitute: it normalises the blob, not the
  // checkout, which is exactly how mac-build.sh/*.sh broke.
  assert.ok(rules.get('*').includes('text=auto'), 'the broad text=auto rule must stay');
});

test('git resolves eol=lf onto the LF-sensitive files and the blobs are LF', (t) => {
  if (!gitAvailable()) {
    t.skip('git not available on this host — attribute resolution not verified');
    return;
  }
  const check = spawnSync('git', ['check-attr', 'eol', '--', ...LF_SENSITIVE_FILES], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.strictEqual(check.status, 0, `git check-attr failed: ${check.stderr}`);
  for (const line of check.stdout.split(/\r?\n/).filter(Boolean)) {
    assert.match(line, /: eol: lf$/, `${line.split(':')[0]} would still check out with CRLF`);
  }

  const eol = spawnSync('git', ['ls-files', '--eol', '--', ...LF_SENSITIVE_FILES], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.strictEqual(eol.status, 0, `git ls-files --eol failed: ${eol.stderr}`);
  const rows = eol.stdout.split(/\r?\n/).filter(Boolean);
  assert.ok(rows.length >= LF_SENSITIVE_FILES.length, 'git ls-files --eol returned too few rows');
  for (const row of rows) {
    // i/ is the repository blob. A CRLF blob would defeat every byte-exact gate
    // (shell on macOS/Linux, plist parsing, Gradle wrapper) on every clone.
    assert.match(row, /^i\/lf\b/, `${row.split('\t').pop()} is stored with CRLF in the index`);
  }
});

// ---------------------------------------------------------------------------
// R4-F3/F4 (2026-12-17): comments that disagreed with the files next to them.
// Both were stale prose, not behaviour, so they are pinned against the facts.
// ---------------------------------------------------------------------------

test('the AndroidManifest permission comment names only the permissions that are kept', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  const comment = /<!-- Permissions:[\s\S]*?-->/.exec(manifest)?.[0] ?? '';
  assert.ok(comment, 'the permission comment is missing');
  assert.ok(
    !/geolocation for branch routing/i.test(comment),
    'the comment must not claim geolocation: COARSE/FINE are stripped and no plugin is installed',
  );
  assert.match(comment, /No\s+location permission/i);
  assert.match(comment, /INTERNET/);
  assert.match(comment, /VIBRATE/);
  assert.match(comment, /POST_NOTIFICATIONS/);
  assert.match(comment, /ACCESS_NETWORK_STATE/);
  // W5-R4-F8: the second location comment used to call the plugin "dormant",
  // contradicting the first (the plugin is not a dependency at all). One fact,
  // stated twice, plus the tools:node="remove" defence-in-depth rationale.
  assert.ok(
    !/dormant/i.test(manifest),
    'the manifest must not describe geolocation as dormant: @capacitor/geolocation is not installed',
  );
  assert.match(manifest, /@capacitor\/geolocation is not a dependency|@capacitor\/geolocation is NOT installed/i);
  assert.match(manifest, /tools:node="remove"/);
  // And the package really has no geolocation dependency.
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.dependencies['@capacitor/geolocation'], undefined, 'the manifest comment claims no geolocation dependency');
  assert.strictEqual(pkg.devDependencies['@capacitor/geolocation'], undefined, 'the manifest comment claims no geolocation dependency');
  // The kept, non-removed permissions the comment describes.
  for (const kept of ['INTERNET', 'ACCESS_NETWORK_STATE', 'VIBRATE', 'POST_NOTIFICATIONS']) {
    assert.match(manifest, new RegExp(`<uses-permission android:name="android\\.permission\\.${kept}" />`));
  }
});

test('the Info.plist push comment states the committed facts', () => {
  const plist = read('ios/App/App/Info.plist');
  const comment = /<!-- Push\/entitlements:[\s\S]*?-->/.exec(plist)?.[0] ?? '';
  assert.ok(comment, 'the push/entitlements comment is missing');
  assert.ok(
    !/not versioned/i.test(comment),
    'the .xcodeproj IS committed — the comment must not claim otherwise',
  );
  assert.ok(
    !/must be added/i.test(comment),
    'new_order.wav is committed and already in the App target resources',
  );
  assert.match(comment, /App\.entitlements/);
  assert.match(comment, /new_order\.wav/);

  // Prove the claims: all three artefacts are tracked and the wav is bundled.
  for (const relative of ['ios/App/App/App.entitlements', 'ios/App/App/new_order.wav']) {
    assert.ok(fs.existsSync(path.join(ROOT, relative)), `${relative} must exist`);
  }
  assert.match(
    read('ios/App/App.xcodeproj/project.pbxproj'),
    /new_order\.wav in Resources/,
    'the custom push sound must stay in the App target Resources phase',
  );
});

// ---------------------------------------------------------------------------
// R4-F5 (2026-12-17): the borrowed-Mac path forgot the .env prerequisite. Both
// build:mobile guards fail closed without it, so the doc must name them.
// ---------------------------------------------------------------------------

test('MAC_INSTRUCTIONS documents the .env prerequisite and both fail-closed guards', () => {
  const doc = read('MAC_INSTRUCTIONS.txt');
  assert.ok(doc.includes('.env'), '.env prerequisite missing');
  assert.match(doc, /mobile-config-preflight\.mjs/, 'the preflight guard must be named');
  assert.match(doc, /release-config\.ts/, 'the Vite production-config guard must be named');
  assert.match(doc, /burgonomics-prod/, 'the allowlisted production project must be named');
  assert.match(doc, /\.env\.example/, 'the "do not just copy .env.example" warning must stay');
  assert.match(doc, /MOBILE_PRODUCTION_ENV/, 'the production value source must be named');
  assert.match(doc, /fail[- ]closed/i);

  // The documented chain must still be the real one: mac-build.sh -> the
  // production-mode build:mobile (preflight + Vite production guard).
  const pkg = JSON.parse(read('package.json'));
  assert.match(
    pkg.scripts['build:mobile'],
    /mobile-config-preflight\.mjs --platform=shared/,
    'build:mobile must still run the shared preflight',
  );
  assert.ok(
    !/--mode\s+staging/.test(pkg.scripts['build:mobile']),
    'build:mobile must stay production mode, which is what makes the .env prerequisite mandatory',
  );
  assert.match(read('mac-build.sh'), /npm run build:mobile\b/, 'mac-build.sh must still use build:mobile');
  assert.match(read('scripts/release-config.ts'), /assertReleaseConfig/, 'the Vite production guard must still exist');
});

// ---------------------------------------------------------------------------
// W4-R4-F2 (2026-12-17): the doc claimed the AASA generator "rejects a
// missing/placeholder" TEAM_ID. It does not: `generateAasa(undefined)` returns
// null, the CLI deletes stale output and exits 0, so the build SUCCEEDS with dead
// universal links and nothing warns you. Only a malformed/placeholder value
// throws. The doc must say so, and must send the reader to the built artifact.
// ---------------------------------------------------------------------------

test('MAC_INSTRUCTIONS states the real AASA behaviour: unset omits silently, malformed throws', () => {
  const doc = read('MAC_INSTRUCTIONS.txt');
  const section = /c\. AASA:[\s\S]*?(?=\n {3}d\. Signing:)/.exec(doc)?.[0] ?? '';
  assert.ok(section, 'the AASA section of MAC_INSTRUCTIONS is missing');
  assert.ok(
    !/rejects a\s+missing/i.test(section),
    'the doc must not claim an unset TEAM_ID is rejected — the generator exits 0 and omits the file',
  );
  assert.match(section, /unset/i, 'the unset-TEAM_ID case must be spelled out');
  assert.match(section, /exits 0/, 'the doc must say an unset TEAM_ID exits 0');
  assert.match(section, /SUCCEEDS/i, 'the doc must say the build succeeds with dead universal links');
  assert.match(section, /throws/, 'the doc must say a malformed TEAM_ID throws');
  assert.match(section, /TEAMID/);
  assert.match(section, /PLACEHOLDER/);
  assert.match(
    section,
    /dist\/\.well-known\/apple-app-site-association/,
    'the pre-archive check must name the BUILT path, not just the generator',
  );

  // Prove the wording against the generator itself, in a throwaway cwd so no
  // repo output is created or deleted.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'partner-aasa-'));
  const generator = path.join(ROOT, 'scripts', 'generate-aasa.mjs');
  const target = path.join(tmp, 'public', '.well-known', 'apple-app-site-association');
  const env = { ...process.env };
  delete env.TEAM_ID;
  const run = (teamId) =>
    spawnSync(process.execPath, [generator], {
      cwd: tmp,
      encoding: 'utf8',
      env: teamId === undefined ? env : { ...env, TEAM_ID: teamId },
    });
  try {
    const unset = run(undefined);
    assert.strictEqual(unset.status, 0, `unset TEAM_ID must not fail the build: ${unset.stderr}`);
    assert.match(unset.stdout, /omitted/i, 'the generator must say the file was omitted');
    assert.ok(!fs.existsSync(target), 'unset TEAM_ID must leave no association document behind');

    const malformed = run('TEAMID');
    assert.strictEqual(malformed.status, 1, 'a placeholder TEAM_ID must fail the build');
    assert.match(malformed.stderr, /TEAM_ID/, 'the failure must name TEAM_ID');

    const good = run('AB12CD34EF');
    assert.strictEqual(good.status, 0, `a real team id must generate a document: ${good.stderr}`);
    const document = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.ok(
      JSON.stringify(document).includes('AB12CD34EF.com.burgonomics.partner'),
      'the generated document must bind the partner bundle',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// R4-F6 (2026-12-17): the early fail-closed release step omitted the cert pin,
// so a missing RELEASE_CERT_SHA256 only failed AFTER a signed build.
// ---------------------------------------------------------------------------

test('the early fail-closed step names every signing secret, including RELEASE_CERT_SHA256', () => {
  const ci = read('.github/workflows/ci.yml');
  const start = ci.indexOf('Fail closed if release secrets missing');
  assert.notStrictEqual(start, -1, 'fail-closed step missing');
  const end = ci.indexOf('Build signed release AAB', start);
  assert.ok(end > start, 'the signed build step must follow the fail-closed step');
  const body = ci.slice(start, end);

  for (const secret of [
    'RELEASE_STORE_PASSWORD',
    'RELEASE_KEY_PASSWORD',
    'RELEASE_KEY_ALIAS',
    'RELEASE_CERT_SHA256',
  ]) {
    assert.ok(body.includes(`secrets.${secret}`), `${secret} must be mapped into the step env`);
    assert.match(
      body,
      new RegExp(`test -n "\\$${secret}"`),
      `${secret} must be asserted non-empty before the signed build`,
    );
  }
  assert.match(body, /test -s android\/release\.keystore/, 'keystore emptiness check missing');
});

// ---------------------------------------------------------------------------
// W8-R4-F2 (2026-12-18): the NATIVE-RELEASE.md "Set these GitHub Actions
// secrets" inventory omitted RELEASE_CERT_SHA256 — the upload-certificate pin
// that scripts/verify-release-cert.sh hard-requires before it will upload
// anything and that the fail-closed step above now checks first. The doc is the
// only operator-facing inventory, so every hard-required secret is pinned here
// with the certificate pin described in the same terms as the script.
// ---------------------------------------------------------------------------

const NATIVE_RELEASE_SECRETS = [
  'MOBILE_PRODUCTION_ENV',
  'GOOGLE_SERVICES_JSON_BASE64',
  'GOOGLE_SERVICE_INFO_PLIST_BASE64',
  'RELEASE_KEYSTORE_BASE64',
  'RELEASE_STORE_PASSWORD',
  'RELEASE_KEY_PASSWORD',
  'RELEASE_KEY_ALIAS',
  'RELEASE_CERT_SHA256',
];

test('NATIVE-RELEASE.md lists every hard-required secret, including RELEASE_CERT_SHA256', () => {
  const doc = read('NATIVE-RELEASE.md');
  const start = doc.indexOf('Set these GitHub Actions secrets');
  assert.notStrictEqual(start, -1, 'the "Set these GitHub Actions secrets" inventory is missing');
  // The inventory is the paragraph plus its bullets, up to the first blank line.
  const block = doc.slice(start).split(/\r?\n\s*\r?\n/)[0];
  const bullets = block.split(/\r?\n/).filter((line) => /^- /.test(line));
  assert.ok(bullets.length >= 4, `expected a bulleted secret inventory, got ${bullets.length} bullets`);

  for (const secret of NATIVE_RELEASE_SECRETS) {
    const bullet = bullets.find((line) => new RegExp(`^- (?:[A-Z0-9_, ]*\\b)?${secret}\\b`).test(line));
    assert.ok(bullet, `${secret} must be listed as a GitHub Actions secret in NATIVE-RELEASE.md`);
  }

  // The cert pin must carry the facts the script enforces: 64 hex chars of the
  // upload certificate, normalised (colons/case tolerated), and not optional.
  const certBullet = bullets.find((line) => /^- .*\bRELEASE_CERT_SHA256\b/.test(line)) || '';
  assert.ok(certBullet, 'RELEASE_CERT_SHA256 must be its own bullet, not a mention in prose');
  assert.match(certBullet, /64[- ]?hex/i, 'the pin must be described as 64 hex characters');
  assert.match(certBullet, /normalis|normaliz/i, 'the doc must say the value is normalised before comparison');
  assert.match(certBullet, /upload certificate/i, 'the doc must say WHICH certificate the pin describes');
  assert.match(certBullet, /verify-release-cert\.sh/, 'the hard-required consumer must be named');
  assert.match(certBullet, /exit 1|refus|hard-required/i, 'the doc must say a missing pin blocks the upload');
  assert.match(certBullet, /android\/app\/build\.gradle/, 'the Gradle-side comparison must be named');

  // Prove the doc against the script rather than trusting the wording.
  const script = read('scripts/verify-release-cert.sh');
  assert.match(script, /\$\{#expected\}"\s+-ne\s+64/, 'verify-release-cert.sh must keep requiring exactly 64 hex chars');
  assert.match(script, /tr -cd '0-9a-fA-F'/, 'the normalisation the doc describes must stay in the script');
  assert.match(script, /RELEASE_CERT_SHA256/);

  // And the early CI guard the doc points at must still map the secret.
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /Fail closed if release secrets missing/);
  assert.match(ci, /RELEASE_CERT_SHA256: \$\{\{ secrets\.RELEASE_CERT_SHA256 \}\}/);
});

// ---------------------------------------------------------------------------
// W15-R4-03 (2026-12-19): NATIVE-RELEASE.md said "None set means unsigned
// archive" for the Apple distribution secrets, but ios-distribution.yml
// hard-requires all seven and fails closed. The unsigned fallback in
// archive_ios.py is reachable only on a direct local run without opt-in.
// ---------------------------------------------------------------------------

const IOS_SIGNING_KEYS = [
  'ASC_API_KEY_BASE64',
  'ASC_KEY_ID',
  'ASC_ISSUER_ID',
  'APPLE_TEAM_ID',
  'IOS_CERTIFICATE_BASE64',
  'IOS_CERTIFICATE_PASSWORD',
  'IOS_PROFILE_BASE64',
];

test('NATIVE-RELEASE does not promise dead push flags control push', () => {
  const doc = read('NATIVE-RELEASE.md');
  assert.ok(!/Include intended push flags/i.test(doc), 'dead legacy push flags must not be advertised as controls');
  assert.match(doc, /VITE_INHOUSE_RIDERS_ENABLED/, 'the real operator feature flag must be named');
  assert.match(
    doc,
    /VITE_FCM_ENABLED and VITE_PUSH_ENABLED are legacy no-code values/i,
    'legacy no-code push flags must be labelled honestly',
  );
});

test('NATIVE-RELEASE says the iOS release lane hard-requires all seven signing secrets', () => {
  const doc = read('NATIVE-RELEASE.md');
  const start = doc.indexOf('## Apple distribution secrets');
  assert.notStrictEqual(start, -1, 'the Apple distribution secrets section is missing');
  const section = doc.slice(start).split(/\r?\n## /)[0];
  assert.ok(
    !/None set means unsigned archive/i.test(section),
    'the release workflow fails closed; it never falls back to an unsigned archive',
  );
  assert.match(section, /hard-required/i, 'the seven secrets must be described as hard-required');
  assert.match(section, /fails closed|fail closed/i, 'the fail-closed behaviour must be stated');
  assert.match(section, /archive_ios\.py/, 'the script that owns the unsigned fallback must be named');
  assert.match(section, /local/i, 'the unsigned fallback must be described as local-only');

  // Prove the prose against the workflow rather than trusting the wording.
  const workflow = read('.github/workflows/ios-distribution.yml');
  const stepStart = workflow.indexOf('- name: Require signing material');
  assert.notStrictEqual(stepStart, -1, 'the Require signing material step is missing');
  const step = workflow.slice(stepStart, workflow.indexOf('- name: Prepare native production configuration', stepStart));
  for (const key of IOS_SIGNING_KEYS) {
    assert.ok(step.includes(`'${key}'`), `${key} must stay in the hard-required list`);
  }
  assert.match(step, /sys\.exit\(1\)/, 'a missing key must fail the job, not skip it');
  assert.match(step, /fails closed/, 'the step must say it fails closed');
  assert.match(workflow, /IOS_DISTRIBUTION_OPT_IN: 'true'/, 'the archive step must opt in, so the unsigned path is unreachable');
});

// ---------------------------------------------------------------------------
// W9-R4-F2 (2026-12-18): the inventory above was a hand-kept list, so the two
// staging-demo secrets went unmentioned — even though ios-build.yml feeds both
// to scripts/prepare-demo-simulator.mjs, which throws without them. The doc is
// the only operator-facing inventory: collect the secrets every partner
// workflow actually reads and require each one to be named, plus the demo
// lane's real prerequisites (project, test key, push-not-tested outcome), not
// just the names.
// ---------------------------------------------------------------------------

const WORKFLOW_DIR = path.join(ROOT, '.github', 'workflows');
const SECRET_REFERENCE = /secrets\.([A-Za-z_][A-Za-z0-9_]*)/g;

/** Secret names read by any partner workflow. GITHUB_TOKEN is built in. */
function workflowSecretNames() {
  const names = new Set();
  for (const file of fs.readdirSync(WORKFLOW_DIR).filter((name) => /\.ya?ml$/.test(name))) {
    const text = fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf8');
    for (const match of text.matchAll(SECRET_REFERENCE)) names.add(match[1]);
  }
  names.delete('GITHUB_TOKEN');
  return [...names].sort();
}

test('every secret a partner workflow reads is inventoried in NATIVE-RELEASE.md', () => {
  const names = workflowSecretNames();
  assert.ok(names.length >= 10, `expected the native/release inventory, collected ${names.length} secrets`);
  // The pair this guard exists for: both are read by the staging-demo lanes.
  for (const secret of ['MOBILE_STAGING_ENV', 'STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64']) {
    assert.ok(names.includes(secret), `${secret} must still be read by a staging-demo lane`);
  }
  const doc = read('NATIVE-RELEASE.md');
  for (const secret of names) {
    assert.ok(
      new RegExp(`\\b${secret}\\b`).test(doc),
      `${secret} is read by a partner workflow but is missing from NATIVE-RELEASE.md`,
    );
  }
});

test('NATIVE-RELEASE.md documents the staging-demo lane prerequisites, not just the names', () => {
  const doc = read('NATIVE-RELEASE.md');
  const start = doc.indexOf('## Staging-demo lanes');
  assert.notStrictEqual(start, -1, 'the staging-demo section is missing');
  const block = doc.slice(start).split(/\r?\n## /)[0];
  for (const secret of ['MOBILE_STAGING_ENV', 'STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64']) {
    assert.match(block, new RegExp(`^- .*\\b${secret}\\b`, 'm'), `${secret} needs its own bullet`);
  }
  assert.match(block, /VITE_APP_ENV/, 'the demo env must name VITE_APP_ENV');
  assert.match(block, /staging/, 'the demo env must say VITE_APP_ENV is staging');
  assert.match(block, /VITE_FIREBASE_PROJECT_ID/, 'the demo env must name VITE_FIREBASE_PROJECT_ID');
  assert.match(block, /burgonomics-7faa8/, 'the designated staging project id must be stated');
  assert.match(block, /rzp_test_/, 'the test-key requirement must be stated');
  assert.match(block, /rzp_live_|no live key/i, 'the live-key prohibition must be stated');
  assert.match(block, /push[^\n]*not tested|not tested[^\n]*push/i, 'push must be stated as not tested, not as disabled by a flag');
  assert.match(block, /no source reads|read by no/i, 'the legacy push flags must be described as gating nothing');
  assert.match(block, /prepare-demo-simulator\.mjs/, 'the consumer that throws must be named');
  assert.match(block, /hard-required/i, 'the secrets must be described as required, not optional');
  assert.match(block, /never (?:archives|archive|signs|sign)\b|not (?:a )?(?:staging deployment|production)/i,
    'the doc must say the lane never archives/signs or is not a deployment');

  // Prove the prose against the script rather than trusting the wording.
  const script = read('scripts/prepare-demo-simulator.mjs');
  assert.match(script, /const PROJECT = 'burgonomics-7faa8'/, 'the documented project id must stay the script constant');
  assert.match(script, /VITE_APP_ENV !== 'staging'/, 'the staging-mode refusal must stay in the script');
  assert.match(script, /VITE_FIREBASE_PROJECT_ID !== PROJECT/, 'the project pin must stay in the script');
  assert.match(script, /\^rzp_test_/, 'the test-key requirement must stay in the script');
  assert.match(script, /rzp_live_/, 'the live-key refusal must stay in the script');
  assert.match(script, /VITE_PUSH_ENABLED: 'false'/, 'the legacy push flag must stay written false by the fixture');
  assert.match(script, /Missing MOBILE_STAGING_ENV/);
  assert.match(script, /Missing STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64/);

  // And both dispatch lanes must keep feeding them to that fixture.
  for (const relative of ['.github/workflows/ios-build.yml', '.github/workflows/ios-unsigned-ipa.yml']) {
    const workflow = read(relative);
    for (const secret of ['MOBILE_STAGING_ENV', 'STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64']) {
      assert.match(workflow, new RegExp(`secrets\\.${secret}`), `${relative} must feed ${secret} to the demo fixture`);
    }
  }
});

// ---------------------------------------------------------------------------
// R4-F7 (2026-12-17): the gitleaks pin was not resolvable upstream — it only
// worked from the runner's action cache. ff98106e is the v2.3.9 tag commit
// (verified with `gh api repos/gitleaks/gitleaks-action/git/refs/tags/v2.3.9`).
// W17-R4-03 (2026-12-19): v2.3.9 declares runs.using node20, which GitHub
// removed from its runners; v3 is the node24 release. e0c47f4f is the v3
// (v3.0.0) tag commit, verified with `git ls-remote --tags` and the GitHub API
// ref endpoint, and its action.yml declares `runs: using: node24`.
// ---------------------------------------------------------------------------

const GITLEAKS_V3_0_0 = 'e0c47f4f8be36e29cdc102c57e68cb5cbf0e8d1e';

test('the gitleaks action is pinned to the resolvable node24 v3 commit', () => {
  const ci = read('.github/workflows/ci.yml');
  const pin = /gitleaks\/gitleaks-action@([0-9a-f]{40})/.exec(ci);
  assert.ok(pin, 'gitleaks action pin missing');
  assert.strictEqual(pin[1], GITLEAKS_V3_0_0, 'gitleaks must pin the v3.0.0 commit');
  assert.ok(
    !ci.includes('dcedce43c6f43de0b836d1fe38946645c9c638dc'),
    'the upstream-unreachable pin must not come back',
  );
  // No other workflow may carry the dead SHA, or the retired node20 pin.
  for (const name of fs.readdirSync(path.join(ROOT, '.github', 'workflows'))) {
    if (!/\.ya?ml$/.test(name)) continue;
    const workflow = read(path.join('.github', 'workflows', name));
    assert.ok(
      !workflow.includes('dcedce43c6f43de0b836d1fe38946645c9c638dc'),
      `${name} still pins the unreachable gitleaks commit`,
    );
    assert.ok(
      !workflow.includes('ff98106e4c7b2bc287b24eaf42907196329070c7'),
      `${name} still pins the node20 gitleaks v2 commit`,
    );
  }
});

// ---------------------------------------------------------------------------
// W5-R4-F2/F3 (2026-12-18): the gitleaks action annotates pull requests, which
// needs pull-requests: write on the job, while ci.yml's root must stay
// read-only. And "fetch-depth: 0" does NOT make the push/PR scan a whole-history
// scan: gitleaks uses the event range there. The recurring full-history scan is
// its own scheduled workflow, which must not be if-gated away.
// ---------------------------------------------------------------------------

test('secret-scan widens pull-requests: write at job scope; ci.yml root stays read-only', () => {
  const doc = loadWorkflow('.github/workflows/ci.yml');
  assert.deepStrictEqual(doc.permissions, { contents: 'read' }, 'ci.yml root permissions must stay contents: read');
  const scan = doc.jobs['secret-scan'];
  assert.ok(scan, 'secret-scan job missing');
  assert.deepStrictEqual(
    scan.permissions,
    { contents: 'read', 'pull-requests': 'write' },
    'the gitleaks job needs pull-requests: write for PR annotations; add it there, not at the workflow root',
  );
  assert.ok(
    (scan.steps || []).some((step) => /^gitleaks\/gitleaks-action@/.test(String(step.uses || ''))),
    'secret-scan must still run the pinned gitleaks action',
  );
});

test('a scheduled full-history secret scan exists and is not gated away', () => {
  const relative = '.github/workflows/secret-history-scan.yml';
  const doc = loadWorkflow(relative);
  const on = triggers(doc) || {};
  assert.ok(Array.isArray(on.schedule) && on.schedule.length > 0, `${relative}: a schedule trigger is required`);
  const cron = String((on.schedule[0] || {}).cron || '');
  assert.match(cron, /^\d{1,2} \d{1,2} \* \* [0-6]$/, `${relative}: expected a weekly cron, got "${cron}"`);
  assert.ok(on.workflow_dispatch !== undefined, `${relative}: keep the lane manually dispatchable`);
  assert.deepStrictEqual(doc.permissions, { contents: 'read' }, `${relative}: the scan is read-only`);

  const jobNames = Object.keys(doc.jobs || {});
  assert.strictEqual(jobNames.length, 1, `${relative}: expected exactly one job, got ${jobNames.join(', ')}`);
  const job = doc.jobs[jobNames[0]];
  assert.strictEqual(job.if, undefined, `${relative}: an if: would gate the scheduled event away`);
  const steps = job.steps || [];
  const checkout = steps.find((step) => /^actions\/checkout@/.test(String(step.uses || '')));
  assert.ok(checkout, `${relative}: checkout step missing`);
  assert.strictEqual(checkout.with && checkout.with['fetch-depth'], 0, `${relative}: a shallow clone cannot scan history`);
  const gitleaks = steps.find((step) => /^gitleaks\/gitleaks-action@/.test(String(step.uses || '')));
  assert.ok(gitleaks, `${relative}: gitleaks action missing`);
  assert.ok(String(gitleaks.uses).endsWith(GITLEAKS_V3_0_0), `${relative}: gitleaks must use the pinned v3.0.0 commit`);

  // No credential beyond the built-in token: this lane must never widen its blast radius.
  const secrets = [...JSON.stringify(doc).matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((match) => match[1]);
  assert.deepStrictEqual(secrets, ['GITHUB_TOKEN'], `${relative}: only GITHUB_TOKEN may be referenced`);
});

test('prose no longer claims the push/PR secret scan walks the whole history', () => {
  assert.ok(
    !/scans the whole history/i.test(read('.github/workflows/ci.yml')),
    'ci.yml: push/PR gitleaks scans the event range, not every commit — point at secret-history-scan.yml instead',
  );
  const config = read('.gitleaks.toml');
  assert.ok(!/scans the WHOLE history/i.test(config), '.gitleaks.toml must describe the push/PR range accurately');
  assert.match(config, /secret-history-scan\.yml/, '.gitleaks.toml must name the lane that does scan all history');
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /secret-history-scan\.yml/, 'ci.yml must point at the scheduled full-history lane');
});

// ---------------------------------------------------------------------------
// W3-R4-F1 (2026-12-17): a project `.gitleaks.toml` REPLACES the default ruleset,
// it is not merged into it. This file used to declare only `[allowlist]`, so the
// `secret-scan` job loaded zero rules and stayed green on anything. `[extend]
// useDefault = true` is what restores the upstream rules; the allowlist only
// narrows them. Asserted by parsing the file as TOML (python's tomllib, the same
// parser class gitleaks uses for TOML), never by grepping for a substring that a
// commented-out line could satisfy.
// ---------------------------------------------------------------------------

/**
 * Top-level TOML tables: table name -> its raw body (comments and blanks
 * dropped). Repeated `[[array-of-tables]]` entries are concatenated, so no
 * entry can hide behind the last one.
 */
function tomlTables(text) {
  const tables = new Map();
  let current = null;
  let body = [];
  const flush = () => {
    if (!current) return;
    const chunk = body.join('\n');
    tables.set(current, tables.has(current) ? `${tables.get(current)}\n${chunk}` : chunk);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[\[?([A-Za-z0-9_.]+)\]\]?\s*(?:#.*)?$/.exec(line);
    if (header) {
      flush();
      current = header[1];
      body = [];
      continue;
    }
    body.push(line);
  }
  flush();
  return tables;
}

test('the gitleaks config extends the default ruleset instead of replacing it', () => {
  const config = read('.gitleaks.toml');
  const tables = tomlTables(config);

  // Structural fallback (always runs): the default ruleset must be extended.
  // An allowlist-only file is exactly the bug this pins; a config that
  // deliberately ships its own [[rules]] instead must change this test too.
  assert.ok(tables.has('extend'), 'missing [extend] table');
  assert.match(
    tables.get('extend'),
    /^useDefault\s*=\s*true\s*(?:#.*)?$/m,
    '[extend] must set useDefault = true, otherwise this config replaces the default ruleset with an empty one',
  );
  // The documented false positives must stay exempt, scoped to those files: the
  // public staging web config and the synthetic unit-test key.
  const allowlist = tables.get('allowlist') ?? tables.get('allowlists') ?? '';
  assert.match(allowlist, /\.env\\\.staging/, 'the staging env-file exemption must stay');
  assert.match(allowlist, /\.env\\\.example/, 'the example env-file exemption must stay');
  assert.match(allowlist, /tests\/testEnv\\\.ts/, 'the synthetic unit-test key exemption must stay');
  // gitleaks rejects a config that carries both the old and the new key.
  assert.ok(
    !(tables.has('allowlist') && tables.has('allowlists')),
    '[allowlist] and [[allowlists]] cannot be used side by side',
  );

  // Strict parse, always: python3 is what the workflows run and every CI image
  // has it, so a missing interpreter is a broken host, not a reason to degrade
  // this check to a structural read (W9-R4-F5).
  const python = requirePythonInterpreter();
  const script = [
    'import json, sys, tomllib',
    'with open(sys.argv[1], "rb") as fh:',
    '    cfg = tomllib.load(fh)',
    'print(json.dumps({',
    '    "use_default": cfg.get("extend", {}).get("useDefault"),',
    '    "allowlist": cfg.get("allowlist") or cfg.get("allowlists") or [],',
    '}))',
  ].join('\n');
  const parsed = spawnSync(python, ['-c', script, path.join(ROOT, '.gitleaks.toml')], { encoding: 'utf8' });
  assert.strictEqual(parsed.status, 0, `.gitleaks.toml is not valid TOML:\n${parsed.stderr}`);
  const decoded = JSON.parse(parsed.stdout);
  assert.strictEqual(decoded.use_default, true, 'decoded config does not extend the default ruleset');
  const allowlists = Array.isArray(decoded.allowlist) ? decoded.allowlist : [decoded.allowlist];
  assert.ok(
    allowlists.some((entry) => (entry.paths || []).some((p) => /env.*staging/.test(p))),
    'decoded allowlist lost the .env.staging path exemption',
  );
  assert.ok(
    allowlists.some((entry) => (entry.paths || []).some((p) => /tests\/testEnv/.test(p))),
    'decoded allowlist lost the tests/testEnv.ts synthetic-key exemption',
  );
  // W14-R4-05: a path exemption without targetRules silences EVERY rule for
  // that path, so any future credential committed there is invisible.
  assert.ok(allowlists.length > 0, 'the documented false-positive exemptions disappeared');
  for (const entry of allowlists) {
    assert.ok(
      Array.isArray(entry.targetRules) && entry.targetRules.length > 0,
      'every allowlist must be scoped with targetRules; a global one silences all rules for its paths',
    );
  }
  for (const entry of allowlists.filter((item) => (item.paths || []).some((p) => /env.*(?:staging|example)/.test(p)))) {
    assert.ok(
      entry.targetRules.includes('gcp-api-key'),
      'the env-file exemption must stay scoped to the gcp-api-key rule (plus its generic-api-key fallback)',
    );
  }
});

// ---------------------------------------------------------------------------
// W15-R4-01 (2026-12-19): .gitleaks.toml scopes its allowlists with
// |targetRules| (requires gitleaks >= 8.25), but gitleaks-action's built-in
// default is 8.24.3 and no workflow pinned a version: at runtime the scoping
// was ignored. Every gitleaks-action step must pin a numeric X.Y.Z >= 8.25.
// ---------------------------------------------------------------------------

const GITLEAKS_MIN_VERSION = [8, 25, 0];
// gitleaks 8.28.0 dropped [[allowlists]] entries carrying |targetRules| when
// [extend] useDefault = true, which is exactly this config: the full-history
// scan reported the already-documented public staging values again. 8.29.0
// restores them, so extending the default ruleset raises the floor.
const GITLEAKS_EXTEND_MIN_VERSION = [8, 29, 0];

/** Numeric [major, minor, patch] for a bare X.Y.Z string, or null. */
function parseGitleaksVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(value ?? '').trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/** Problems with the version pins of every gitleaks-action step (empty = clean). */
function gitleaksVersionProblems(workflowDocs, minimum) {
  const problems = [];
  const versions = new Set();
  let steps = 0;
  for (const [label, doc] of workflowDocs) {
    for (const [jobName, job] of Object.entries((doc && doc.jobs) || {})) {
      for (const step of job.steps || []) {
        if (!/^gitleaks\/gitleaks-action@/.test(String(step.uses || ''))) continue;
        steps += 1;
        const raw = String((step.env || {}).GITLEAKS_VERSION ?? '');
        const parsed = parseGitleaksVersion(raw);
        if (!parsed) {
          problems.push(`${label}/${jobName}: GITLEAKS_VERSION is ${raw ? `"${raw}"` : 'missing'} (need numeric X.Y.Z)`);
          continue;
        }
        if (compareVersions(parsed, minimum) < 0) {
          problems.push(`${label}/${jobName}: GITLEAKS_VERSION ${raw} < ${minimum.join('.')} cannot honor the targetRules allowlists`);
        }
        versions.add(raw);
      }
    }
  }
  return { problems, versions: [...versions], steps };
}

test('gitleaks-action steps pin a gitleaks version that supports targetRules', () => {
  const config = read('.gitleaks.toml');
  const tables = tomlTables(config);
  const allowlist = tables.get('allowlists') ?? tables.get('allowlist') ?? '';
  if (!/targetRules\s*=/.test(allowlist)) {
    // No |targetRules| scoping, so this config imposes no minimum version.
    return;
  }

  // 8.28.0 drops targetRules allowlists when the default ruleset is extended,
  // which this config does ([extend] useDefault = true), so the floor moves
  // from 8.25.0 to 8.29.0.
  const extendsDefault = /useDefault\s*=\s*true/.test(tables.get('extend') ?? '');
  const minimum = extendsDefault ? GITLEAKS_EXTEND_MIN_VERSION : GITLEAKS_MIN_VERSION;

  const { problems, versions, steps } = gitleaksVersionProblems(allWorkflowDocs(), minimum);
  assert.deepStrictEqual(problems, [], problems.join('\n'));
  assert.ok(steps >= 2, `expected both gitleaks lanes to be scanned, found ${steps}`);
  assert.strictEqual(versions.length, 1, `every gitleaks lane must pin the same version, got ${versions.join(', ')}`);
  assert.ok(config.includes(versions[0]), `.gitleaks.toml must name the pinned effective version ${versions[0]}`);
  assert.ok(
    !/installs the current release/i.test(config),
    '.gitleaks.toml must not claim the action installs the current release: the version is pinned',
  );

  // Non-vacuity: a missing pin, the action's 8.24.3 default and a malformed
  // value are all rejected; the real pin passes.
  const step = (raw) => ({
    uses: `gitleaks/gitleaks-action@${GITLEAKS_V3_0_0}`,
    env: raw === undefined ? {} : { GITLEAKS_VERSION: raw },
  });
  const fixture = (raw) => [['fixture.yml', { jobs: { scan: { steps: [step(raw)] } } }]];
  assert.ok(gitleaksVersionProblems(fixture(undefined), GITLEAKS_MIN_VERSION).problems.length > 0, 'a missing pin must fail');
  assert.ok(gitleaksVersionProblems(fixture('8.24.3'), GITLEAKS_MIN_VERSION).problems.length > 0, 'the action default must fail');
  assert.ok(gitleaksVersionProblems(fixture('8.25'), GITLEAKS_MIN_VERSION).problems.length > 0, 'a non-X.Y.Z pin must fail');
  if (extendsDefault) {
    assert.ok(
      gitleaksVersionProblems(fixture('8.28.0'), GITLEAKS_EXTEND_MIN_VERSION).problems.length > 0,
      '8.28.0 drops targetRules allowlists under extend.useDefault and must fail',
    );
  }
  assert.deepStrictEqual(
    gitleaksVersionProblems(fixture(versions[0]), GITLEAKS_MIN_VERSION).problems,
    [],
    'the pinned version must pass',
  );
});

// ---------------------------------------------------------------------------
// W4-R4-F1 (2026-12-17, prose corrected by W5-R4-F3): the secret scan runs
// gitleaks with the DEFAULT ruleset restored by [extend]. A one-off full-history
// audit (now recurring in secret-history-scan.yml) matched `AIza` + 35-char
// literals against both `gcp-api-key` (entropy 4) and `generic-api-key`. Two
// files carried one at HEAD:
//   - scripts/test-live-firestore.ts: the staging web key. REMOVED — the probe
//     now reads .env.staging at runtime, so no literal is left to scan.
//   - tests/testEnv.ts: the synthetic `AIza...` fixture the Vitest lane installs
//     (not spelled out here on purpose — this file is scanned too). Kept, and
//     exempted by path only.
// A full-history audit found the same two PUBLIC values only, committed under
// four further paths (.env, docs/SMOKE_REPORT.md, and the two files above before
// this fix); `.gitleaks.toml` exempts those paths because history cannot be
// rewritten here. This test keeps the tree honest: only .env.staging,
// .env.example and tests/testEnv.ts may hold a literal at HEAD, and the
// history-only env/report paths must stay untracked. The scan reads
// `git ls-files`, i.e. what gitleaks scans, never the untracked local .env or
// the untracked native build output.
// ---------------------------------------------------------------------------

const AIZA_LITERAL = /\bAIza[0-9A-Za-z_-]{35}\b/g;
const TEXT_FILE =
  /\.(?:[cm]?[jt]sx?|json|json5|ya?ml|toml|txt|md|html?|xml|plist|gradle|properties|sh|py|ps1|swift|kt|java|env)$/i;

/** The allowlist path regexes of .gitleaks.toml, as JS RegExps. */
function gitleaksAllowlistPaths(configText) {
  const tables = tomlTables(configText);
  const body = tables.get('allowlist') ?? tables.get('allowlists') ?? '';
  const block = /paths\s*=\s*\[([\s\S]*?)\]/.exec(body);
  assert.ok(block, '[allowlist] must declare a paths array');
  const patterns = [...block[1].matchAll(/'''([^']+)'''/g)].map((match) => new RegExp(match[1]));
  assert.ok(patterns.length > 0, '[allowlist] paths array is empty');
  return patterns;
}

/** Tracked text files, as gitleaks sees them (forward-slash relative paths). */
function trackedTextFiles() {
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  assert.ok(!listed.error && listed.status === 0, `git ls-files failed: ${listed.stderr}`);
  return listed.stdout
    .split('\0')
    .filter(Boolean)
    .filter((relative) => TEXT_FILE.test(relative) || /(^|\/)\.env/.test(relative))
    .filter((relative) => fs.existsSync(path.join(ROOT, relative)));
}

test('no un-exempted AIza literal is committed anywhere in the tracked tree', () => {
  const patterns = gitleaksAllowlistPaths(read('.gitleaks.toml'));
  for (const pattern of patterns) {
    // A path exemption must pin one file, never a directory-wide hole.
    assert.ok(pattern.source.endsWith('$'), `allowlist pattern ${pattern.source} is not anchored to a file`);
  }

  const hits = [];
  for (const relative of trackedTextFiles()) {
    const text = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    for (const match of text.matchAll(AIZA_LITERAL)) hits.push({ path: relative, value: match[0] });
  }
  // Without a hit this test would pass for the wrong reason (scanner broken).
  assert.ok(hits.length > 0, 'the AIza scan found no literal at all, so it proves nothing');

  const unexempted = hits.filter((hit) => !patterns.some((pattern) => pattern.test(hit.path)));
  assert.deepStrictEqual(
    unexempted.map((hit) => hit.path),
    [],
    `these files carry an AIza literal that .gitleaks.toml does not exempt; move it to expect-value config ` +
      `(tests/testEnv.ts, .env.staging) instead of embedding it:\n  ${unexempted.map((hit) => hit.path).join('\n  ')}`,
  );
  assert.ok(
    !hits.some((hit) => hit.path === 'scripts/test-live-firestore.ts'),
    'scripts/test-live-firestore.ts must read VITE_FIREBASE_* from .env.staging, not embed a key',
  );
  // Non-vacuous: the synthetic fixture is still found, and the allowlist is what
  // keeps it out of the report.
  assert.ok(
    hits.some((hit) => hit.path === 'tests/testEnv.ts'),
    'tests/testEnv.ts lost the synthetic API key the Vitest lane installs',
  );

  // The path exemptions also cover history-only files (their old commits cannot
  // be rewritten). Those files must stay clean at HEAD, so the exemption never
  // becomes a hiding place for a NEW key: only these three may hold a literal.
  const HEAD_ALLOWED = ['.env.staging', '.env.example', 'tests/testEnv.ts'];
  const outsideAllowed = hits.filter((hit) => !HEAD_ALLOWED.includes(hit.path));
  assert.deepStrictEqual(
    outsideAllowed.map((hit) => hit.path),
    [],
    `only ${HEAD_ALLOWED.join(', ')} may carry an AIza literal at HEAD; history-only paths must stay empty:\n  ` +
      `${outsideAllowed.map((hit) => hit.path).join('\n  ')}`,
  );
  for (const neverTracked of ['.env', 'docs/SMOKE_REPORT.md']) {
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', neverTracked], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.notStrictEqual(tracked.status, 0, `${neverTracked} is history-only and must not be tracked again`);
  }
});

// ---------------------------------------------------------------------------
// W14-R4-05 (2026-12-19): the .gitleaks.toml path exemption for .env.staging is
// legitimate only while that file holds public client config and nothing else.
// A path exemption cannot inspect values, so this guard does: the AIza literal
// must be exactly the one .env.example documents, and a live payment key or a
// private key fails here even though gitleaks never sees it in that file.
// ---------------------------------------------------------------------------

const PRIVATE_KEY_MARKER = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

/** Every AIza-prefixed API key in `text`. */
function apiKeyLiterals(text) {
  return [...text.matchAll(AIZA_LITERAL)].map((match) => match[0]);
}

/**
 * W15-R4-05: credential shapes that must never sit in a tracked client env
 * file, whatever the key is called. Provider-specific on purpose: a generic
 * "long random string" rule would flag the public sender id or app id. The
 * public Firebase web key (AIza...) is handled separately — it is allowed only
 * when it is exactly the value .env.example documents.
 */
const CREDENTIAL_VALUE_PATTERNS = [
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, 'a GitHub token (ghp_/gho_/...)'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/, 'a GitHub fine-grained token (github_pat_)'],
  [/\bsk_live_[A-Za-z0-9]{10,}\b/, 'a Stripe live secret key (sk_live_)'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key id (AKIA...)'],
  [/\bxox[bpoa]-[A-Za-z0-9-]{10,}\b/, 'a Slack token (xox...)'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{8,}/, 'a bearer token'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/, 'a JWT'],
  [/\bGOCSPX-[A-Za-z0-9_-]{10,}\b/, 'a Google OAuth client secret (GOCSPX-)'],
];

/** Non-comment KEY=VALUE entries of a dotenv file. */
function dotenvEntries(text) {
  return text
    .split(/\r?\n/)
    .map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line))
    .filter(Boolean)
    .map((match) => ({ key: match[1], value: match[2].trim() }));
}

/** The only key shape a tracked CLIENT env file may carry: public VITE_*. */
const PUBLIC_CLIENT_ENV_KEY = /^VITE_[A-Z0-9_]+$/;

/** Violations of the public-only contract for .env.staging (empty means clean). */
function publicStagingEnvViolations(stagingText, exampleText) {
  const violations = [];
  const expected = apiKeyLiterals(exampleText);
  const actual = apiKeyLiterals(stagingText);
  if (expected.length === 0) {
    violations.push('.env.example no longer documents the public staging API key');
  } else if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    violations.push('.env.staging must carry exactly the public API key documented in .env.example');
  }
  if (/rzp_live_/.test(stagingText)) violations.push('.env.staging must never carry a Razorpay live key');
  if (PRIVATE_KEY_MARKER.test(stagingText)) violations.push('.env.staging must never carry a private key');

  // A path exemption in .gitleaks.toml cannot inspect values, so this guard
  // does: .env.staging is public CLIENT config, so every key must be VITE_*
  // and every value must be free of credential shapes. Otherwise the
  // exemption becomes a hiding place for a real secret.
  for (const { key, value } of dotenvEntries(stagingText)) {
    if (!PUBLIC_CLIENT_ENV_KEY.test(key)) {
      violations.push(`.env.staging key ${key} is not a public VITE_* client value`);
    }
    if (key === 'VITE_WORKSPACE_ID' || key === 'VITE_PORTAL_MODE') {
      violations.push(`.env.staging must not carry dead legacy key ${key}`);
    }
    for (const [pattern, label] of CREDENTIAL_VALUE_PATTERNS) {
      if (pattern.test(value)) violations.push(`.env.staging value for ${key} looks like ${label}`);
    }
  }
  return violations;
}

/**
 * W17-R4-02: .env.example is the operator-facing inventory, tracked in git and
 * exempted from gitleaks by path. It documents server keys (PORTER_*, ...), so
 * the VITE_*-only rule above does not apply to it, but no credential shape may
 * be pasted into a placeholder either: an operator copies this file, and a real
 * secret in the "example" is a leak. Empty means clean.
 */
function publicExampleEnvViolations(exampleText) {
  const violations = [];
  for (const { key, value } of dotenvEntries(exampleText)) {
    for (const [pattern, label] of CREDENTIAL_VALUE_PATTERNS) {
      if (pattern.test(value)) violations.push(`.env.example value for ${key} looks like ${label}`);
    }
  }
  return violations;
}

test('.env.staging holds only the public staging web config, never a credential', () => {
  const staging = read('.env.staging');
  const example = read('.env.example');
  assert.deepStrictEqual(publicStagingEnvViolations(staging, example), []);

  // Non-vacuity: each rogue fixture must fail the very check the real files
  // pass, so the gitleaks exemption can never hide one of them.
  const realKey = apiKeyLiterals(example)[0];
  const rogueKey = `AIza${'A'.repeat(35)}`;
  assert.notStrictEqual(rogueKey, realKey, 'the rogue fixture must differ from the public key');
  const fixtures = [
    [`${staging}\nVITE_FIREBASE_API_KEY=${rogueKey}\n`, 'a rogue AIza key'],
    [`${staging}\nRAZORPAY_KEY_ID=rzp_live_fixture\n`, 'a Razorpay live key'],
    [`${staging}\nLEAKED=-----BEGIN PRIVATE KEY-----\n`, 'a private key'],
    [`${staging}\nSOME_TOKEN=secret-value\n`, 'a non-VITE_ key'],
    [`${staging}\nVITE_GITHUB_TOKEN=ghp_${'a'.repeat(36)}\n`, 'a GitHub token'],
    [`${staging}\nVITE_GITHUB_PAT=github_pat_${'a'.repeat(30)}\n`, 'a GitHub fine-grained token'],
    [`${staging}\nVITE_STRIPE_KEY=sk_live_${'a'.repeat(20)}\n`, 'a Stripe live key'],
    [`${staging}\nVITE_AWS_ACCESS_KEY_ID=AKIA${'A'.repeat(16)}\n`, 'an AWS access key id'],
    [`${staging}\nVITE_SLACK_TOKEN=xoxb-${'1'.repeat(12)}\n`, 'a Slack token'],
    [`${staging}\nVITE_AUTH_HEADER=Bearer ${'a'.repeat(20)}\n`, 'a bearer token'],
    [
      `${staging}\nVITE_SESSION_JWT=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.${'a'.repeat(32)}\n`,
      'a JWT',
    ],
    [`${staging}\nVITE_GOOGLE_CLIENT_SECRET=GOCSPX-${'a'.repeat(24)}\n`, 'a Google OAuth client secret'],
    [`${staging}\nVITE_WORKSPACE_ID=burgonomics\n`, 'a dead legacy workspace key'],
    [`${staging}\nVITE_PORTAL_MODE=partner\n`, 'a dead legacy portal key'],
  ];
  for (const [fixture, label] of fixtures) {
    assert.ok(
      publicStagingEnvViolations(fixture, example).length > 0,
      `${label} in .env.staging must fail the guard`,
    );
  }
});

test('.env.example documents no credential values', () => {
  const example = read('.env.example');
  assert.deepStrictEqual(publicExampleEnvViolations(example), []);

  // Non-vacuity: a Google OAuth client secret pasted as a placeholder fails in
  // .env.example, and the same shape fails the .env.staging exemption too.
  const rogue = `GOCSPX-${'a'.repeat(24)}`;
  assert.ok(
    publicExampleEnvViolations(`${example}\nVITE_GOOGLE_CLIENT_SECRET=${rogue}\n`).length > 0,
    'a GOCSPX- value in .env.example must fail the guard',
  );
  assert.ok(
    publicStagingEnvViolations(`${read('.env.staging')}\nVITE_GOOGLE_CLIENT_SECRET=${rogue}\n`, example).length > 0,
    'a GOCSPX- value in .env.staging must fail the guard',
  );
});

// ---------------------------------------------------------------------------
// W15-R4-02 (2026-12-19): .env.example claimed the app "runs fully on the
// offline mock gateway" when VITE_PETPOOJA_ENABLED is not true. There is no
// mock: src/core/integrations/petpooja/gateway.ts throws fail-closed on first
// use. The example is the only operator-facing env inventory, so pin it to the
// code.
// ---------------------------------------------------------------------------

test('.env.example describes the fail-closed Petpooja gateway, not a mock', () => {
  const example = read('.env.example');
  // Honest negations ("there is no mock gateway") are allowed; a positive
  // claim that the app runs on one is not.
  assert.ok(!/runs (?:fully )?on (?:the )?(?:offline )?mock/i.test(example), 'no mock Petpooja gateway exists; do not document one');
  assert.match(example, /there is no (?:offline\/)?mock|no mock gateway/i, 'the example must say there is no mock fallback');
  assert.match(example, /^VITE_PETPOOJA_ENABLED=true$/m, 'the example must select the Cloud Functions proxy');
  assert.ok(!/^VITE_PETPOOJA_ENABLED=false$/m.test(example), 'the example must not ship the throw-at-first-use value');
  assert.match(example, /fail-closed|fail closed/i, 'the example must say a non-true flag fails closed');
  assert.match(example, /Cloud Functions/i, 'the example must name the proxy the flag selects');
  // Server-side Petpooja requirements must match the backend production contract:
  // naming only outbound keys teaches operators to deploy a boot-failing env.
  assert.match(example, /functions\/\.env\.example/, 'point at functions/.env.example as the server env source');
  assert.match(example, /BURGONOMICS_ENV=production/, 'name the production boot env');
  assert.match(example, /PETPOOJA_WEBHOOK_SECRET/, 'name the required inbound webhook secret');
  assert.match(example, /PETPOOJA_WEBHOOK_TOKENS/, 'name the optional restId->token bearer map');
  assert.match(example, /PETPOOJA_ORDER_URL and PETPOOJA_CANCEL_URL/, 'name required live order/cancel URLs');
  assert.ok(!/Optional overrides: PETPOOJA_ORDER_URL/.test(example), 'PETPOOJA_ORDER_URL is required, not optional');
  // Backend contract: shared webhook secret stays required even when the map is
  // set; the map is exclusive and accepts the x-petpooja-token header; stock push
  // is vendor-managed and requires PETPOOJA_STOCK_URL when enabled.
  assert.match(example, /required non-empty inbound bearer token/i, 'name the still-required shared secret');
  assert.match(example, /x-petpooja-token/, 'name the accepted inbound token header');
  assert.match(example, /EXCLUSIVE once/i, 'state that the per-outlet map is exclusive once configured');
  assert.match(example, /VENDOR-MANAGED/i, 'stock push must be described as vendor-managed');
  assert.match(example, /PETPOOJA_STOCK_URL/, 'name the stock URL required when stock push is enabled');
  assert.ok(
    !/until the real 86ing path is verified/i.test(example),
    'stale 86ing-path guidance contradicts the vendor-managed stock push contract',
  );

  // Prove it against the gateway: the throw is real and no mock implementation
  // exists in the integration directory.
  const integrationDir = path.join(ROOT, 'src', 'core', 'integrations', 'petpooja');
  const gateway = read('src/core/integrations/petpooja/gateway.ts');
  assert.match(gateway, /throw new Error\(/, 'the gateway must keep its fail-closed throw');
  const mockImplementations = fs
    .readdirSync(integrationDir)
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .filter((name) => /class\s+\w*Mock\w*/.test(fs.readFileSync(path.join(integrationDir, name), 'utf8')));
  assert.deepStrictEqual(mockImplementations, [], 'a mock Petpooja gateway now exists; update .env.example');
});

// ---------------------------------------------------------------------------
// W22-R4-F5 (2026-12-19): the SERVER scope of partner .env.example is the
// Cloud Functions RUNTIME env (functions/.env at deploy time), never a client
// .env and never a hosting-dashboard/Netlify build setting. Wave 21 corrected
// the wording; this pins it so it cannot regress silently.
// ---------------------------------------------------------------------------

/**
 * The SERVER scope declaration lines: every line carrying the SERVER label plus
 * its contiguous comment continuations (a wrapped declaration is one statement).
 */
function serverScopeLines(exampleText) {
  const lines = exampleText.split(/\r?\n/);
  const scope = [];
  lines.forEach((line, index) => {
    if (!/\bSERVER\b/.test(line)) return;
    scope.push(line);
    for (let next = index + 1; next < lines.length && /^\s*#/.test(lines[next]); next += 1) {
      scope.push(lines[next]);
    }
  });
  return scope;
}

/**
 * Problems with the SERVER attribution lines of .env.example (empty = clean).
 * Every line declaring the SERVER scope must attribute it to the Cloud
 * Functions runtime (functions/.env) and never to a hosting dashboard.
 */
function serverScopeProblems(exampleText) {
  const problems = [];
  // Case-sensitive: the scope LABEL is upper-case; "server functions" prose in
  // the Porter comment is not a scope declaration.
  const serverLines = serverScopeLines(exampleText);
  if (serverLines.length === 0) {
    problems.push('no SERVER scope line');
    return problems;
  }
  const scope = serverLines.join('\n');
  if (!/Cloud Functions/i.test(scope)) problems.push('SERVER lines must name the Cloud Functions backend');
  if (!/functions\/\.env/.test(scope)) problems.push('SERVER lines must name functions/.env (the deploy-time runtime env)');
  if (!/RUNTIME/i.test(scope)) problems.push('SERVER lines must say the values are read at RUNTIME');
  if (/(?:Netlify|Vercel|hosting dashboard|Firebase Hosting|build[-\s]time)/i.test(scope)) {
    problems.push('SERVER lines must not attribute the values to a hosting dashboard or build-time env');
  }
  return problems;
}

/** The SERVER scope lines joined for phrase assertions. */
function serverScopeText(exampleText) {
  return serverScopeLines(exampleText)
    .join(' ')
    .replace(/#/g, ' ')
    .replace(/\s+/g, ' ');
}

test('.env.example attributes SERVER keys to the Cloud Functions runtime, not a hosting dashboard', () => {
  const example = read('.env.example');
  assert.deepStrictEqual(serverScopeProblems(example), []);

  // The canonical wording is present, not merely implied.
  const scope = serverScopeText(example);
  assert.match(scope, /Cloud Functions backend at RUNTIME/i);
  assert.match(scope, /functions\/\.env at deploy time/i);
  assert.match(scope, /SERVER ONLY \(Cloud Functions runtime env, never client \.env\)/);

  // Negative fixture: the pre-Wave-21 attribution (hosting dashboard/Netlify,
  // build time) must fail the very check the current file passes.
  const mutated = example
    .replace(
      /read by the Firebase Cloud Functions backend at[\s\S]*?client \.env\./,
      'read from the Firebase Hosting dashboard (or Netlify) at build time.',
    )
    .replace(/SERVER ONLY \(Cloud Functions runtime env, never client \.env\)/, 'SERVER ONLY (hosting dashboard env)');
  assert.notStrictEqual(mutated, example, 'the fixture must actually change the SERVER wording');
  assert.ok(serverScopeProblems(mutated).length > 0, 'the old hosting-dashboard attribution must fail');
});

// ---------------------------------------------------------------------------
// W3-R4-F2 (2026-12-17): three installs ran with lifecycle scripts enabled —
// including `release-aab`, the job that holds every signing secret. A package
// install hook is arbitrary code; it must not run in that job, and the iOS lanes
// already install with --ignore-scripts. This scans every occurrence, so a new
// `npm ci` anywhere in the partner CI or the Mac script is caught.
// ---------------------------------------------------------------------------

const INSTALL_SOURCES = [
  ...fs
    .readdirSync(path.join(ROOT, '.github', 'workflows'))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => path.join('.github', 'workflows', name)),
  'mac-build.sh',
];

/** Every `npm ci` / `npm install` in a file as { line, command }. */
function installCommands(text) {
  const found = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const command = line.replace(/^-\s*run:\s*/, '');
    if (/^npm\s+(ci|install|i)\b/.test(command)) found.push({ line: index + 1, command });
  });
  return found;
}

test('every npm install in the partner workflows and mac-build.sh disables lifecycle scripts', () => {
  // A broken scanner would make this test green forever; prove it sees a
  // violation first (comments and echo strings must not count).
  assert.deepStrictEqual(
    installCommands([
      '- run: npm ci',
      '    npm install',
      '- run: npm ci --ignore-scripts',
      '# npm ci',
      'echo "Running npm ci"',
    ].join('\n')).map((entry) => entry.command),
    ['npm ci', 'npm install', 'npm ci --ignore-scripts'],
  );

  const offenders = [];
  let seen = 0;
  for (const relative of INSTALL_SOURCES) {
    for (const { line, command } of installCommands(read(relative))) {
      seen += 1;
      if (!command.includes('--ignore-scripts')) offenders.push(`${relative}:${line}: ${command}`);
    }
  }
  assert.deepStrictEqual(
    offenders,
    [],
    `install lifecycle scripts must stay disabled (DEPENDENCIES.md, and release-aab holds signing secrets):\n  ${offenders.join('\n  ')}`,
  );
  // No vacuous pass: the lanes that install must still be found.
  assert.ok(seen >= 5, `expected the CI and Mac installs to be scanned, found ${seen}`);
  for (const required of ['.github/workflows/ci.yml', 'mac-build.sh']) {
    assert.ok(
      installCommands(read(required)).length > 0,
      `${required} should still install dependencies; the scan found nothing`,
    );
  }
  // The signed lane is the one that matters most: assert its install directly.
  const perLine = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8').split(/\r?\n/);
  const releaseStart = perLine.findIndex((line) => line.startsWith('  release-aab:'));
  assert.notStrictEqual(releaseStart, -1, 'release-aab job not found');
  const releaseInstall = perLine
    .slice(releaseStart)
    .map((line) => line.trim())
    .filter((line) => /^-\s*run:\s*npm\s+ci\b/.test(line) || /^npm\s+ci\b/.test(line));
  assert.ok(releaseInstall.length > 0, 'release-aab install line not found');
  for (const command of releaseInstall) {
    assert.match(command, /--ignore-scripts/, 'release-aab must install without running lifecycle scripts');
  }
});

// ---------------------------------------------------------------------------
// W3-R4-F3 (2026-12-17): a chunk hint still named AdminLoyalty, whose page was
// deleted with the loyalty console. The hint then grouped nothing; worse, a
// stale hint is indistinguishable from a page that silently stopped splitting.
// Every named hint must match a page that exists.
// ---------------------------------------------------------------------------

test('the vite chunk hints name only admin pages that still exist', () => {
  const config = read('vite.config.ts');
  const hints = [...config.matchAll(/['"]\/src\/admin\/pages\/([A-Za-z0-9_]+)['"]/g)].map((match) => match[1]);
  assert.ok(hints.length >= 5, `expected several chunk hints, found ${hints.length}`);
  // Directories count too: `petpooja` and `system` are grouped as folders.
  const entries = fs.readdirSync(path.join(ROOT, 'src', 'admin', 'pages'));
  for (const hint of hints) {
    assert.ok(
      entries.some((entry) => entry.startsWith(hint)),
      `chunk hint '${hint}' matches no page or folder in src/admin/pages — the page was deleted or renamed`,
    );
  }
  assert.ok(
    !/AdminLoyalty/.test(config),
    'the deleted AdminLoyaltyConfigPage must not survive as a chunk hint',
  );
});

// ---------------------------------------------------------------------------
// W9-R4-F4 (2026-12-18): the manualChunks comment claimed vendor splitting was
// "advancedChunks below" while it is declared above at the top of build.output,
// and it did not say why both APIs coexist. The order is the contract: the
// Rolldown-native group wins, and manualChunks is only consulted for ids that
// are not under node_modules (its first branch returns undefined for them). An
// inverted comment sends the next editor to the wrong block.
// ---------------------------------------------------------------------------

test('the vendor chunk config is advancedChunks before manualChunks, and the comment says so', () => {
  const config = read('vite.config.ts');
  const advancedAt = config.indexOf('advancedChunks:');
  const manualAt = config.indexOf('manualChunks(');
  assert.notStrictEqual(advancedAt, -1, 'advancedChunks vendor groups are missing');
  assert.notStrictEqual(manualAt, -1, 'manualChunks admin grouping is missing');
  assert.ok(
    advancedAt < manualAt,
    'advancedChunks must stay declared before manualChunks — the comment and this pin describe that order',
  );

  // The comment immediately above manualChunks owns both names and the scope.
  const comment = config.slice(config.lastIndexOf('rollupOptions:', manualAt), manualAt);
  assert.match(comment, /advancedChunks/, 'the comment must name advancedChunks');
  assert.match(comment, /manualChunks/, 'the comment must name manualChunks');
  assert.match(comment, /\bearlier\b|\babove\b/i, 'the comment must place vendor splitting above, not below');
  assert.doesNotMatch(comment, /\bbelow\b/i, 'the comment must not claim vendor splitting lives below');
  assert.match(comment, /node_modules/, 'the comment must say manualChunks is scoped to non-node_modules ids');
  // And the code must keep that scope, whatever the prose says.
  const manualBody = config.slice(manualAt, manualAt + 1200);
  assert.match(
    manualBody,
    /includes\('node_modules'\)[\s\S]{0,80}return undefined/,
    'manualChunks must keep returning undefined for node_modules ids',
  );
});

// ---------------------------------------------------------------------------
// W4-R4-F3 (2026-12-17): the 16 committed dev-harness scripts hardcoded this
// developer's machine — the SDK path under C:\Users\<name>, one physical device
// serial, and a .gemini "brain" folder as the artifact directory — so they ran on
// exactly one laptop. They now take the SDK from ANDROID_HOME, the serial from
// PARTNER_DEVICE / -Device, and write screenshots to the gitignored
// scripts/artifacts/. Syntax is checked here; running them needs a real device.
// ---------------------------------------------------------------------------

const PS1_FILES = fs.readdirSync(path.join(ROOT, 'scripts')).filter((name) => name.endsWith('.ps1'));

// W6-R4-F2: the previous literals were written as /C:\\\\Users\\\\/, which
// matches two backslashes, so they never fired on a real single-backslash
// Windows path and the 16-script guard passed vacuously. Accept either
// separator, one or more, so both spellings of the leaked path are caught.
const WINDOWS_USER_PATH = /C:[\\/]+Users[\\/]/i;
const ANDROID_SDK_PATH = /AppData[\\/]+Local[\\/]+Android[\\/]+Sdk/i;

test('the machine-path detector fires on real Windows path spellings', () => {
  // Self-check fixture: prove the detector is not vacuous before trusting it.
  for (const leaked of [
    'C:\\Users\\dev\\AppData\\Local\\Android\\Sdk',
    'C:/Users/dev/AppData/Local/Android/Sdk',
    '$sdk = "C:\\Users\\dev\\AppData\\Local\\Android\\Sdk\\platform-tools"',
  ]) {
    assert.ok(WINDOWS_USER_PATH.test(leaked), `user-profile detector missed ${leaked}`);
    assert.ok(ANDROID_SDK_PATH.test(leaked), `SDK detector missed ${leaked}`);
  }
  assert.ok(!WINDOWS_USER_PATH.test('$env:ANDROID_HOME\\platform-tools'), 'a portable path must not trip the user-profile detector');
  assert.ok(!ANDROID_SDK_PATH.test('$env:ANDROID_HOME\\platform-tools'), 'a portable path must not trip the SDK detector');
});

test('the dev-harness PowerShell scripts carry no machine-specific paths or serials', () => {
  assert.strictEqual(PS1_FILES.length, 16, `expected the 16 harness scripts, found ${PS1_FILES.length}`);
  for (const name of PS1_FILES) {
    const relative = path.join('scripts', name);
    const script = read(relative);
    assert.ok(!WINDOWS_USER_PATH.test(script), `${relative} still hardcodes a user-profile path`);
    assert.ok(!ANDROID_SDK_PATH.test(script), `${relative} still hardcodes the SDK location`);
    assert.ok(!/RZCX51TXRKB/.test(script), `${relative} still hardcodes a device serial`);
    assert.ok(!/\.gemini/i.test(script), `${relative} still writes into a .gemini brain folder`);
    assert.match(
      script,
      /^param\(\[string\]\$Device = \$env:PARTNER_DEVICE\)/m,
      `${relative} must declare param([string]$Device = $env:PARTNER_DEVICE)`,
    );
    assert.match(
      script,
      /Join-Path[^\n]*ANDROID_HOME[^\n]*platform-tools/,
      `${relative} must resolve adb under $env:ANDROID_HOME`,
    );
    assert.match(
      script,
      /Join-Path -Path \$PSScriptRoot -ChildPath "artifacts"/,
      `${relative} must write artifacts under scripts/artifacts/`,
    );
    assert.ok(
      script.includes('throw "ANDROID_HOME is not set'),
      `${relative} must fail closed with a message when ANDROID_HOME is unset`,
    );
    assert.ok(
      script.includes('throw "No device selected'),
      `${relative} must fail closed when no device is selected`,
    );
    // Native adb exit codes must fail the harness instead of printing SUCCESS.
    assert.ok(
      script.includes('function Invoke-Adb'),
      `${relative} must define the Invoke-Adb exit-code wrapper`,
    );
    assert.ok(
      script.includes('if ($LASTEXITCODE -ne 0)'),
      `${relative} must check $LASTEXITCODE after native adb calls`,
    );
    assert.ok(
      script.includes('throw "adb failed with exit code'),
      `${relative} must throw with the adb exit code`,
    );
    assert.match(
      script,
      /function Invoke-Adb \{[\s\S]*?& \$adb @args[\s\S]*?if \(\$LASTEXITCODE -ne 0\)/,
      `${relative} helper must execute adb and inspect $LASTEXITCODE`,
    );
    assert.match(
      script,
      /Invoke-Adb -s \$device /,
      `${relative} must route device commands through Invoke-Adb`,
    );
    const outsideHelper = script.replace(/function Invoke-Adb \{[\s\S]*?\n\}/, '');
    assert.ok(!/&\s*\$adb\b/.test(outsideHelper), `${relative} must not bypass the exit-code wrapper`);
  }
  assert.match(
    read('.gitignore'),
    /^scripts\/artifacts\/$/m,
    'scripts/artifacts/ must stay gitignored — the harness writes screenshots there',
  );
});

// ---------------------------------------------------------------------------
// W5-R4-F5 (2026-12-18): `typecheck` only compiled `src`. vite.config.ts,
// vitest.config.ts, capacitor.config.ts and scripts/release-config.ts (the
// production-config guard) were in no tsconfig program at all, and the two
// test-harness programs existed as package scripts that no workflow ever ran.
// tsconfig.config.json is the config program; every typecheck:* script must be
// a real run line in some workflow.
// ---------------------------------------------------------------------------

/** Every `run:` string across every job of every workflow. */
function allWorkflowRunSteps() {
  const dir = path.join(ROOT, '.github', 'workflows');
  return fs
    .readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .flatMap((name) => {
      const doc = yaml.load(read(path.join('.github', 'workflows', name)));
      return Object.values(doc.jobs || {}).flatMap((job) =>
        (job.steps || []).map((step) => String(step.run || '')),
      );
    });
}

test('every typecheck:* script runs in CI and the config program typechecks release-config', () => {
  const pkg = JSON.parse(read('package.json'));
  const typecheckScripts = Object.keys(pkg.scripts).filter((name) => name.startsWith('typecheck'));
  assert.deepStrictEqual(
    [...typecheckScripts].sort(),
    ['typecheck', 'typecheck:config', 'typecheck:new-tests', 'typecheck:test-harness'],
    'the typecheck program set changed; update this test and the CI lane together',
  );
  const runs = allWorkflowRunSteps();
  for (const name of typecheckScripts) {
    const seen = runs.some((run) =>
      run.split(/\r?\n/).some((line) => line.trim() === `npm run ${name}`),
    );
    assert.ok(seen, `package.json script "${name}" is never run as a workflow step; the pin is dead`);
  }

  // The config program must actually cover the files the findings named.
  const config = JSON.parse(read('tsconfig.config.json'));
  for (const required of ['vite.config.ts', 'vitest.config.ts', 'scripts/release-config.ts', 'scripts/test-live-firestore.ts']) {
    assert.ok(
      Array.isArray(config.include) && config.include.includes(required),
      `tsconfig.config.json must include ${required}`,
    );
  }
  assert.strictEqual(
    pkg.scripts['typecheck:config'],
    'tsc --noEmit -p tsconfig.config.json',
    'typecheck:config must invoke the config program',
  );
});

// ---------------------------------------------------------------------------
// W8-R4-F3 (2026-12-18): partner AGENTS.md's "Mandatory Verification Gate" was
// `npm run typecheck && npm run build`, weaker than the CI web job (typecheck,
// typecheck:config, typecheck:test-harness, typecheck:new-tests, lint, test,
// build). An agent following it can call a change verified while CI is red.
// ---------------------------------------------------------------------------

test('partner AGENTS.md states the full web-job gate, not just typecheck + build', () => {
  const doc = read('AGENTS.md');
  const section = /#+[^\n]*Mandatory Verification Gate[\s\S]*$/.exec(doc)?.[0] ?? '';
  assert.ok(section, 'the Mandatory Verification Gate section is missing');

  const pkg = JSON.parse(read('package.json'));
  const typecheckScripts = Object.keys(pkg.scripts).filter((name) => name.startsWith('typecheck'));
  const commands = [...typecheckScripts, 'lint', 'test', 'build'];

  const codeBlock = /```bash\r?\n([\s\S]*?)```/.exec(section)?.[1] ?? '';
  assert.ok(codeBlock, 'the gate must show a runnable bash block');
  for (const name of commands) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(
      codeBlock,
      new RegExp(`npm run ${escaped}(?![\\w:-])`),
      `the gate must run "npm run ${name}", as CI's web job does`,
    );
  }

  assert.match(section, /\.github\/workflows\/ci\.yml/, 'the gate must point at the CI job it mirrors');
  assert.ok(
    !/^\s*npm run typecheck && npm run build\s*$/m.test(codeBlock),
    'the two-command pair alone is not the gate: it skips lint, the unit suite and three tsconfig programs',
  );
  assert.match(section, /not\b[^\n]*\bgate/i, 'the section must say the two-command pair is not the gate');

  // W10-R4-F1 (2026-12-18): even the "full" gate omitted the native/release
  // node tests, the Python archive/privacy guards and the boot-weight guard —
  // all three are web-job lanes, so an agent could call a change verified while
  // CI was red. The documented gate must be runnable one command per line
  // (PowerShell 5.1 cannot chain with &&) and every line must be a real lane.
  const documented = codeBlock
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);

  assert.ok(
    documented.some(
      (line) =>
        /^node --test\b/.test(line) &&
        /scripts\/\*\.test\.cjs/.test(line) &&
        /scripts\/\*\.test\.mjs/.test(line) &&
        /tests\/rules-mirror\.workflow\.test\.mjs/.test(line),
    ),
    'the gate must run the native/release node tests (scripts/*.test.cjs, scripts/*.test.mjs, tests/rules-mirror.workflow.test.mjs)',
  );
  assert.ok(
    documented.some((line) => /^python3? -m unittest discover -s scripts -p "test_\*\.py"$/.test(line)),
    'the gate must run the Python archive/privacy guards',
  );
  assert.ok(documented.includes('npm run check:budget'), 'the gate must run the boot-weight guard');
  // The gate's own build is CI's staging compile check, not a production build.
  assert.ok(
    documented.includes('npm run build -- --mode staging'),
    'the gate build must match CI: npm run build -- --mode staging',
  );

  // PowerShell 5.1 has no &&. The prose may NAME the operator when explaining
  // why it is banned; the runnable block must never use it.
  assert.ok(!/&&/.test(codeBlock), 'the gate block must not chain commands with && (PowerShell 5.1 cannot run it)');

  for (const line of documented) {
    const match = /^npm run ([\w:-]+)/.exec(line);
    if (!match) continue;
    assert.ok(pkg.scripts[match[1]], `AGENTS.md runs "npm run ${match[1]}", which package.json does not define`);
  }

  const ci = yaml.load(read('.github/workflows/ci.yml'));
  const webRunLines = (ci.jobs?.web?.steps || []).flatMap((step) =>
    String(step.run || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  );
  for (const line of documented) {
    assert.ok(
      webRunLines.includes(line),
      `the CI web job does not run this documented gate lane: ${line}`,
    );
  }
});

// ---------------------------------------------------------------------------
// W5-R4-F6 (2026-12-18): README still said "npm or pnpm", told readers to run a
// bare `npm install` (lifecycle scripts enabled, lockfile not authoritative),
// and claimed "118 automated tests passing across 22 test suites". `npm test`
// is the authority; a committed count goes stale between runs.
// ---------------------------------------------------------------------------

test('README pins npm ci --ignore-scripts and carries no stale test counts', () => {
  const readme = read('README.md');
  assert.ok(!/pnpm/i.test(readme), 'npm is the only supported package manager (DEPENDENCIES.md)');
  assert.ok(
    !/^\s*npm\s+install\b/m.test(readme),
    'a bare npm install re-resolves the lockfile and runs lifecycle scripts; document npm ci --ignore-scripts',
  );
  assert.match(readme, /npm ci --ignore-scripts/, 'the documented install must be the frozen, scripts-disabled one');
  assert.match(readme, /npm test/, 'npm test must be named as the test authority');
  assert.ok(
    !/\b\d+\s+(?:automated\s+)?tests?\b/i.test(readme),
    'README must not hardcode a test count; npm test is the authority',
  );
  assert.ok(
    !/\b\d+\s+test\s+suites?\b/i.test(readme),
    'README must not hardcode a test-suite count either',
  );
});

// ---------------------------------------------------------------------------
// W6-R4-F1 (2026-12-18): README §6 named six files that no longer exist
// (tests/porter-logistics, menu-86ing-combo, menu-inventory, tickets-sla,
// crm-royalty-ledger and src/test/kdsRoyalty.benchmark) and quoted a deleted
// benchmark's "1.32 Million operations/second". A reader following the list
// got ENOENT, and the number was unverifiable. Every test file named in the
// section must exist, and no perf/benchmark claim may come back.
// ---------------------------------------------------------------------------

test('every test file named in README §6 exists and no stale benchmark claim survives', () => {
  const readme = read('README.md');
  const start = readme.indexOf('## 6.');
  const end = readme.indexOf('## 7.', start);
  assert.ok(start !== -1 && end > start, 'README §6 (Mandatory Verification & Test Suite) not found');
  const section = readme.slice(start, end);

  assert.ok(
    !/million operations|ops\/sec|operations per second|benchmark\.test/i.test(section),
    'README §6 must not quote a benchmark number or name a benchmark file that no longer exists',
  );

  const refs = [...new Set(
    [...section.matchAll(/`((?:src|tests)\/[^`\s]+\.test\.tsx?)`/g)].map((match) => match[1]),
  )];
  assert.ok(refs.length >= 10, `expected the §6 domain list to name real suites, found ${refs.length}`);
  const missing = refs.filter((relative) => !fs.existsSync(path.join(ROOT, relative)));
  assert.deepStrictEqual(
    missing,
    [],
    `README §6 names test files that do not exist (npm test is the authority, but a dead path is still a lie):\n  ${missing.join('\n  ')}`,
  );
});

// ---------------------------------------------------------------------------
// W6-R4-F4 (2026-12-18): package.json still said 1.0.0 while
// android/version.properties (VERSION_NAME) and the pbxproj (MARKETING_VERSION)
// both said 1.0.1. The bump script now keeps package.json in sync; this pins
// the committed state so the drift cannot be reintroduced.
// ---------------------------------------------------------------------------

test('package.json version matches android VERSION_NAME and every committed iOS MARKETING_VERSION', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, `package.json version must be X.Y.Z, got ${JSON.stringify(pkg.version)}`);

  const props = read('android/version.properties');
  const androidName = /^VERSION_NAME=(.+)$/m.exec(props)?.[1]?.trim();
  assert.ok(androidName, 'android/version.properties has no VERSION_NAME');
  assert.strictEqual(pkg.version, androidName, 'package.json version must equal android VERSION_NAME');

  const pbx = read('ios/App/App.xcodeproj/project.pbxproj');
  const marketing = [
    ...new Set(
      [...pbx.matchAll(/MARKETING_VERSION\s*=\s*([^;]+);/g)].map((match) => match[1].trim().replace(/^"|"$/g, '')),
    ),
  ];
  assert.ok(marketing.length >= 1, 'project.pbxproj has no MARKETING_VERSION');
  for (const value of marketing) {
    assert.strictEqual(pkg.version, value, `package.json version must equal MARKETING_VERSION ${value}`);
  }

  // The lockfile duplicates the root version; keep all three in lockstep so
  // `npm ci` and the manifest never disagree about what is installed.
  const lock = JSON.parse(read('package-lock.json'));
  assert.strictEqual(lock.version, pkg.version, 'package-lock.json top-level version must equal package.json');
  assert.strictEqual(lock.packages[''].version, pkg.version, 'package-lock.json root package version must equal package.json');
});

// ---------------------------------------------------------------------------
// W7-R4-F1 (2026-12-18): five checkout steps left the workflow token in
// .git/config because `actions/checkout` persists credentials by default:
// ci.yml's web, secret-scan, android and release-aab jobs, plus
// secret-history-scan.yml. No lane here pushes with that token, so a persisted
// remote URL is pure blast radius for every npm script, Gradle build and test
// process that runs afterwards. Every checkout must opt out.
// ---------------------------------------------------------------------------

/** `[filename, parsedDocument]` for every workflow in the repository. */
function allWorkflowDocs() {
  const dir = path.join(ROOT, '.github', 'workflows');
  return fs
    .readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => [name, loadWorkflow(path.join('.github', 'workflows', name))]);
}

/**
 * Checkout steps that leave the GITHUB_TOKEN persisted. Only a literal YAML
 * `false` passes: the string "false" is also a truthy input for the action, so
 * it is reported as an offender.
 */
function checkoutsPersistingCredentials(workflowDocs) {
  const offenders = [];
  for (const [label, doc] of workflowDocs) {
    for (const [jobName, job] of Object.entries((doc && doc.jobs) || {})) {
      for (const step of job.steps || []) {
        if (!String(step.uses || '').startsWith('actions/checkout@')) continue;
        const persist = (step.with || {})['persist-credentials'];
        if (persist !== false) offenders.push(`${label}/${jobName}: persist-credentials=${JSON.stringify(persist)}`);
      }
    }
  }
  return offenders;
}

test('every workflow checkout step drops persisted credentials', () => {
  const docs = allWorkflowDocs();
  const checkouts = docs.flatMap(([, doc]) =>
    Object.values((doc && doc.jobs) || {}).flatMap((job) =>
      (job.steps || []).filter((step) => String(step.uses || '').startsWith('actions/checkout@')),
    ),
  );
  assert.ok(
    checkouts.length >= 11,
    `expected at least 11 checkout steps across the partner workflows, found ${checkouts.length} — the pin has gone blind`,
  );
  assert.deepStrictEqual(
    checkoutsPersistingCredentials(docs),
    [],
    'these checkout steps persist the GITHUB_TOKEN in .git/config; add `persist-credentials: false`',
  );
});

test('the checkout guard is not vacuous: it flags a bare checkout and a fetch-depth-only checkout', () => {
  const fixture = yaml.load(
    [
      'jobs:',
      '  job:',
      '    steps:',
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      '        with:',
      '          fetch-depth: 0',
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      '        with:',
      "          persist-credentials: 'false'",
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      '        with:',
      '          fetch-depth: 0',
      '          persist-credentials: false',
      '      - run: node --test',
    ].join('\n'),
  );
  const offenders = checkoutsPersistingCredentials([['fixture.yml', fixture]]);
  assert.strictEqual(offenders.length, 2, `expected the two bad checkouts to be flagged, got ${offenders.join('; ')}`);
  assert.ok(offenders.every((entry) => entry.startsWith('fixture.yml/job:')), offenders.join('; '));
  assert.ok(
    offenders.some((entry) => entry.includes('"false"')),
    'the quoted "false" string is truthy for the action and must not pass',
  );
  // And a workflow with no checkout at all stays silent, so the guard never
  // invents offenders out of unrelated steps.
  assert.deepStrictEqual(
    checkoutsPersistingCredentials([['empty.yml', { jobs: { job: { steps: [{ run: 'node --test' }] } } }]]),
    [],
  );
});

// ---------------------------------------------------------------------------
// W7-R4-F3 (2026-12-18): src/test/a11yQueries.ts and
// src/test/fixtures/richStores.ts were excluded from every tsconfig program —
// tsconfig.json excludes src/test for bundle safety and no other program
// re-included them, so the shared test fixtures were never typechecked.
// ---------------------------------------------------------------------------

/** The fixture files the harness program must own. */
const SRC_TEST_FIXTURES = ['src/test/a11yQueries.ts', 'src/test/fixtures/richStores.ts'];

test('the test-harness program compiles src/test and the app program still excludes it', () => {
  const app = JSON.parse(read('tsconfig.json'));
  assert.ok(
    Array.isArray(app.exclude) && app.exclude.includes('src/test'),
    'tsconfig.json must keep excluding src/test: the app bundle must never pull fixtures in',
  );

  for (const fixture of SRC_TEST_FIXTURES) {
    assert.ok(fs.existsSync(path.join(ROOT, fixture)), `${fixture} is missing; update this pin`);
  }

  const harness = JSON.parse(read('tsconfig.test-harness.json'));
  assert.ok(Array.isArray(harness.include), 'tsconfig.test-harness.json has no include list');
  assert.ok(
    harness.include.includes('src/test/**/*'),
    'tsconfig.test-harness.json must include src/test/**/* — otherwise the fixtures are in no program',
  );
});

test('the test-harness include is not vacuous: the inherited exclude would hide src/test', () => {
  // TypeScript inherits `exclude` from the extended config; an include entry
  // alone is silently filtered out. This mirrors that rule so a future edit
  // that drops the empty `exclude` override goes red.
  const inheritsExclude = (harness, base) => (harness.exclude === undefined ? base.exclude : harness.exclude);
  const base = JSON.parse(read('tsconfig.json'));
  const harness = JSON.parse(read('tsconfig.test-harness.json'));

  const effective = inheritsExclude(harness, base);
  assert.ok(Array.isArray(effective), 'the effective exclude list could not be resolved');
  assert.deepStrictEqual(
    effective,
    [],
    `tsconfig.test-harness.json inherits exclude ${JSON.stringify(effective)}; src/test/**/* would be included and then filtered out again`,
  );

  // Fixture: the pre-fix harness shape (include added, no exclude override).
  const preFix = { include: ['tests/testEnv.ts', 'src/test/**/*'] };
  assert.deepStrictEqual(inheritsExclude(preFix, base), base.exclude, 'the fixture must reproduce the inherited exclude');
  assert.ok(
    inheritsExclude(preFix, base).includes('src/test'),
    'the fixture proves the old shape excluded the fixtures — this test would be vacuous otherwise',
  );
});

// ---------------------------------------------------------------------------
// W7-R4-F4 (2026-12-18): android/app/build.gradle defaulted to versionCode 1 /
// versionName "1.0.0" when android/version.properties was missing, unreadable
// or lacked a key. A release from a broken checkout then built as versionCode 1
// instead of failing. Every branch must throw and name the file.
// ---------------------------------------------------------------------------

/** Silent version fallbacks still present in an app build.gradle. */
function versionFallbackOffenders(gradleCode) {
  const offenders = [];
  if (/\bvCode\s*=\s*1\b/.test(gradleCode)) offenders.push('versionCode defaulted to 1');
  if (/\bvName\s*=\s*["']1\.0\.0["']/.test(gradleCode)) offenders.push('versionName defaulted to 1.0.0');
  if (/\?:\s*'1'/.test(gradleCode)) offenders.push("VERSION_CODE ?: '1' fallback");
  if (/\?:\s*'1\.0\.0'/.test(gradleCode)) offenders.push("VERSION_NAME ?: '1.0.0' fallback");
  if (!/canRead\(\)/.test(gradleCode)) offenders.push('the unreadable-file branch is unguarded');
  if (!/throw new GradleException/.test(gradleCode)) offenders.push('no fail-closed GradleException');
  if (!/version\.properties/.test(gradleCode)) offenders.push('the error text must name version.properties');
  if (!/VERSION_CODE/.test(gradleCode) || !/VERSION_NAME/.test(gradleCode)) {
    offenders.push('both required keys must be named');
  }
  // W8-R4-O3 (2026-12-18): `==~ /\d+/` accepts "0", which Play Console rejects
  // and scripts/bump-release-version.mjs refuses to derive from (its committed
  // base must be a positive integer). Any explicit lower bound of 1 will do.
  const boundsVersionCode =
    /<\s*1\b/.test(gradleCode) || // value < 1
    /\[\s*1-9\s*\]\s*(?:\[0-9\]|\\d)\*/.test(gradleCode) || // /[1-9][0-9]*/ or /[1-9]\d*/
    /VERSION_CODE[^\n]*\b(?:min|minimum)\b/i.test(gradleCode);
  if (!boundsVersionCode) offenders.push('VERSION_CODE is not bounded to >= 1 (0 would build)');
  return offenders;
}

/**
 * Silent marketing-version fallbacks still present in the bump script
 * (W8-R4-F1). Comments are stripped by codeLines before this runs, so prose may
 * name the old fallback but code may not contain one.
 */
function bumpScriptFallbackOffenders(scriptCode) {
  const offenders = [];
  if (/\?\?\s*["']\d+\.\d+\.\d+["']/.test(scriptCode)) offenders.push('VERSION_NAME has a literal ?? default');
  if (/\|\|\s*["']\d+\.\d+\.\d+["']/.test(scriptCode)) offenders.push('VERSION_NAME has a literal || default');
  if (/VERSION_NAME\s*\?\?\s*["']/.test(scriptCode)) offenders.push('VERSION_NAME still falls through to a default');
  if (!/missing VERSION_NAME/.test(scriptCode)) offenders.push('a missing VERSION_NAME must be named in the error');
  if (!/version\.properties/.test(scriptCode)) offenders.push('the error text must name android/version.properties');
  return offenders;
}

test('Gradle fails closed on a broken version.properties instead of defaulting to 1 / 1.0.0', () => {
  const gradleCode = codeLines(read('android/app/build.gradle'));
  assert.deepStrictEqual(
    versionFallbackOffenders(gradleCode),
    [],
    'android/app/build.gradle must throw a GradleException naming android/version.properties, never default the version',
  );

  // The committed tree must still resolve a real version from the file: no
  // defaults anywhere means a missing file is the only way to 1 / 1.0.0.
  const props = read('android/version.properties');
  const code = /^VERSION_CODE=(\d+)\s*$/m.exec(props);
  const name = /^VERSION_NAME=(\S+)\s*$/m.exec(props);
  assert.ok(code && name, 'android/version.properties must define VERSION_CODE and VERSION_NAME');
  assert.ok(Number(code[1]) > 1, `the committed versionCode must be past the old fallback, got ${code[1]}`);
  assert.notStrictEqual(name[1], '1.0.0', 'the committed VERSION_NAME must be past the old fallback');
});

test('the version fallback guard is not vacuous: the pre-fix block is flagged', () => {
  const preFix = [
    "def versionPropsFile = rootProject.file('version.properties')",
    'def vCode = 1',
    'def vName = "1.0.0"',
    'if (versionPropsFile.canRead()) {',
    '    def vProps = new Properties()',
    '    vProps.load(new FileInputStream(versionPropsFile))',
    "    vCode = (vProps['VERSION_CODE'] ?: '1').toInteger()",
    "    vName = vProps['VERSION_NAME'] ?: '1.0.0'",
    '}',
  ].join('\n');
  const offenders = versionFallbackOffenders(preFix);
  assert.ok(
    offenders.filter((entry) => entry.startsWith('versionCode') || entry.startsWith('versionName')).length === 2,
    `expected both defaults to be flagged, got ${offenders.join('; ')}`,
  );
  assert.ok(
    offenders.some((entry) => entry.includes('GradleException')),
    'the pre-fix block must be flagged for having no fail-closed branch',
  );
});

// ---------------------------------------------------------------------------
// W8-R4-O3 (2026-12-18): the replacement regex for the old fallback was
// `rawVersionCode ==~ /\d+/`, which still accepts "0" — the one value Play
// Console refuses to upload and scripts/bump-release-version.mjs refuses to
// derive from (committed + 1 + offset needs a committed base >= 1). The build
// must refuse it by name instead of signing versionCode 0.
// ---------------------------------------------------------------------------

test('Gradle requires a VERSION_CODE >= 1 and refuses 0, matching the bump script', () => {
  const gradleCode = codeLines(read('android/app/build.gradle'));
  assert.ok(
    !versionFallbackOffenders(gradleCode).some((entry) => entry.includes('bounded to >= 1')),
    'android/app/build.gradle must bound VERSION_CODE below by 1; /\\d+/ alone accepts 0',
  );
  // The bound must be a real comparison, not a comment that mentions one.
  assert.match(gradleCode, /<\s*1\b/, 'the versionCode guard needs an explicit `< 1` refusal');

  // The bump script is the other half of the contract: it cannot derive from a
  // committed 0 either (resolveCandidate requires a positive integer).
  const bumpScript = codeLines(read('scripts/bump-release-version.mjs'));
  assert.match(
    bumpScript,
    /committed\s*<\s*1\b/,
    'resolveCandidate must keep refusing a committed base below 1',
  );

  // Non-vacuous: a `\d+`-only guard with no lower bound is flagged.
  const zeroAccepts = [
    "def versionPropsFile = rootProject.file('version.properties')",
    'if (!versionPropsFile.canRead()) {',
    '    throw new GradleException("Unreadable version.properties")',
    '}',
    "def rawVersionCode = versionProps.getProperty('VERSION_CODE')?.trim()",
    'if (!(rawVersionCode ==~ /\\d+/)) {',
    '    throw new GradleException("Bad VERSION_CODE / VERSION_NAME in version.properties")',
    '}',
    'def vCode = rawVersionCode.toInteger()',
  ].join('\n');
  assert.ok(
    versionFallbackOffenders(zeroAccepts).some((entry) => entry.includes('bounded to >= 1')),
    'a //d+/-only guard must be flagged: it builds versionCode 0',
  );
});

// ---------------------------------------------------------------------------
// W8-R4-F1 (2026-12-18): scripts/bump-release-version.mjs defaulted a missing
// VERSION_NAME to 1.0.0, then wrote the key back — so Gradle's fail-closed check
// saw a complete version.properties and the release shipped a marketing version
// nobody chose. bump-release-version.test.mjs pins the runtime behaviour; this
// pins the source against the fallback coming back.
// ---------------------------------------------------------------------------

test('bump-release-version.mjs has no silent VERSION_NAME default and names the file', () => {
  const script = codeLines(read('scripts/bump-release-version.mjs'));
  assert.deepStrictEqual(
    bumpScriptFallbackOffenders(script),
    [],
    'the bump must fail closed on a missing VERSION_NAME, never substitute 1.0.0',
  );

  // Non-vacuous: the pre-fix expression is flagged for both the default and the
  // absent file-naming error.
  const preFix = 'const name = opts.name ?? validateVersionName(props.VERSION_NAME ?? "1.0.0");';
  const offenders = bumpScriptFallbackOffenders(preFix);
  assert.ok(
    offenders.some((entry) => /literal \?\? default|falls through/.test(entry)),
    `the pre-fix default must be flagged, got ${offenders.join('; ')}`,
  );
  assert.ok(
    offenders.some((entry) => entry.includes('missing VERSION_NAME')),
    'the pre-fix expression must be flagged for never naming the missing key',
  );
});

// ---------------------------------------------------------------------------
// W9-R4-F5 (2026-12-18): three guard suites spawned bare `python`, which the
// workflows never call — they call `python3`. On a host without the alias the
// preflight/TOML tests skipped (android) or degraded (gitleaks), so a broken
// approval block could pass CI in silence. They now resolve python3 first,
// python second, and fail when neither exists. This pins the pattern across the
// suites so the next host-dependent probe cannot reintroduce a silent skip.
// ---------------------------------------------------------------------------

test('Python-invoking guards resolve python3 before python and fail instead of skipping', () => {
  const suites = [
    'scripts/validate-release-pipeline.test.cjs',
    'scripts/validate-android-compile-workflow.test.cjs',
    'scripts/validate-ios-workflow.test.cjs',
  ];
  for (const relative of suites) {
    const text = read(relative);
    assert.doesNotMatch(
      text,
      /spawnSync\(\s*'python'/,
      `${relative}: spawn the resolved interpreter, not bare 'python' — the workflows run python3`,
    );
    assert.match(text, /require\('\.\/python-runner\.cjs'\)/, `${relative}: must resolve python3 then python`);
    assert.doesNotMatch(
      text,
      /t\.(?:skip|diagnostic)\([^\n]*python/i,
      `${relative}: a missing interpreter must fail the test, not skip it`,
    );
  }

  const runner = read('scripts/python-runner.cjs');
  assert.match(runner, /\[['"]python3['"],\s*['"]python['"]\]/, 'the candidate order must stay python3 then python');
  const resolved = resolvePythonInterpreter();
  assert.ok(resolved, 'no Python interpreter on this host — the guard suites cannot run');
  if (spawnSync('python3', ['--version'], { encoding: 'utf8' }).status === 0) {
    assert.strictEqual(resolved, 'python3', 'the resolver must prefer python3 whenever the host has it');
  }

  // The order exists because CI invokes python3; prove that is still true.
  for (const relative of ['.github/workflows/ci.yml', '.github/workflows/ios-build.yml']) {
    assert.match(read(relative), /python3[ -]/, `${relative}: this lane runs python3, so the guards must exercise it first`);
  }
});

// ---------------------------------------------------------------------------
// Wave C8 (P-42, 2026-12-27): R8/minify parity with customer, shared Xcode
// scheme, and menu-asset AAB ceiling.
// ---------------------------------------------------------------------------

test('release stays unminified with no dead proguardFiles entry and keeps starting rules', () => {
  const code = codeLines(read('android/app/build.gradle'));
  assert.match(code, /minifyEnabled\s+false/, 'R8 stays off until a device-verified release build exists');
  assert.match(code, /shrinkResources\s+false/, 'resource shrinking must stay off while minifyEnabled is false');
  assert.ok(
    !/proguardFiles/.test(code),
    'a proguardFiles entry with minifyEnabled false is dead config; re-add it together with R8',
  );
  const rules = read('android/app/proguard-rules.pro');
  assert.match(rules, /-keep class com\.getcapacitor\.\*\* \{ \*; \}/);
  assert.match(rules, /-keep class com\.burgonomics\.partner\.\*\* \{ \*; \}/);
  assert.match(rules, /@android\.webkit\.JavascriptInterface/);
  assert.match(rules, /proguard-android-optimize\.txt/);
});

test('shared iOS App.xcscheme exists and targets the PBXNativeTarget App in project.pbxproj', () => {
  const schemeRel = 'ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme';
  assert.ok(fs.existsSync(path.join(ROOT, schemeRel)), `missing shared scheme ${schemeRel}`);
  const scheme = read(schemeRel);
  const pbx = read('ios/App/App.xcodeproj/project.pbxproj');
  const targetMatch = /([0-9A-F]{24}) \/\* App \*\/ = \{\s*isa = PBXNativeTarget;/.exec(pbx);
  assert.ok(targetMatch, 'could not locate PBXNativeTarget App in project.pbxproj');
  const targetId = targetMatch[1];

  assert.match(scheme, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(scheme, /<Scheme\b[^>]*\bversion = "1\.7"/);
  const refs = [...scheme.matchAll(/<BuildableReference\b[^>]*>/g)].map((m) => m[0]);
  assert.ok(refs.length >= 3, `expected Build/Launch/Profile BuildableReferences, got ${refs.length}`);
  for (const ref of refs) {
    assert.match(ref, new RegExp(`BlueprintIdentifier = "${targetId}"`));
    assert.match(ref, /BuildableName = "App\.app"/);
    assert.match(ref, /BlueprintName = "App"/);
    assert.match(ref, /ReferencedContainer = "container:App\.xcodeproj"/);
  }
  assert.match(scheme, /<ArchiveAction\b[^>]*\bbuildConfiguration = "Release"/);
});

test('public/images/menu stays within the AAB asset size ceiling', () => {
  const menuDir = path.join(ROOT, 'public', 'images', 'menu');
  let totalBytes = 0;
  const oversized = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const size = fs.statSync(full).size;
        totalBytes += size;
        if (size > 1100 * 1024) {
          oversized.push(`${path.relative(menuDir, full)} (${size} B)`);
        }
      }
    }
  };
  walk(menuDir);
  assert.deepStrictEqual(
    oversized,
    [],
    `menu assets exceed 1100 KiB per file: ${oversized.join(', ')}`,
  );
  assert.ok(
    totalBytes <= 25 * 1024 * 1024,
    `public/images/menu (${totalBytes} B) exceeds 25 MiB AAB asset ceiling`,
  );
});

