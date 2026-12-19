/**
 * Partner production release-config guard (review finding 12, extended by R4-F2).
 *
 * Plain `node:test` so it runs with no install and no framework config:
 *
 *   node --test scripts/release-config.test.mjs
 *
 * A production-mode build must fail when the backend it would call is missing,
 * still a placeholder, or a KNOWN NON-PRODUCTION project. Staging builds and CI
 * builds stay unaffected.
 *
 * R4-F2: the old fixture called the staging project `burgonomics-7faa8` a "real
 * project id", so a production bundle could pass the guard while pointed at
 * staging. Production must now name the allowlisted `burgonomics-prod` project.
 * An explicit Cloud Functions URL is an ADDITIONAL destination check, never a
 * substitute for the project id (W11-F2: the project id is always required and
 * the bundle cannot boot without it).
 *
 * W10-R4-F8: the production functions host accepted any region. It is now
 * pinned to asia-south1 (India-only) and every other region fails closed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertReleaseConfig, PRODUCTION_FUNCTIONS_REGION, PRODUCTION_PROJECT_ID } from './release-config.ts';

const PRODUCTION_HOST = 'https://asia-south1-burgonomics-prod.cloudfunctions.net';
const REAL = {
  VITE_FUNCTIONS_API_URL: `${PRODUCTION_HOST}/api`,
  VITE_FIREBASE_PROJECT_ID: 'burgonomics-prod',
  // W11-F1/F2: VITE_API_BASE is a destination too, and the app cannot boot
  // without it. The old fixture used the Netlify site origin, which is not a
  // backend host the production guard can vouch for.
  VITE_API_BASE: `${PRODUCTION_HOST}/api`,
};

const STAGING_PROJECT = 'burgonomics-7faa8';
const STAGING_FUNCTIONS = 'https://asia-south1-burgonomics-7faa8.cloudfunctions.net/api';

test('development and staging never throw, even with nothing configured', () => {
  assert.doesNotThrow(() => assertReleaseConfig('development', {}));
  assert.doesNotThrow(() => assertReleaseConfig('staging', {}));
  assert.doesNotThrow(() =>
    assertReleaseConfig('staging', { VITE_FUNCTIONS_API_URL: 'http://localhost:5001/x' }),
  );
  // A staging-mode build on the staging project is the whole point of staging.
  assert.doesNotThrow(() =>
    assertReleaseConfig('staging', {
      VITE_FIREBASE_PROJECT_ID: STAGING_PROJECT,
      VITE_FUNCTIONS_API_URL: STAGING_FUNCTIONS,
    }),
  );
});

test('non-production modes stay green without credentials', () => {
  assert.doesNotThrow(() => assertReleaseConfig('test', {}));
});

test('production accepts only the fully configured production backend', () => {
  assert.doesNotThrow(() => assertReleaseConfig('production', REAL));
  // The functions override is optional (the project id derives the host), but
  // VITE_API_BASE is required either way (W11-F2).
  assert.doesNotThrow(() =>
    assertReleaseConfig('production', {
      VITE_FIREBASE_PROJECT_ID: PRODUCTION_PROJECT_ID,
      VITE_API_BASE: REAL.VITE_API_BASE,
    }),
  );
  // W11-F2: a functions override no longer substitutes for the project id.
  assert.throws(
    () => assertReleaseConfig('production', { VITE_FUNCTIONS_API_URL: REAL.VITE_FUNCTIONS_API_URL }),
    /VITE_FIREBASE_PROJECT_ID/,
  );
});

test('production rejects the known staging project id', () => {
  // Bare project id, and with the staging functions URL alongside it.
  for (const env of [
    { VITE_FIREBASE_PROJECT_ID: STAGING_PROJECT },
    { VITE_FIREBASE_PROJECT_ID: STAGING_PROJECT, VITE_FUNCTIONS_API_URL: STAGING_FUNCTIONS },
    { ...REAL, VITE_FIREBASE_PROJECT_ID: STAGING_PROJECT },
  ]) {
    assert.throws(
      () => assertReleaseConfig('production', env),
      /VITE_FIREBASE_PROJECT_ID/,
      JSON.stringify(env),
    );
  }
});

test('production rejects a validly-shaped but non-allowlisted project id', () => {
  for (const wrong of ['burgonomics-dev', 'burgonomics-staging', 'another-company-prod']) {
    assert.throws(
      () => assertReleaseConfig('production', { VITE_FIREBASE_PROJECT_ID: wrong }),
      /allowlisted production project id/,
      wrong,
    );
  }
});

test('R4-F2: a functions override does not waive the project-id allowlist', () => {
  // The override used to skip the project-id branch entirely, so these all
  // passed while bundling a non-production Firebase web SDK config.
  for (const wrong of ['burgonomics-dev', 'another-company-prod', 'example-project']) {
    assert.throws(
      () =>
        assertReleaseConfig('production', {
          VITE_FUNCTIONS_API_URL: REAL.VITE_FUNCTIONS_API_URL,
          VITE_FIREBASE_PROJECT_ID: wrong,
          VITE_API_BASE: REAL.VITE_API_BASE,
        }),
      /allowlisted production project id/,
      wrong,
    );
  }
  // W11-F2: an override WITHOUT a project id is no longer "valid, nothing to
  // contradict" — the bundle cannot boot without the project id.
  assert.throws(
    () => assertReleaseConfig('production', { VITE_FUNCTIONS_API_URL: REAL.VITE_FUNCTIONS_API_URL }),
    /VITE_FIREBASE_PROJECT_ID/,
  );
  // The override still cannot rescue a known non-production project.
  assert.throws(
    () =>
      assertReleaseConfig('production', {
        VITE_FUNCTIONS_API_URL: REAL.VITE_FUNCTIONS_API_URL,
        VITE_FIREBASE_PROJECT_ID: STAGING_PROJECT,
      }),
    /VITE_FIREBASE_PROJECT_ID/,
  );
  // Allowlisted id + valid override remains the intended shape.
  assert.doesNotThrow(() => assertReleaseConfig('production', REAL));
});

test('production rejects the staging functions host', () => {
  assert.throws(
    () => assertReleaseConfig('production', { ...REAL, VITE_FUNCTIONS_API_URL: STAGING_FUNCTIONS }),
    /VITE_FUNCTIONS_API_URL/,
  );
  // A look-alike host that merely contains the production name is not enough.
  for (const bad of [
    'https://asia-south1-burgonomics-prod.cloudfunctions.net.evil.example/api',
    'https://asia-south1-burgonomics-prod.example.net/api',
    'https://asia-south1-notburgonomics-prod.cloudfunctions.net/api',
  ]) {
    assert.throws(
      () => assertReleaseConfig('production', { ...REAL, VITE_FUNCTIONS_API_URL: bad }),
      /VITE_FUNCTIONS_API_URL/,
      bad,
    );
  }
});

test('production pins the functions region to asia-south1 (India-only)', () => {
  // W10-R4-F8: the host pattern used to accept ANY region prefix, so a
  // validly-shaped `us-central1-…` or `asia-south2-…` deployment passed a
  // production build. Region is part of the production identity: tsc and CI
  // must fail closed on anything but asia-south1.
  assert.equal(PRODUCTION_FUNCTIONS_REGION, 'asia-south1');
  for (const bad of [
    'https://us-central1-burgonomics-prod.cloudfunctions.net/api',
    'https://europe-west1-burgonomics-prod.cloudfunctions.net/api',
    'https://asia-east1-burgonomics-prod.cloudfunctions.net/api',
    'https://asia-south2-burgonomics-prod.cloudfunctions.net/api',
    'https://asia-south1-burgonomics-prod.cloudfunctions.net.evil.example/api',
  ]) {
    assert.throws(
      () => assertReleaseConfig('production', { ...REAL, VITE_FUNCTIONS_API_URL: bad }),
      /VITE_FUNCTIONS_API_URL/,
      bad,
    );
  }
  // The pinned region, and only it, is accepted on every destination.
  const pinned = `https://${PRODUCTION_FUNCTIONS_REGION}-${PRODUCTION_PROJECT_ID}.cloudfunctions.net/api`;
  assert.doesNotThrow(() => assertReleaseConfig('production', { ...REAL, VITE_FUNCTIONS_API_URL: pinned }));
  assert.doesNotThrow(() =>
    assertReleaseConfig('production', { VITE_FIREBASE_PROJECT_ID: PRODUCTION_PROJECT_ID, VITE_API_BASE: pinned }),
  );
  // Staging stays explicitly out of scope: staging-mode builds may target the
  // staging project (any region) and are not rewritten by the production pin.
  assert.doesNotThrow(() =>
    assertReleaseConfig('staging', {
      VITE_FIREBASE_PROJECT_ID: STAGING_PROJECT,
      VITE_FUNCTIONS_API_URL: 'https://us-central1-burgonomics-7faa8.cloudfunctions.net/api',
    }),
  );
});

test('production rejects a missing backend', () => {
  assert.throws(() => assertReleaseConfig('production', {}), /VITE_FIREBASE_PROJECT_ID/);
  assert.throws(
    () => assertReleaseConfig('production', { VITE_API_BASE: REAL.VITE_API_BASE }),
    /VITE_FIREBASE_PROJECT_ID/,
  );
  // W11-F2: the project id is not enough on its own either.
  assert.throws(
    () => assertReleaseConfig('production', { VITE_FIREBASE_PROJECT_ID: PRODUCTION_PROJECT_ID }),
    /VITE_API_BASE/,
  );
  assert.throws(
    () =>
      assertReleaseConfig('production', {
        VITE_FIREBASE_PROJECT_ID: PRODUCTION_PROJECT_ID,
        VITE_API_BASE: '   ',
      }),
    /VITE_API_BASE/,
  );
});

test('production rejects placeholder hosts', () => {
  for (const bad of [
    'https://api.dev.burgonomics.example/api',
    'http://localhost:5001/burgonomics-7faa8/asia-south1/api',
    'https://functions.invalid/api',
    'undefined',
  ]) {
    assert.throws(
      () => assertReleaseConfig('production', { ...REAL, VITE_FUNCTIONS_API_URL: bad }),
      /VITE_FUNCTIONS_API_URL/,
      bad,
    );
  }
});

test('production rejects placeholder project ids', () => {
  for (const bad of ['example-project', 'undefined', 'localhost', '']) {
    assert.throws(
      () =>
        assertReleaseConfig('production', {
          VITE_FIREBASE_PROJECT_ID: bad,
          VITE_API_BASE: REAL.VITE_API_BASE,
        }),
      /VITE_FIREBASE_PROJECT_ID/,
      bad,
    );
  }
});

test('W11-F1: VITE_API_BASE must be the production functions host', () => {
  for (const bad of [
    STAGING_FUNCTIONS,
    'https://us-central1-burgonomics-prod.cloudfunctions.net/api',
    'https://asia-south2-burgonomics-prod.cloudfunctions.net/api',
    'https://asia-south1-burgonomics-prod.cloudfunctions.net.evil.example/api',
    'https://asia-south1-notburgonomics-prod.cloudfunctions.net/api',
    'http://asia-south1-burgonomics-prod.cloudfunctions.net/api',
    'https://burgonomics.netlify.app',
    'https://api.burgonomics.com',
  ]) {
    assert.throws(
      () => assertReleaseConfig('production', { ...REAL, VITE_API_BASE: bad }),
      /VITE_API_BASE/,
      bad,
    );
  }
  // The exact production host, with any path, is accepted.
  assert.doesNotThrow(() =>
    assertReleaseConfig('production', { ...REAL, VITE_API_BASE: `${PRODUCTION_HOST}` }),
  );
  assert.doesNotThrow(() =>
    assertReleaseConfig('production', { ...REAL, VITE_API_BASE: `${PRODUCTION_HOST}/api/` }),
  );
});

test('W11-F1: VITE_PETPOOJA_PROXY_URL when set must be the production functions host', () => {
  // Unset is fine: the functions base is the default.
  assert.doesNotThrow(() => assertReleaseConfig('production', REAL));
  assert.doesNotThrow(() =>
    assertReleaseConfig('production', {
      ...REAL,
      VITE_PETPOOJA_PROXY_URL: `${PRODUCTION_HOST}/api`,
    }),
  );
  for (const bad of [
    STAGING_FUNCTIONS,
    'https://us-central1-burgonomics-prod.cloudfunctions.net/api',
    'https://asia-south1-burgonomics-prod.cloudfunctions.net.evil.example/api',
    'http://asia-south1-burgonomics-prod.cloudfunctions.net/api',
    'undefined',
  ]) {
    assert.throws(
      () => assertReleaseConfig('production', { ...REAL, VITE_PETPOOJA_PROXY_URL: bad }),
      /VITE_PETPOOJA_PROXY_URL/,
      bad,
    );
  }
});

test('W11-F1: only destination keys are pinned; Firebase SDK config is not inspected here', () => {
  // The guard owns the addresses the bundle calls. The Firebase web SDK config
  // identity is pinned by the project-id allowlist above, not by this check.
  assert.doesNotThrow(() =>
    assertReleaseConfig('production', {
      ...REAL,
      VITE_FIREBASE_AUTH_DOMAIN: 'burgonomics-7faa8.firebaseapp.com',
      VITE_FIREBASE_STORAGE_BUCKET: 'burgonomics-7faa8.firebasestorage.app',
    }),
  );
});
