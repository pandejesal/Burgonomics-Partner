import { afterEach, describe, expect, it, vi } from 'vitest';
import { appConfig, DEV_API_BASE_FALLBACK, parseEnabledFlag, requireConfiguredEnv } from './env';

/**
 * Production builds must not guess a backend.
 *
 * `appConfig.api.baseUrl` / `integrations.paymentsApiBaseUrl` route through
 * `requireConfiguredEnv`: a production build without `VITE_API_BASE` throws and
 * names itself, while non-prod dev falls back to the real staging Cloud
 * Functions API (`https://asia-south1-burgonomics-7faa8.cloudfunctions.net/api`,
 * pinned by `.env.staging` and deploy-staging.yml).
 *
 * Netlify is retired (ledger P-85). The previous hardcoded
 * `https://burgonomics.netlify.app` dev fallback was removed; these tests pin
 * the staging fallback and assert Netlify never reappears as a fallback host.
 *
 * The production flag is passed explicitly here: this lane runs in DEV, and
 * Vite statically inlines `import.meta.env.PROD` in a real production build.
 */

const ENV_KEY = 'VITE_API_BASE';
const STAGING_FALLBACK = 'https://asia-south1-burgonomics-7faa8.cloudfunctions.net/api';

const captureThrow = (run: () => string): Error | string => {
  try {
    return run();
  } catch (error) {
    return error as Error;
  }
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('requireConfiguredEnv', () => {
  it('returns the configured value in both build modes', () => {
    expect(requireConfiguredEnv(ENV_KEY, 'https://api.burgonomics.test', STAGING_FALLBACK, false)).toBe(
      'https://api.burgonomics.test',
    );
    expect(requireConfiguredEnv(ENV_KEY, 'https://api.burgonomics.test', STAGING_FALLBACK, true)).toBe(
      'https://api.burgonomics.test',
    );
  });

  it('trims the configured value', () => {
    expect(requireConfiguredEnv(ENV_KEY, '  https://api.burgonomics.test  ', STAGING_FALLBACK, true)).toBe(
      'https://api.burgonomics.test',
    );
  });

  it('keeps the staging dev fallback when unset outside a production build', () => {
    expect(DEV_API_BASE_FALLBACK).toBe(STAGING_FALLBACK);
    expect(requireConfiguredEnv(ENV_KEY, undefined, DEV_API_BASE_FALLBACK, false)).toBe(STAGING_FALLBACK);
    expect(requireConfiguredEnv(ENV_KEY, '', DEV_API_BASE_FALLBACK, false)).toBe(STAGING_FALLBACK);
    // A whitespace-only value is unset everywhere.
    expect(requireConfiguredEnv(ENV_KEY, '   ', DEV_API_BASE_FALLBACK, false)).toBe(STAGING_FALLBACK);
  });

  it('throws an error naming the variable in a production build', () => {
    for (const unset of [undefined, '', '   ']) {
      const caught = captureThrow(() =>
        requireConfiguredEnv(ENV_KEY, unset, DEV_API_BASE_FALLBACK, true),
      );

      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toContain(ENV_KEY);
      expect(message).toContain('Production builds');
      // No guessed host may leak out of the production branch.
      expect(message).not.toContain('netlify');
    }
  });
});

describe('appConfig wiring', () => {
  it('falls back to the staging Firebase API (never Netlify) when VITE_API_BASE is unset', async () => {
    vi.stubEnv('VITE_API_BASE', '');
    vi.resetModules();
    const mod = await import('./env');

    expect(mod.appConfig.api.baseUrl).toBe(STAGING_FALLBACK);
    expect(mod.appConfig.integrations.paymentsApiBaseUrl).toBe(`${STAGING_FALLBACK}/payments`);
    expect(mod.appConfig.api.baseUrl).not.toContain('netlify.app');
    expect(mod.appConfig.integrations.paymentsApiBaseUrl).not.toContain('netlify.app');
  });

  it('keeps configured bases out of Netlify and scopes the payments base under /payments', async () => {
    vi.stubEnv('VITE_API_BASE', `${STAGING_FALLBACK}/`);
    vi.resetModules();
    const mod = await import('./env');

    expect(mod.appConfig.api.baseUrl).toBe(`${STAGING_FALLBACK}/`);
    expect(mod.appConfig.integrations.paymentsApiBaseUrl).toBe(`${STAGING_FALLBACK}/payments`);
    // Module-level singleton was evaluated with a non-Netlify value in the test lane.
    expect(appConfig.api.baseUrl).not.toContain('netlify.app');
  });
});

describe('parseEnabledFlag (opt-in feature flags)', () => {
  it('is off when unset or empty', () => {
    expect(parseEnabledFlag(undefined)).toBe(false);
    expect(parseEnabledFlag(null)).toBe(false);
    expect(parseEnabledFlag('')).toBe(false);
    expect(parseEnabledFlag('   ')).toBe(false);
  });

  it('is off for anything that is not exactly "true"', () => {
    for (const value of ['false', '1', '0', 'yes', 'on', 'TRUE', 'True', 'truthy']) {
      expect(parseEnabledFlag(value), `"${value}" must not enable a flag`).toBe(false);
    }
  });

  it('is on only for "true" (surrounding whitespace tolerated)', () => {
    expect(parseEnabledFlag('true')).toBe(true);
    expect(parseEnabledFlag(' true ')).toBe(true);
  });

  it('keeps the in-house rider UI off by default in the unit lane', () => {
    // VITE_INHOUSE_RIDERS_ENABLED is absent from the synthetic test env, so
    // this pins the default: enabling in-house riders is configuration, and
    // the unconfigured state must stay off.
    expect(appConfig.featureFlags.inHouseRidersEnabled).toBe(false);
  });
});
