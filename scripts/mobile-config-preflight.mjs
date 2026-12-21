#!/usr/bin/env node
/**
 * Mobile build preflight — fail closed before a broken artifact is produced.
 *
 * Two separate startup failures already shipped from this worktree:
 *   1. missing .env -> invalid Firebase web API key at splash
 *   2. missing android/app/google-services.json -> native FirebaseApp not initialized
 *
 * Platform modes:
 *   --platform=shared   (default) public web config only. Used by the shared
 *                       `build:mobile` path, including direct iOS/mac workflows.
 *   --platform=ios      public web config + the registered Apple Firebase plist
 *                       (BUNDLE_ID == com.burgonomics.partner and PROJECT_ID ==
 *                       VITE_FIREBASE_PROJECT_ID). Never demands Android files.
 *   --platform=android  public web config + matching native package/project +
 *                       Google Services Gradle plugin. Used by Android sync and
 *                       unavoidable Android preBuild.
 *   unknown             non-zero.
 *
 * Output is intentionally value-blind: required env key NAMES and pass/fail
 * reasons, never the values. No server credentials are read or retained.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLATFORMS = Object.freeze(['shared', 'ios', 'android']);
export const DEFAULT_PLATFORM = 'shared';

export const REQUIRED_PUBLIC_FIREBASE_KEYS = Object.freeze([
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
]);

export const PARTNER_PACKAGE = 'com.burgonomics.partner';

/**
 * Vite mode a production mobile build runs in (`vite build` defaults to
 * production; the staging script passes `--mode=staging` explicitly).
 */
export const DEFAULT_ENV_MODE = 'production';

/**
 * A single env file override, kept for callers that read exactly one file.
 * Prefer `envFilesForMode`: a production build does not read `.env` alone.
 */
export const DEFAULT_ENV_PATH = '.env';

/**
 * Files Vite loads for a build, in load order; for a repeated key the LAST
 * assignment wins. `.env.production` is written by prepare-native-config.mjs
 * (it deliberately never overwrites a developer's `.env`), so a preflight that
 * read `.env` only would fail on a fresh checkout or validate stale values on
 * a dev box.
 */
export function envFilesForMode(mode = DEFAULT_ENV_MODE) {
  const normalised = String(mode ?? '').trim() || DEFAULT_ENV_MODE;
  return ['.env', '.env.local', `.env.${normalised}`, `.env.${normalised}.local`];
}

export const DEFAULT_NATIVE_PATH = 'android/app/google-services.json';
export const DEFAULT_GRADLE_PATH = 'android/app/build.gradle';
export const DEFAULT_IOS_PLIST_PATH = 'ios/App/App/GoogleService-Info.plist';

const unquote = (value) => {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
};

/** Parse only public Vite keys; never retain server credentials. */
export function parsePublicEnv(text) {
  const publicKeys = new Set([
    ...REQUIRED_PUBLIC_FIREBASE_KEYS,
    // Legacy, no src consumer: parsed only so demo/simulator fixtures that
    // still write them round-trip. Never required.
    'VITE_FCM_ENABLED',
    'VITE_FCM_VAPID_KEY',
  ]);
  const out = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const index = line.indexOf('=');
    const key = line.slice(0, index).trim();
    if (!publicKeys.has(key)) continue;
    out[key] = unquote(line.slice(index + 1));
  }
  return out;
}

/** Extract only the non-secret identity fields used for matching. */
export function parseNativeConfig(text) {
  const parsed = JSON.parse(String(text ?? ''));
  const projectId = parsed?.project_info?.project_id;
  const packages = Array.isArray(parsed?.client)
    ? parsed.client
        .map((client) => client?.client_info?.android_client_info?.package_name)
        .filter((name) => typeof name === 'string' && name.length > 0)
    : [];
  return {
    projectId: typeof projectId === 'string' ? projectId : '',
    packages,
  };
}

/**
 * Parse the two identity fields of an Apple GoogleService-Info.plist.
 *
 * R4-F3: `--platform=ios` used to return before touching the native side, so a
 * plist registered for another bundle (or the staging project) passed. Only
 * BUNDLE_ID and PROJECT_ID are read; API keys and other values are ignored and
 * never printed.
 */
export function parseGoogleServiceInfoPlist(text) {
  const source = String(text ?? '');
  const field = (key) => {
    const match = new RegExp(
      `<key>\\s*${key}\\s*</key>\\s*<string>([^<]*)</string>`,
    ).exec(source);
    return match ? match[1].trim() : '';
  };
  return {
    bundleId: field('BUNDLE_ID'),
    projectId: field('PROJECT_ID'),
  };
}

