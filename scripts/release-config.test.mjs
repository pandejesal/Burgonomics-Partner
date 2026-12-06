/**
 * Partner production release-config guard (review finding 12).
 *
 * Plain `node:test` so it runs with no install and no framework config:
 *
 *   node --test scripts/release-config.test.mjs
 *
 * A production-mode build must fail when the backend it would call is missing
 * or still a placeholder. Staging builds and CI builds stay unaffected.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertReleaseConfig } from './release-config.ts';

const REAL = {
  VITE_FUNCTIONS_API_URL: 'https://asia-south1-burgonomics-7faa8.cloudfunctions.net/api',
  VITE_FIREBASE_PROJECT_ID: 'burgonomics-7faa8',
  VITE_API_BASE: 'https://burgonomics.netlify.app',
};

test('development and staging never throw, even with nothing configured', () => {
  assert.doesNotThrow(() => assertReleaseConfig('development', {}));
  assert.doesNotThrow(() => assertReleaseConfig('staging', {}));
  assert.doesNotThrow(() =>
    assertReleaseConfig('staging', { VITE_FUNCTIONS_API_URL: 'http://localhost:5001/x' }),
  );
});

test('non-production modes stay green without credentials', () => {
  assert.doesNotThrow(() => assertReleaseConfig('test', {}));
});

test('production accepts a real functions override or a real project id', () => {
  assert.doesNotThrow(() => assertReleaseConfig('production', REAL));
  assert.doesNotThrow(() =>
    assertReleaseConfig('production', {
      VITE_FIREBASE_PROJECT_ID: 'burgonomics-7faa8',
    }),
  );
});

test('production rejects a missing backend', () => {
  assert.throws(() => assertReleaseConfig('production', {}), /VITE_FIREBASE_PROJECT_ID/);
  assert.throws(
    () => assertReleaseConfig('production', { VITE_API_BASE: 'https://real.example.net' }),
    /VITE_FIREBASE_PROJECT_ID/,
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
          VITE_API_BASE: 'https://burgh.example.net',
        }),
      /VITE_FIREBASE_PROJECT_ID/,
      bad,
    );
  }
});
