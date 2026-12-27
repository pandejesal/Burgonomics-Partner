import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  initializeAppCheck: vi.fn(),
  getToken: vi.fn(),
}));

vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' })),
}));

vi.mock('firebase/auth', () => ({
  browserLocalPersistence: {},
  browserSessionPersistence: {},
  getAuth: vi.fn(() => ({})),
  indexedDBLocalPersistence: {},
  initializeAuth: vi.fn(() => ({})),
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
}));

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: mocks.initializeAppCheck,
  ReCaptchaV3Provider: class {
    constructor(readonly siteKey: string) {}
  },
  getToken: mocks.getToken,
}));

const fakeAppCheckInstance = { name: 'mock-app-check' };
const envRecord = import.meta.env as Record<string, string | undefined>;

async function loadModule() {
  vi.resetModules();
  for (const key of [
    'VITE_FIREBASE_API_KEY',
    'VITE_FIREBASE_AUTH_DOMAIN',
    'VITE_FIREBASE_PROJECT_ID',
    'VITE_FIREBASE_STORAGE_BUCKET',
    'VITE_FIREBASE_MESSAGING_SENDER_ID',
    'VITE_FIREBASE_APP_ID',
  ]) {
    envRecord[key] = 'test-value';
  }
  envRecord.VITE_RECAPTCHA_SITE_KEY = 'test-site-key';
  return import('./firebase');
}

beforeEach(() => {
  mocks.initializeAppCheck.mockReset();
  mocks.getToken.mockReset();
  mocks.initializeAppCheck.mockReturnValue(fakeAppCheckInstance);
  mocks.getToken.mockResolvedValue({ token: 'app-check-token' });
  (globalThis as Record<string, unknown>).window = {
    location: { hostname: 'partner.example.test' },
  };
  (globalThis as Record<string, unknown>).self = globalThis;
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
  delete (globalThis as Record<string, unknown>).self;
});

describe('partner firebase App Check init/token', () => {
  it('memoizes init across concurrent and repeat calls', async () => {
    const { initAppCheck } = await loadModule();

    await Promise.all([initAppCheck(), initAppCheck(), initAppCheck()]);
    await initAppCheck();

    expect(mocks.initializeAppCheck).toHaveBeenCalledTimes(1);
  });

  it('getAppCheckToken awaits an in-flight boot init instead of returning null', async () => {
    const { initAppCheck, getAppCheckToken } = await loadModule();

    const initPromise = initAppCheck();
    const tokenPromise = getAppCheckToken();

    await initPromise;
    await expect(tokenPromise).resolves.toBe('app-check-token');
    expect(mocks.initializeAppCheck).toHaveBeenCalledTimes(1);
    expect(mocks.getToken).toHaveBeenCalledWith(fakeAppCheckInstance, false);
  });

  it('retries init once after a failed first attempt', async () => {
    mocks.initializeAppCheck
      .mockImplementationOnce(() => {
        throw new Error('transient init failure');
      })
      .mockReturnValue(fakeAppCheckInstance);
    const { initAppCheck, getAppCheckToken } = await loadModule();

    await initAppCheck();
    await expect(getAppCheckToken()).resolves.toBe('app-check-token');
    expect(mocks.initializeAppCheck).toHaveBeenCalledTimes(2);
  });

  it('returns null after the retry also fails, without a third attempt', async () => {
    mocks.initializeAppCheck.mockImplementation(() => {
      throw new Error('still failing');
    });
    const { getAppCheckToken } = await loadModule();

    await expect(getAppCheckToken()).resolves.toBeNull();
    expect(mocks.initializeAppCheck).toHaveBeenCalledTimes(2);
    expect(mocks.getToken).not.toHaveBeenCalled();
  });
});
