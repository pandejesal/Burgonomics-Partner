'use strict';
// Static pins for the partner release pipeline's native config (2026-12-16):
// mac-build ordering, no unused fetch background mode, data-extraction
// exclusion, App Link path segmentation, capacitor.config drift, and the
// cert-verify script. Pure file reads -- no build, no Gradle.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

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

