/**
 * NOTIFICATION-RELIABILITY lane — regression tests for two audit findings.
 *
 * 1. A device token that arrives while logged out must be sent to the server
 *    on the next authenticated init/login (exactly one POST per token; a
 *    second login is a no-op).
 * 2. A failed foreground chime asset must log a warning and fall back to the
 *    asset-free KDS chime (+ vibration where available); success plays once.
 *
 * Hermetic: Capacitor, push plugin, API surface, secure storage, audio and
 * haptics are all faked in-module. No network, no live Firebase.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { User } from '@/types';
import type { Timestamp } from 'firebase/firestore';

const hoisted = vi.hoisted(() => ({
  listeners: new Map<string, Array<(arg: unknown) => unknown>>(),
  registerDeviceToken: vi.fn(
    async (_token: string, _platform?: string): Promise<{ success: boolean }> => ({ success: true }),
  ),
  subscribeToTopics: vi.fn(
    async (_token: string, topics: string[]): Promise<{ success: boolean; subscribed: string[] }> => ({
      success: true,
      subscribed: topics,
    }),
  ),
  unsubscribeFromTopics: vi.fn(
    async (
      _token: string,
      topics: string[],
    ): Promise<{ success: boolean; unsubscribed: string[] }> => ({
      success: true,
      unsubscribed: topics,
    }),
  ),
  playKDSChime: vi.fn((): void => {}),
  hapticsNotification: vi.fn(async (_opts: unknown): Promise<void> => {}),
  toast: vi.fn((_title: string, _opts?: unknown): string => 'toast-id'),
  store: new Map<string, string>(),
  mockUser: null as User | null,
  loggerWarn: vi.fn((_msg: string, _ctx?: unknown): void => {}),
  vibrate: vi.fn((): boolean => true),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: (): boolean => true,
    getPlatform: (): string => 'android',
  },
}));

vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    addListener: vi.fn((event: string, cb: (arg: unknown) => unknown) => {
      const list = hoisted.listeners.get(event) ?? [];
      list.push(cb);
      hoisted.listeners.set(event, list);
      return Promise.resolve({ remove: vi.fn() });
    }),
    createChannel: vi.fn(async (): Promise<void> => {}),
    checkPermissions: vi.fn(async (): Promise<{ receive: string }> => ({ receive: 'granted' })),
    requestPermissions: vi.fn(async (): Promise<{ receive: string }> => ({ receive: 'granted' })),
    register: vi.fn(async (): Promise<void> => {}),
  },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    registerDeviceToken: hoisted.registerDeviceToken,
    subscribeToTopics: hoisted.subscribeToTopics,
    unsubscribeFromTopics: hoisted.unsubscribeFromTopics,
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: {
    getState: (): { user: User | null } => ({ user: hoisted.mockUser }),
  },
}));

vi.mock('@/core/storage/secureStorage', () => ({
  SECURE_KEYS: { DEVICE_TOKEN: 'push.deviceToken' },
  secureStorage: {
    get: vi.fn(async (key: string): Promise<string | null> => {
      return hoisted.store.get(`burg.partner.secure.${key}`) ?? null;
    }),
    set: vi.fn(async (key: string, value: string): Promise<void> => {
      hoisted.store.set(`burg.partner.secure.${key}`, value);
    }),
    remove: vi.fn(async (key: string): Promise<void> => {
      hoisted.store.delete(`burg.partner.secure.${key}`);
    }),
  },
}));

vi.mock('@/utils/kdsAudio', () => ({
  playKDSChime: hoisted.playKDSChime,
}));

vi.mock('@capacitor/haptics', () => ({
  Haptics: { notification: hoisted.hapticsNotification },
  NotificationType: { Success: 'SUCCESS' },
}));

vi.mock('sonner', () => ({ toast: hoisted.toast }));

vi.mock('@/utils/urlSafety', () => ({
  isSafeDeepLink: (): boolean => false,
}));

vi.mock('@/shared/platform/deepLinkRouter', () => ({
  clampPushBranchSelection: (): null => null,
  navigateInApp: vi.fn(),
}));

vi.mock('@/core/logging/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: hoisted.loggerWarn,
    error: vi.fn(),
    critical: vi.fn(),
  },
}));

const TEST_USER = {
  id: 'staff-1',
  name: 'Test Staff',
  email: 'staff@example.com',
  role: 'branch_staff',
  branchIds: ['b1'],
  cityIds: ['c1'],
  phone: '+910000000000',
  createdAt: {} as unknown as Timestamp,
} satisfies User;

function installAudio(play: () => Promise<void>): void {
  vi.stubGlobal(
    'Audio',
    class {
      play = play;
    },
  );
}

async function freshPushModule(): Promise<typeof import('@/shared/platform/pushNotifications')> {
  // Fresh module graph per test: the once-guards (listenersAttached,
  // currentToken, lastRegisteredToken) start clean without depending on the
  // test-only reset, so these assertions also run against the pre-fix source.
  vi.resetModules();
  hoisted.listeners.clear();
  hoisted.store.clear();
  hoisted.mockUser = null;
  vi.clearAllMocks();
  return import('@/shared/platform/pushNotifications');
}

async function fireRegistration(token: string): Promise<void> {
  const handlers = hoisted.listeners.get('registration') ?? [];
  expect(handlers.length).toBeGreaterThan(0);
  for (const handler of handlers) {
    await handler({ value: token });
  }
}

function fireForeground(notification: unknown): void {
  const handlers = hoisted.listeners.get('pushNotificationReceived') ?? [];
  expect(handlers.length).toBeGreaterThan(0);
  for (const handler of handlers) {
    handler(notification);
  }
}

describe('pushNotifications — logged-out token is registered on next login', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { vibrate: hoisted.vibrate });
  });

  it('registers the cached token exactly once on login; a second login is a no-op', async () => {
    const push = await freshPushModule();

    // Fresh install: permission granted, token arrives while nobody is signed in.
    await push.initPushNotifications(null);
    await fireRegistration('cached-token-abc');

    // Cached locally, but never sent to the server while logged out.
    expect(await push.getCachedToken()).toBe('cached-token-abc');
    expect(hoisted.registerDeviceToken).not.toHaveBeenCalled();

    // Login reconciles the cached token server-side: exactly one POST.
    hoisted.mockUser = TEST_USER;
    await push.initPushNotifications(TEST_USER);
    expect(hoisted.registerDeviceToken).toHaveBeenCalledTimes(1);
    expect(hoisted.registerDeviceToken).toHaveBeenCalledWith('cached-token-abc', 'android');

    // A second login must not duplicate or error.
    await push.initPushNotifications(TEST_USER);
    expect(hoisted.registerDeviceToken).toHaveBeenCalledTimes(1);
  });

  it('still registers a token that arrives after login via the listener', async () => {
    const push = await freshPushModule();

    hoisted.mockUser = TEST_USER;
    await push.initPushNotifications(TEST_USER);
    await fireRegistration('live-token-xyz');

    expect(hoisted.registerDeviceToken).toHaveBeenCalledTimes(1);
    expect(hoisted.registerDeviceToken).toHaveBeenCalledWith('live-token-xyz', 'android');
  });
});

describe('pushNotifications — foreground chime failure falls back audibly', () => {
  it('aborted audio asset -> KDS fallback chime + vibration + warning logged', async () => {
    const push = await freshPushModule();
    vi.stubGlobal('navigator', { vibrate: hoisted.vibrate });
    hoisted.mockUser = TEST_USER;
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    installAudio(() => Promise.reject(new DOMException('play aborted', 'AbortError')));

    fireForeground({
      title: 'New order',
      body: 'KOT #42',
      data: { orderId: 'o1', type: 'NEW_KOT', branchId: 'b1' },
    });

    await vi.waitFor(() => {
      expect(hoisted.playKDSChime).toHaveBeenCalledTimes(1);
    });
    expect(hoisted.loggerWarn).toHaveBeenCalledTimes(1);
    expect(String(hoisted.loggerWarn.mock.calls[0]?.[0] ?? '')).toContain('KDS fallback');
    expect(hoisted.hapticsNotification).toHaveBeenCalledTimes(1);
    // The toast still fires — the kitchen gets every signal except the asset.
    expect(hoisted.toast).toHaveBeenCalledTimes(1);
  });

  it('missing Haptics plugin -> Web Vibration API is used instead', async () => {
    const push = await freshPushModule();
    vi.stubGlobal('navigator', { vibrate: hoisted.vibrate });
    hoisted.mockUser = TEST_USER;
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    hoisted.hapticsNotification.mockRejectedValueOnce(new Error('no Haptics plugin'));
    installAudio(() => Promise.reject(new DOMException('play aborted', 'AbortError')));

    fireForeground({
      title: 'New order',
      body: 'KOT #43',
      data: { orderId: 'o2', type: 'NEW_KOT', branchId: 'b1' },
    });

    await vi.waitFor(() => {
      expect(hoisted.playKDSChime).toHaveBeenCalledTimes(1);
    });
    expect(hoisted.vibrate).toHaveBeenCalledTimes(1);
  });

  it('successful asset play -> no fallback, no warning', async () => {
    const push = await freshPushModule();
    vi.stubGlobal('navigator', { vibrate: hoisted.vibrate });
    hoisted.mockUser = TEST_USER;
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    installAudio(() => Promise.resolve());

    fireForeground({
      title: 'New order',
      body: 'KOT #44',
      data: { orderId: 'o3', type: 'NEW_KOT', branchId: 'b1' },
    });

    // Let the (resolved) play() microtask settle; nothing may follow it.
    await vi.waitFor(() => {
      expect(hoisted.toast).toHaveBeenCalledTimes(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hoisted.playKDSChime).not.toHaveBeenCalled();
    expect(hoisted.loggerWarn).not.toHaveBeenCalled();
    expect(hoisted.hapticsNotification).not.toHaveBeenCalled();
  });
});
