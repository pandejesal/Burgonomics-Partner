'use strict';
// Static pins for the partner release pipeline's native config (2026-12-16):
// mac-build ordering, no unused fetch background mode, data-extraction
// exclusion, App Link path segmentation, capacitor.config drift, and the
// cert-verify script. Pure file reads -- no build, no Gradle.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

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
// R4-F7 (2026-12-17): the gitleaks pin was not resolvable upstream — it only
// worked from the runner's action cache. ff98106e is the v2.3.9 tag commit
// (verified with `gh api repos/gitleaks/gitleaks-action/git/refs/tags/v2.3.9`).
// ---------------------------------------------------------------------------

const GITLEAKS_V2_3_9 = 'ff98106e4c7b2bc287b24eaf42907196329070c7';

test('the gitleaks action is pinned to the resolvable v2.3.9 commit', () => {
  const ci = read('.github/workflows/ci.yml');
  const pin = /gitleaks\/gitleaks-action@([0-9a-f]{40})/.exec(ci);
  assert.ok(pin, 'gitleaks action pin missing');
  assert.strictEqual(pin[1], GITLEAKS_V2_3_9, 'gitleaks must pin the v2.3.9 commit');
  assert.ok(
    !ci.includes('dcedce43c6f43de0b836d1fe38946645c9c638dc'),
    'the upstream-unreachable pin must not come back',
  );
  // No other workflow may carry the dead SHA either.
  for (const name of fs.readdirSync(path.join(ROOT, '.github', 'workflows'))) {
    if (!/\.ya?ml$/.test(name)) continue;
    assert.ok(
      !read(path.join('.github', 'workflows', name)).includes('dcedce43c6f43de0b836d1fe38946645c9c638dc'),
      `${name} still pins the unreachable gitleaks commit`,
    );
  }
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

/** Top-level TOML tables: table name -> its raw body (comments and blanks dropped). */
function tomlTables(text) {
  const tables = new Map();
  let current = null;
  let body = [];
  const flush = () => {
    if (current) tables.set(current, body.join('\n'));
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

test('the gitleaks config extends the default ruleset instead of replacing it', (t) => {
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
  // The documented false positive must stay exempt, scoped to those two files.
  const allowlist = tables.get('allowlist') ?? tables.get('allowlists') ?? '';
  assert.match(allowlist, /\.env\\\.staging/, 'the staging env-file exemption must stay');
  assert.match(allowlist, /\.env\\\.example/, 'the example env-file exemption must stay');
  // gitleaks rejects a config that carries both the old and the new key.
  assert.ok(
    !(tables.has('allowlist') && tables.has('allowlists')),
    '[allowlist] and [[allowlists]] cannot be used side by side',
  );

  // Strict parse when python is on the host: proves the file is valid TOML and
  // that the decoded truth is what the assertions above claim.
  const probe = spawnSync('python', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    t.diagnostic('python not available — gitleaks config verified structurally only');
    return;
  }
  const script = [
    'import json, sys, tomllib',
    'with open(sys.argv[1], "rb") as fh:',
    '    cfg = tomllib.load(fh)',
    'print(json.dumps({',
    '    "use_default": cfg.get("extend", {}).get("useDefault"),',
    '    "allowlist": cfg.get("allowlist") or cfg.get("allowlists") or [],',
    '}))',
  ].join('\n');
  const parsed = spawnSync('python', ['-c', script, path.join(ROOT, '.gitleaks.toml')], { encoding: 'utf8' });
  assert.strictEqual(parsed.status, 0, `.gitleaks.toml is not valid TOML:\n${parsed.stderr}`);
  const decoded = JSON.parse(parsed.stdout);
  assert.strictEqual(decoded.use_default, true, 'decoded config does not extend the default ruleset');
  const allowlists = Array.isArray(decoded.allowlist) ? decoded.allowlist : [decoded.allowlist];
  assert.ok(
    allowlists.some((entry) => (entry.paths || []).some((p) => /env.*staging/.test(p))),
    'decoded allowlist lost the .env.staging path exemption',
  );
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