/** Supports `--platform=ios`, `--platform ios`, `--mode=staging` and `--mode staging`. */
export function parsePlatformArgs(argv = []) {
  let platform = DEFAULT_PLATFORM;
  let mode = DEFAULT_ENV_MODE;
  const errors = [];
  const args = Array.isArray(argv) ? argv : [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index]);
    if (arg === '--platform') {
      const value = args[index + 1];
      if (!value) {
        errors.push('--platform requires a value');
        break;
      }
      platform = String(value);
      index += 1;
    } else if (arg.startsWith('--platform=')) {
      platform = arg.slice('--platform='.length);
    } else if (arg === '--mode') {
      const value = args[index + 1];
      if (!value) {
        errors.push('--mode requires a value');
        break;
      }
      mode = String(value);
      index += 1;
    } else if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length);
    } else {
      errors.push(`unknown argument: ${arg}`);
    }
  }
  return { platform, mode, errors };
}

export function validateMobileConfig({
  envText,
  nativeText,
  gradleText,
  iosPlistText,
  expectedPackage = PARTNER_PACKAGE,
  platform = DEFAULT_PLATFORM,
} = {}) {
  const normalizedPlatform = String(platform ?? '').trim().toLowerCase();
  const env = parsePublicEnv(envText);
  const base = {
    platform: normalizedPlatform,
    presentPublicKeys: Object.keys(env).sort(),
    nativePackageMatched: false,
    nativeProjectMatched: false,
    iosBundleMatched: false,
    iosProjectMatched: false,
  };

  if (!PLATFORMS.includes(normalizedPlatform)) {
    return {
      ...base,
      ok: false,
      errors: [`unsupported platform: ${normalizedPlatform || '(empty)'}`],
    };
  }

  const errors = [];
  const missingKeys = REQUIRED_PUBLIC_FIREBASE_KEYS.filter(
    (key) => !env[key] || !String(env[key]).trim(),
  );
  if (missingKeys.length > 0) {
    errors.push(`missing required public env keys: ${missingKeys.join(', ')}`);
  }

  // Shared builds only need the public web config: a plain web bundle has no
  // native registration to check.
  if (normalizedPlatform === 'shared') {
    return {
      ...base,
      ok: errors.length === 0,
      errors,
    };
  }

  // iOS: the registered Apple plist is what FirebaseApp.configure reads, so its
  // bundle id and project must match this app and the web config. Returning
  // early here (the old behaviour) let a staging or foreign-bundle plist pass.
  if (normalizedPlatform === 'ios') {
    if (!iosPlistText) {
      errors.push(`iOS native config missing: ${DEFAULT_IOS_PLIST_PATH}`);
      return { ...base, ok: false, errors };
    }
    let ios = { bundleId: '', projectId: '' };
    if (!/<plist[\s>]/.test(String(iosPlistText))) {
      errors.push('iOS native config is not a plist');
    } else {
      ios = parseGoogleServiceInfoPlist(iosPlistText);
      if (!ios.bundleId) {
        errors.push('iOS native config has no BUNDLE_ID');
      } else if (ios.bundleId !== expectedPackage) {
        errors.push(`iOS native config does not register bundle ${expectedPackage}`);
      }
      if (!ios.projectId) {
        errors.push('iOS native config has no PROJECT_ID');
      } else if (
        env.VITE_FIREBASE_PROJECT_ID &&
        ios.projectId !== env.VITE_FIREBASE_PROJECT_ID
      ) {
        errors.push('iOS native project does not match VITE_FIREBASE_PROJECT_ID');
      }
    }
    return {
      ...base,
      ok: errors.length === 0,
      errors,
      iosBundleMatched: ios.bundleId === expectedPackage,
      iosProjectMatched:
        Boolean(ios.projectId) && ios.projectId === env.VITE_FIREBASE_PROJECT_ID,
    };
  }

  let native = { projectId: '', packages: [] };
  if (!nativeText) {
    errors.push('native config missing: android/app/google-services.json');
  } else {
    try {
      native = parseNativeConfig(nativeText);
    } catch {
      errors.push('native config is not valid JSON');
    }
  }

  if (nativeText) {
    if (!native.packages.includes(expectedPackage)) {
      errors.push(`native config does not register package ${expectedPackage}`);
    }
    if (!native.projectId) {
      errors.push('native config has no project_info.project_id');
    } else if (
      env.VITE_FIREBASE_PROJECT_ID &&
      native.projectId !== env.VITE_FIREBASE_PROJECT_ID
    ) {
      errors.push('native project does not match VITE_FIREBASE_PROJECT_ID');
    }
  }

  if (!gradleText) {
    errors.push('android/app/build.gradle missing');
  } else {
    const hasPlugin =
      /apply\s+plugin:\s*['"]com\.google\.gms\.google-services['"]/.test(gradleText) ||
      /id\s*\(?\s*['"]com\.google\.gms\.google-services['"]\s*\)?/.test(gradleText);
    if (!hasPlugin) {
      errors.push('Google Services Gradle plugin is not applied in android/app/build.gradle');
    }
    if (
      !new RegExp(
        `applicationId\\s+['"]${expectedPackage.replace(/\./g, '\\.')}['"]`,
      ).test(gradleText)
    ) {
      errors.push('android applicationId does not match the native package');
    }
  }

  return {
    ...base,
    ok: errors.length === 0,
    errors,
    nativePackageMatched: native.packages.includes(expectedPackage),
    nativeProjectMatched:
      Boolean(native.projectId) &&
      native.projectId === env.VITE_FIREBASE_PROJECT_ID,
  };
}

export function readPreflightInputs({
  root = process.cwd(),
  envPath,
  envPaths,
  mode = DEFAULT_ENV_MODE,
  nativePath = DEFAULT_NATIVE_PATH,
  gradlePath = DEFAULT_GRADLE_PATH,
  iosPlistPath = DEFAULT_IOS_PLIST_PATH,
} = {}) {
  // Vite merges env files with the last value winning per key, so the preflight
  // must compare the same merged text. A caller that passes an explicit
  // `envPath`/`envPaths` gets exactly those files.
  const envFiles = (envPath ? [envPath] : (envPaths ?? envFilesForMode(mode))).map((rel) =>
    resolve(root, rel),
  );
  const nativeFile = resolve(root, nativePath);
  const gradleFile = resolve(root, gradlePath);
  const iosPlistFile = resolve(root, iosPlistPath);
  return {
    envText: envFiles
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n'),
    nativeText: existsSync(nativeFile) ? readFileSync(nativeFile, 'utf8') : '',
    gradleText: existsSync(gradleFile) ? readFileSync(gradleFile, 'utf8') : '',
    iosPlistText: existsSync(iosPlistFile) ? readFileSync(iosPlistFile, 'utf8') : '',
  };
}

export function formatPreflightReport(result) {
  const platform = result.platform || DEFAULT_PLATFORM;
  if (result.ok) {
    if (platform === 'android') {
      return '[mobile-preflight] ok (android): public Firebase keys present; native package/project match; Google Services plugin applied.';
    }
    if (platform === 'ios') {
      return '[mobile-preflight] ok (ios): public Firebase keys present; Apple plist bundle/project match.';
    }
    return `[mobile-preflight] ok (${platform}): required public Firebase keys present.`;
  }
  return [
    `[mobile-preflight] FAILED (${platform}) — refusing to build a mobile bundle with incomplete config.`,
    ...result.errors.map((error) => `[mobile-preflight] ${error}`),
    '[mobile-preflight] No values were printed. Fill the named keys from the public Firebase app config.',
  ].join('\n');
}

export function runPreflight(options = {}) {
  const platform = options.platform ?? DEFAULT_PLATFORM;
  const result = validateMobileConfig({
    ...readPreflightInputs(options),
    platform,
    expectedPackage: options.expectedPackage,
  });
  return { result, report: formatPreflightReport(result) };
}

const isEntrypoint = (() => {
  try {
    return Boolean(process.argv[1]) &&
      resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isEntrypoint) {
  const parsed = parsePlatformArgs(process.argv.slice(2));
  if (parsed.errors.length > 0) {
    process.stderr.write(
      [
        '[mobile-preflight] FAILED — invalid arguments.',
        ...parsed.errors.map((error) => `[mobile-preflight] ${error}`),
        '[mobile-preflight] Use --platform=shared, --platform=ios, or --platform=android.',
      ].join('\n') + '\n',
    );
    process.exit(1);
  }
  const { result, report } = runPreflight({ platform: parsed.platform, mode: parsed.mode });
  const stream = result.ok ? process.stdout : process.stderr;
  stream.write(`${report}\n`);
  process.exit(result.ok ? 0 : 1);
}
