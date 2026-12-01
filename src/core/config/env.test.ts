import { describe, expect, it } from 'vitest';
import { appConfig, requireConfiguredEnv } from './env';

/**
 * Production builds must not guess a backend.
 *
 * Defect: `appConfig.api.baseUrl` / `integrations.paymentsApiBaseUrl` read
 * `VITE_API_BASE` with a hardcoded `https://burgonomics.netlify.app` fallback,
 * so a production bundle built without the variable silently targeted a host
 * nobody configured. The DEV fallback stays (local dev needs no `.env`), but a
 * missing variable in a production build now throws and names itself.
 *
 * The production flag is passed explicitly here: this lane runs in DEV, and
 * Vite statically inlines `import.meta.env.PROD` in a real production build.
 */

const ENV_KEY = 'VITE_API_BASE';
const DEV_FALLBACK = 'https://burgonomics.netlify.app';

const captureThrow = (run: () => string): Error | string => {
  try {
    return run();
  } catch (error) {
    return error as Error;
  }
};

describe('requireConfiguredEnv', () => {
  it('returns the configured value in both build modes', () => {
    expect(requireConfiguredEnv(ENV_KEY, 'https://api.burgonomics.test', DEV_FALLBACK, false)).toBe(
      'https://api.burgonomics.test',
    );
    expect(requireConfiguredEnv(ENV_KEY, 'https://api.burgonomics.test', DEV_FALLBACK, true)).toBe(
      'https://api.burgonomics.test',
    );
  });

  it('trims the configured value', () => {
    expect(requireConfiguredEnv(ENV_KEY, '  https://api.burgonomics.test  ', DEV_FALLBACK, true)).toBe(
      'https://api.burgonomics.test',
    );
  });

  it('keeps the dev fallback when unset outside a production build', () => {
    expect(requireConfiguredEnv(ENV_KEY, undefined, DEV_FALLBACK, false)).toBe(DEV_FALLBACK);
    expect(requireConfiguredEnv(ENV_KEY, '', DEV_FALLBACK, false)).toBe(DEV_FALLBACK);
    // A whitespace-only value is unset everywhere.
    expect(requireConfiguredEnv(ENV_KEY, '   ', DEV_FALLBACK, false)).toBe(DEV_FALLBACK);
  });

  it('throws an error naming the variable in a production build', () => {
    for (const unset of [undefined, '', '   ']) {
      const caught = captureThrow(() =>
        requireConfiguredEnv(ENV_KEY, unset, DEV_FALLBACK, true),
      );

      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toContain(ENV_KEY);
      expect(message).toContain('Production builds');
      // The guessed host must never leak out of the production branch.
      expect(message).not.toContain('netlify');
    }
  });
});

describe('appConfig wiring', () => {
  it('routes both API base fields through the guarded reader', () => {
    // The unit lane runs DEV with VITE_API_BASE unset, so the dev fallback is
    // the only acceptable value for both fields — and they must agree.
    expect(appConfig.api.baseUrl).toBe(DEV_FALLBACK);
    expect(appConfig.integrations.paymentsApiBaseUrl).toBe(appConfig.api.baseUrl);
  });
});
