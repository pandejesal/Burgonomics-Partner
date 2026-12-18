// Manual-dispatch client-demo lane only (GitHub Actions macOS simulator).
// No production keys, signing or store submission, and no local invocation:
// the CLI entry refuses unless GITHUB_ACTIONS/RUNNER_OS/CI_SIMULATOR_ONLY match
// the workflow. prepareDemoConfig() itself is pure and import-safe.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PROJECT = 'burgonomics-7faa8';
const API = `https://asia-south1-${PROJECT}.cloudfunctions.net/api`;
const ALIASES = ['VITE_API_BASE_URL', 'VITE_API_BASE', 'VITE_FUNCTIONS_API_URL'];

// 0600 = owner read/write only. POSIX honours those bits; Windows has no
// equivalent (Node maps only the read-only attribute onto the mode), which is
// why the lane never depends on the mode there. Defence in depth for the unix
// runner, not an access-control boundary on Windows.
const FILE_MODE = 0o600;

export function prepareDemoConfig(env, bundleId) {
  if (!['com.burgonomics', 'com.burgonomics.partner'].includes(bundleId)) throw new Error('Unknown demo bundle');
  if (!env.MOBILE_STAGING_ENV) throw new Error('Missing MOBILE_STAGING_ENV');
  let values;
  try { values = JSON.parse(env.MOBILE_STAGING_ENV); } catch { throw new Error('MOBILE_STAGING_ENV must be a JSON object'); }
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('MOBILE_STAGING_ENV must be a JSON object');
  if (values.VITE_APP_ENV !== 'staging' || values.VITE_FIREBASE_PROJECT_ID !== PROJECT) throw new Error('Demo must use the designated staging project');
  const required = ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_STORAGE_BUCKET', 'VITE_FIREBASE_MESSAGING_SENDER_ID', 'VITE_FIREBASE_APP_ID', 'VITE_API_BASE_URL', 'VITE_RAZORPAY_KEY_ID'];
  for (const key of required) if (typeof values[key] !== 'string' || !values[key].trim()) throw new Error(`Staging config missing ${key}`);
  for (const [key, value] of Object.entries(values)) {
    if (!/^VITE_[A-Z0-9_]+$/.test(key) || typeof value !== 'string' || /[\r\n$]/.test(value)) throw new Error('Unsupported staging key/value syntax');
    if (/MOCK/.test(key) && !['false', '0', ''].includes(value)) throw new Error('Demo may not enable mocks');
    if (/rzp_live_/.test(value)) throw new Error('Live payment key forbidden in demo');
  }
  if (!/^rzp_test_[A-Za-z0-9_]+$/.test(values.VITE_RAZORPAY_KEY_ID)) throw new Error('Demo requires a Razorpay test key');
  for (const key of ALIASES) if (values[key] && values[key] !== API) throw new Error('Demo API must be the designated staging endpoint');
  if (values.VITE_PAYMENTS_API_BASE_URL && values.VITE_PAYMENTS_API_BASE_URL !== `${API}/payments`) throw new Error('Demo payments API must use staging');
  const secret = env.STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64;
  if (!secret) throw new Error('Missing STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64');
  const native = Buffer.from(secret, 'base64').toString('utf8');
  const field = key => native.match(new RegExp(`<key>\\s*${key}\\s*</key>\\s*<string>([^<]+)</string>`))?.[1];
  if (!native.includes('<plist') || field('BUNDLE_ID') !== bundleId || field('PROJECT_ID') !== PROJECT ||
      field('GCM_SENDER_ID') !== values.VITE_FIREBASE_MESSAGING_SENDER_ID || !/^A[\w-]{38}$/.test(field('API_KEY') || '') ||
      !field('GOOGLE_APP_ID')?.includes(':ios:')) throw new Error('Native staging Firebase configuration mismatch');
  // The legacy push flags are written false for fixture compatibility; no
  // source reads them, and push/APNs delivery is not claimed by this lane.
  const configured = { ...values, ...Object.fromEntries(ALIASES.map(key => [key, API])), VITE_PAYMENTS_API_BASE_URL: `${API}/payments`, VITE_PUSH_ENABLED: 'false', VITE_FCM_ENABLED: 'false' };
  return { dotenv: Object.entries(configured).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', native };
}

/**
 * Writes the demo configuration and returns the relative paths written.
 * Exported so a test can prove content and POSIX modes without relying on the
 * CI-lane env, but it still runs only when called explicitly.
 *
 * `mode` on writeFileSync only decides permissions when the file is CREATED:
 * an existing `.env`, `.env.staging` or plist would silently keep its old bits.
 * chmod after the write makes the owner-only promise true on every run.
 */
export function writeDemoFiles(result, { cwd = process.cwd() } = {}) {
  const files = [
    ['.env.staging', result.dotenv],
    ['.env', result.dotenv],
    [join('ios', 'App', 'App', 'GoogleService-Info.plist'), result.native],
  ];
  for (const [relative, contents] of files) {
    const target = join(cwd, relative);
    writeFileSync(target, contents, { mode: FILE_MODE });
    if (process.platform !== 'win32') chmodSync(target, FILE_MODE);
  }
  return files.map(([relative]) => relative);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'macOS' || process.env.CI_SIMULATOR_ONLY !== 'true') throw new Error('Demo configuration is restricted to the manual macOS simulator lane');
    const name = JSON.parse(readFileSync('package.json', 'utf8')).name;
    const bundleId = name === 'burgonomics-partner' ? 'com.burgonomics.partner' : name === 'burgonomics' ? 'com.burgonomics' : '';
    const result = prepareDemoConfig(process.env, bundleId);
    writeDemoFiles(result);
    console.log('Staging-shaped demo configuration validated (legacy push flags false; push not tested); no values logged.');
  } catch (error) { console.error(`::error::${error.message}`); process.exitCode = 1; }
}
