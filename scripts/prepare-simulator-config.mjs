// CI simulator fixture only: never used by production preparation or archive jobs.
//
// Importing this module must have NO side effects. The fixture is written only
// when the file runs as a CLI (the explicit GitHub macOS simulator lane).
//
// W10-R4-F9: the writes used to run at import time, so any importer — a guard, a
// bundler, a mistaken `node -e "import(...)"` — silently overwrote `.env`,
// `.env.staging` and the iOS plist with the CI fixture, in whatever directory it
// happened to run. The generated files are also owner-only (0600) on POSIX now,
// because an env file is an env file even when its values are fake.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Still nonfunctional, but Firebase's native SDK rejects malformed key shapes at launch.
const FAKE_API_KEY = 'ACiSimulatorNotARealApiKey'.padEnd(39, '0');

// 0600 = owner read/write only. POSIX honours those bits; Windows has no
// equivalent (Node maps only the read-only attribute onto the mode), which is
// why the lane never depends on the mode there. It is defence in depth for the
// unix runners, not an access-control boundary on Windows.
const FIXTURE_FILE_MODE = 0o600;

const DOTENV_VALUES = {
  VITE_APP_ENV: 'staging', VITE_FIREBASE_API_KEY: FAKE_API_KEY,
  VITE_FIREBASE_AUTH_DOMAIN: 'ci-simulator.invalid', VITE_FIREBASE_PROJECT_ID: 'ci-simulator',
  VITE_FIREBASE_STORAGE_BUCKET: 'ci-simulator.invalid', VITE_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
  VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
  VITE_API_BASE_URL: 'https://ci-simulator.invalid/api', VITE_API_BASE: 'https://ci-simulator.invalid/api',
  VITE_PAYMENTS_API_BASE_URL: 'https://ci-simulator.invalid/api/payments',
  VITE_FUNCTIONS_API_URL: 'https://ci-simulator.invalid/api',
  VITE_RAZORPAY_KEY_ID: 'rzp_test_ci_compile_only', VITE_PUSH_ENABLED: 'false', VITE_FCM_ENABLED: 'false',
};

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>BUNDLE_ID</key><string>com.burgonomics.partner</string>
<key>PROJECT_ID</key><string>ci-simulator</string>
<key>GOOGLE_APP_ID</key><string>1:1234567890:ios:abcdef123456abcd</string>
<key>GCM_SENDER_ID</key><string>1234567890</string>
<key>API_KEY</key><string>${FAKE_API_KEY}</string>
<key>PLIST_VERSION</key><string>1</string>
<key>IS_ADS_ENABLED</key><false/><key>IS_ANALYTICS_ENABLED</key><false/>
</dict></plist>`;

/** The fixture contents, built without touching the filesystem. */
export function buildSimulatorFixture() {
  return {
    dotenv: Object.entries(DOTENV_VALUES).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n',
    plist: PLIST,
  };
}

/**
 * Writes the fixture into `cwd` and returns the dist-relative paths it wrote.
 * Exported so a test can prove the CLI output without spawning, but it still
 * runs only when called explicitly — never on import.
 */
export function writeSimulatorFixture({ cwd = process.cwd() } = {}) {
  const fixture = buildSimulatorFixture();
  const files = [
    ['.env.staging', fixture.dotenv],
    ['.env', fixture.dotenv],
    [join('ios', 'App', 'App', 'GoogleService-Info.plist'), fixture.plist],
  ];
  for (const [relativePath, contents] of files) {
    const target = join(cwd, relativePath);
    // `mode` on writeFileSync only decides permissions when the file is
    // CREATED: a committed `.env.staging` (it is checked in) or an existing
    // `.env` would silently keep its old bits. chmod after the write makes the
    // owner-only promise true on every run, not just on a fresh checkout.
    writeFileSync(target, contents, { mode: FIXTURE_FILE_MODE });
    if (process.platform !== 'win32') chmodSync(target, FIXTURE_FILE_MODE);
  }
  return files.map(([relativePath]) => relativePath);
}

function main() {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'macOS' || process.env.CI_SIMULATOR_ONLY !== 'true') {
    throw new Error('Compile-only fixture is restricted to the explicit GitHub macOS simulator lane');
  }
  writeSimulatorFixture();
  console.log('Explicit simulator compile fixture prepared; non-live, not distributable.');
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  try {
    main();
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
