import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Fix 2 — the Cloud Functions base URL must not fall back to a guessed project
 * in a production build.
 *
 * Defect: `getFunctionsBaseUrl()` read
 * `import.meta.env.VITE_FIREBASE_PROJECT_ID || 'burgonomics-7faa8'`, so a
 * production bundle built without the variable talked to an unrelated
 * Cloud Functions project instead of failing. DEV keeps the fallback.
 */

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

import { getFunctionsBaseUrl } from '@/services/partnerFunctionsApi';

describe('getFunctionsBaseUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('prefers an explicitly configured functions URL and trims its trailing slash', () => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://functions.example.test/api/');
    expect(getFunctionsBaseUrl()).toBe('https://functions.example.test/api');
  });

  it('derives the URL from the project id when no functions URL is set', () => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', '');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'partner-prod-project');
    expect(getFunctionsBaseUrl()).toBe(
      'https://asia-south1-partner-prod-project.cloudfunctions.net/api',
    );
  });

  it('keeps the historical project fallback in a DEV build', () => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', '');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', '');

    expect(getFunctionsBaseUrl()).toBe(
      'https://asia-south1-burgonomics-7faa8.cloudfunctions.net/api',
    );
  });

  it('throws in a production build instead of calling the guessed project', () => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', '');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', '');
    vi.stubEnv('PROD', 'true');

    let caught: Error | undefined;
    try {
      getFunctionsBaseUrl();
    } catch (error) {
      caught = error as Error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toContain('VITE_FIREBASE_PROJECT_ID');
    expect(caught?.message).toContain('Production builds');
    expect(caught?.message).not.toContain('burgonomics-7faa8');
  });

  it('still resolves in production when a project id is configured', () => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', '');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'partner-prod-project');
    vi.stubEnv('PROD', 'true');

    expect(getFunctionsBaseUrl()).toBe(
      'https://asia-south1-partner-prod-project.cloudfunctions.net/api',
    );
  });
});

describe('API reference copy — no hardcoded staging host, no stranded JSDoc (W1-R3-F9)', () => {
  const apiSource = readFileSync(
    resolve(process.cwd(), 'src/services/partnerFunctionsApi.ts'),
    'utf8',
  );

  it('the /health liveness note documents checkApiHealth, not listCaptureIssues', () => {
    const healthDoc = apiSource.indexOf('Liveness probe for the Cloud Functions API');
    const checkFn = apiSource.indexOf('async checkApiHealth(');
    const captureFn = apiSource.indexOf('async listCaptureIssues(');
    expect(healthDoc).toBeGreaterThan(-1);
    expect(checkFn).toBeGreaterThan(-1);
    // Immediately above the function it documents, and above listCaptureIssues.
    expect(checkFn - healthDoc).toBeLessThan(400);
    expect(healthDoc).toBeGreaterThan(captureFn);
    const between = apiSource.slice(healthDoc, checkFn);
    expect(between).not.toContain('async ');
  });

  it('the API tab states a runtime-resolved base instead of a pinned host', () => {
    const tabSource = readFileSync(
      resolve(process.cwd(), 'src/admin/pages/system/SystemApiTab.tsx'),
      'utf8',
    );
    expect(tabSource).not.toContain('asia-south1-burgonomics-7faa8');
    expect(tabSource).toContain('VITE_FUNCTIONS_API_URL');
    expect(tabSource).toContain('VITE_FIREBASE_PROJECT_ID');
    expect(tabSource).toContain('resolved at runtime');
  });
});
