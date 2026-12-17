import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  FIREBASE_IOS_SDK_VERSION,
  configurePackage,
  ensureGoogleServiceInfoPlist,
} from './configure-ios-firebase.mjs';
test('Firebase products survive Capacitor sync without duplicate dependencies', () => {
 const fixture = '    dependencies: [\n            dependencies: [';
 const result = configurePackage(fixture);
 assert.match(result, /firebase-ios-sdk.git/);
 assert.match(result, /FirebaseMessaging/);
 assert.match(result, /FirebaseCore/);
 assert.equal(configurePackage(result), result);
});
test('firebase-ios-sdk is pinned exact, never a floating major range', () => {
 const fixture = '    dependencies: [\n            dependencies: [';
 const result = configurePackage(fixture);
 // `.upToNextMajor(from:)` admitted any 12.x release, so two checkouts without
 // a committed Package.resolved could build against different Firebase SDKs.
 assert.match(
  result,
  new RegExp(`firebase-ios-sdk\\.git", \\.exact\\("${FIREBASE_IOS_SDK_VERSION.replace(/\./g, '\\.')}"\\)`),
 );
 assert.ok(!result.includes('upToNextMajor'), 'upToNextMajor must not come back');
 assert.ok(!result.includes('upToNextMinor'), 'upToNextMinor would drift the same way');
});
test('an existing range is normalised to the exact pin and stays idempotent', () => {
 const fixture = [
  '    dependencies: [',
  '        .package(url: "https://github.com/firebase/firebase-ios-sdk.git", .upToNextMajor(from: "12.7.0")),',
  '        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.6.0"),',
  '    ],',
 ].join('\n');
 const result = configurePackage(fixture);
 assert.match(result, /firebase-ios-sdk\.git", \.exact\("12\.7\.0"\)/);
 assert.ok(!result.includes('upToNextMajor'));
 // The unrelated Capacitor pin must survive the rewrite untouched.
 assert.match(result, /capacitor-swift-pm\.git", exact: "8\.6\.0"/);
 assert.equal(configurePackage(result), result, 'normalisation must be idempotent');
});
test('an unrecognised firebase-ios-sdk requirement fails closed instead of floating', () => {
 const fixture = [
  '    dependencies: [',
  '        .package(url: "https://github.com/firebase/firebase-ios-sdk.git", branch: "main")',
  '    ],',
 ].join('\n');
 assert.throws(() => configurePackage(fixture), /unrecognised form/);
});
test('the App Check plugin gets a package identity of its own', () => {
 const fixture = '        .package(name: "CapacitorFirebaseAppCheck", path: "../../../node_modules/@capacitor-firebase/app-check"),';
 const result = configurePackage(fixture);
 assert.ok(!result.includes('node_modules/@capacitor-firebase/app-check'));
 assert.match(result, /path: "\.\.\/LocalPackages\/capacitor-firebase-app-check"/);
 assert.equal(configurePackage(result), result);
});
// `npx cap sync ios` regenerates Package.swift from the installed @capacitor/ios,
// and this generator only rewrites the Firebase requirement — so a committed
// capacitor-swift-pm pin that lags the npm package is silently overwritten on
// the next sync (8.5.2 vs the 8.6.x tree, review finding R4-F6). This pins the
// committed file to whatever npm actually installed.
test('the committed capacitor-swift-pm pin equals the installed @capacitor/ios version', (t) => {
 const installedPath = 'node_modules/@capacitor/ios/package.json';
 if (!existsSync(installedPath)) {
  t.skip('node_modules not installed; cannot cross-check the Capacitor SPM pin');
  return;
 }
 const installed = JSON.parse(readFileSync(installedPath, 'utf8')).version;
 const spm = readFileSync('ios/App/CapApp-SPM/Package.swift', 'utf8');
 const pin = /capacitor-swift-pm\.git",\s*exact:\s*"([^"]+)"/.exec(spm);
 assert.ok(pin, 'committed Package.swift must pin capacitor-swift-pm with an exact version');
 assert.equal(pin[1], installed, `Package.swift pins ${pin[1]} but @capacitor/ios is ${installed}; cap sync would rewrite it`);
});
test('fresh clone fails closed when the plist is absent and no env supplies it', () => {
 const io = { exists: () => false, read: () => '', write: () => assert.fail('must not write') };
 assert.throws(() => ensureGoogleServiceInfoPlist({}, 'ios/App/App/GoogleService-Info.plist', io), /absent.*gitignored/);
});
test('plist is generated from GOOGLE_SERVICE_INFO_PLIST_BASE64', () => {
 const plist = '<plist><dict><key>BUNDLE_ID</key></dict></plist>';
 let written = null;
 const io = { exists: () => false, read: () => '', write: (p, s) => { written = s; } };
 const env = { GOOGLE_SERVICE_INFO_PLIST_BASE64: Buffer.from(plist).toString('base64') };
 assert.equal(ensureGoogleServiceInfoPlist(env, 'x.plist', io), 'generated');
 assert.equal(written, plist);
});
test('non-plist env payload and non-plist existing file are refused', () => {
 const io = { exists: () => true, read: () => 'not a plist', write: () => {} };
 assert.throws(() => ensureGoogleServiceInfoPlist({}, 'x.plist', io), /not a plist/);
 const bad = { GOOGLE_SERVICE_INFO_PLIST_BASE64: Buffer.from('hello').toString('base64') };
 assert.throws(() => ensureGoogleServiceInfoPlist(bad, 'x.plist', { ...io, exists: () => false }), /must decode/);
});
