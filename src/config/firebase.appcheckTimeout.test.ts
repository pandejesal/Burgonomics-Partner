import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn(),
  initializeAppCheck: vi.fn(),
  getToken: vi.fn(),
  nativeInitialize: vi.fn(),
  nativeGetToken: vi.fn(),
  nativeSetTokenAutoRefreshEnabled: vi.fn(),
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
  Capacitor: { isNativePlatform: mocks.isNativePlatform },
}));

vi.mock('@capacitor-firebase/app-check', () => ({
  FirebaseAppCheck: {
    initialize: mocks.nativeInitialize,
    getToken: mocks.nativeGetToken,
    setTokenAutoRefreshEnabled: mocks.nativeSetTokenAutoRefreshEnabled,
  },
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

async function flushAsyncWork(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.isNativePlatform.mockReset().mockReturnValue(false);
  mocks.initializeAppCheck.mockReset().mockReturnValue(fakeAppCheckInstance);
  mocks.getToken.mockReset().mockResolvedValue({ token: 'fast-app-check-token' });
  mocks.nativeInitialize.mockReset().mockResolvedValue(undefined);
  mocks.nativeGetToken.mockReset().mockResolvedValue({ token: 'native-token' });
  mocks.nativeSetTokenAutoRefreshEnabled.mockReset().mockResolvedValue(undefined);
  (globalThis as Record<string, unknown>).window = {
    location: { hostname: 'partner.example.test' },
  };
  (globalThis as Record<string, unknown>).self = globalThis;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as Record<string, unknown>).window;
  delete (globalThis as Record<string, unknown>).self;
});

describe('getAppCheckToken timeout guard', () => {
  it('exports a 4000ms timeout budget', async () => {
    const { APP_CHECK_TOKEN_TIMEOUT_MS } = await loadModule();
    expect(APP_CHECK_TOKEN_TIMEOUT_MS).toBe(4000);
  });

  it('returns a fast token and clears the race timer (no leaked timer handle)', async () => {
    const { getAppCheckToken } = await loadModule();

    await expect(getAppCheckToken()).resolves.toBe('fast-app-check-token');

    expect(mocks.getToken).toHaveBeenCalledWith(fakeAppCheckInstance, false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves null when getToken hangs forever after App Check init succeeds, and clears its timer', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.getToken.mockReturnValue(new Promise(() => {}));
    const { APP_CHECK_TOKEN_TIMEOUT_MS, getAppCheckToken } = await loadModule();

    const tokenPromise = getAppCheckToken();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getToken).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(APP_CHECK_TOKEN_TIMEOUT_MS - 1);
    const raced = tokenPromise.then((value) => ({ settled: true as const, value }));
    await vi.advanceTimersByTimeAsync(1);

    await expect(raced).resolves.toEqual({ settled: true, value: null });
    expect(vi.getTimerCount()).toBe(0);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('fast-app-check-token');
  });

  it('resolves null when App Check init (ensureAppCheckReady) itself hangs forever', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.nativeInitialize.mockReturnValue(new Promise(() => {}));
    const { APP_CHECK_TOKEN_TIMEOUT_MS, getAppCheckToken } = await loadModule();

    const first = getAppCheckToken();
    const second = getAppCheckToken();
    await vi.advanceTimersByTimeAsync(APP_CHECK_TOKEN_TIMEOUT_MS);

    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toBeNull();
    expect(mocks.nativeInitialize).toHaveBeenCalledTimes(1);
    expect(mocks.nativeGetToken).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('swallows a late rejection arriving after the timeout already resolved null', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let rejectLate!: (reason: Error) => void;
    const lateToken = new Promise<{ token: string }>((_resolve, reject) => {
      rejectLate = reject;
    });
    mocks.getToken.mockReturnValue(lateToken);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const { APP_CHECK_TOKEN_TIMEOUT_MS, getAppCheckToken } = await loadModule();
      const tokenPromise = getAppCheckToken();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.getToken).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(APP_CHECK_TOKEN_TIMEOUT_MS);
      await expect(tokenPromise).resolves.toBeNull();
      expect(vi.getTimerCount()).toBe(0);

      rejectLate(new Error('late Play Integrity / reCAPTCHA bridge failure'));
      await flushAsyncWork();
      await vi.advanceTimersByTimeAsync(120_000);
      await flushAsyncWork();

      expect(unhandled).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
