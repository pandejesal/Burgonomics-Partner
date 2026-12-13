/**
 * Regression tests for two push-reliability review findings:
 * 1. clearCachedToken wiped the persisted subscribed-topics record even when
 *    the unsubscribe failed (thrown or soft `{success:false}`), losing the
 *    only retry state for topics still held server-side.
 * 2. attachListenersOnce set its guard before importing/attaching, so an
 *    import or addListener failure disabled push for the whole session.
 * Hermetic: Capacitor, push plugin, API and secure storage are all faked.
 */
import { describe, it, expect, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  listeners: new Map<string, Array<(arg: unknown) => unknown>>(),
  store: new Map<string, string>(),
  mode: 'ok' as 'ok' | 'missing' | 'throw',
  unsubscribeFromTopics: vi.fn(
    async (
      _token: string,
      topics: string[],
    ): Promise<{ success: boolean; unsubscribed: string[] }> => ({
      success: true,
      unsubscribed: topics,
    }),
  ),
  addListener: vi.fn((event: string, cb: (arg: unknown) => unknown) => {
    if (hoisted.mode === 'throw') throw new Error('addListener failed');
    const list = hoisted.listeners.get(event) ?? [];
    list.push(cb);
    hoisted.listeners.set(event, list);
    return Promise.resolve({ remove: vi.fn() });
  }),
  createChannel: vi.fn(async (): Promise<void> => {}),
  checkPermissions: vi.fn(async (): Promise<{ receive: string }> => ({ receive: 'granted' })),
  registerPush: vi.fn(async (): Promise<void> => {}),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: (): boolean => true,
    getPlatform: (): string => 'android',
  },
}));

vi.mock('@capacitor/push-notifications', () => {
  const mod: Record<string, unknown> = {};
  Object.defineProperty(mod, 'PushNotifications', {
    enumerable: true,
    get: () =>
      hoisted.mode === 'missing'
        ? undefined
        : {
            addListener: hoisted.addListener,
            createChannel: hoisted.createChannel,
            checkPermissions: hoisted.checkPermissions,
            register: hoisted.registerPush,
            requestPermissions: vi.fn(async () => ({ receive: 'granted' })),
          },
  });
  return mod;
});

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    registerDeviceToken: vi.fn(async () => ({ success: true })),
    subscribeToTopics: vi.fn(async (_t: string, topics: string[]) => ({
      success: true,
      subscribed: topics,
    })),
    unsubscribeFromTopics: hoisted.unsubscribeFromTopics,
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: { getState: (): { user: null } => ({ user: null }) },
}));

vi.mock('@/core/storage/secureStorage', () => ({
  SECURE_KEYS: { DEVICE_TOKEN: 'push.deviceToken' },
  secureStorage: {
    get: vi.fn(async (key: string): Promise<string | null> =>
      Promise.resolve(hoisted.store.get(`burg.partner.secure.${key}`) ?? null),
    ),
    set: vi.fn(async (key: string, value: string): Promise<void> => {
      hoisted.store.set(`burg.partner.secure.${key}`, value);
    }),
    remove: vi.fn(async (key: string): Promise<void> => {
      hoisted.store.delete(`burg.partner.secure.${key}`);
    }),
  },
}));

vi.mock('sonner', () => ({ toast: vi.fn() }));
vi.mock('@/utils/urlSafety', () => ({ isSafeDeepLink: (): boolean => false }));
vi.mock('@/core/logging/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), critical: vi.fn() },
}));
vi.mock('@/shared/platform/deepLinkRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/platform/deepLinkRouter')>();
  return { ...actual, navigateInApp: vi.fn() };
});

const TOKEN_KEY = 'burg.partner.secure.push.deviceToken';
const TOPICS_KEY = 'burg.partner.secure.push.subscribedTopics';

async function freshPushModule(): Promise<typeof import('@/shared/platform/pushNotifications')> {
  vi.resetModules();
  hoisted.listeners.clear();
  hoisted.store.clear();
  hoisted.mode = 'ok';
  vi.clearAllMocks();
  hoisted.unsubscribeFromTopics.mockImplementation(
    async (_token: string, topics: string[]) => ({ success: true, unsubscribed: topics }),
  );
  return import('@/shared/platform/pushNotifications');
}

function seedTopics(token: string, topics: string[]): void {
  hoisted.store.set(TOKEN_KEY, token);
  hoisted.store.set(TOPICS_KEY, JSON.stringify({ token, topics }));
}

function persistedRecord(): { token: string; topics: string[] } | undefined {
  const raw = hoisted.store.get(TOPICS_KEY);
  return raw ? (JSON.parse(raw) as { token: string; topics: string[] }) : undefined;
}

describe('pushNotifications — persisted topics survive a failed unsubscribe', () => {
  it('soft-failed unsubscribe (success:false) keeps the record; a retry then clears it', async () => {
    const push = await freshPushModule();
    seedTopics('tok-1', ['branch_b1_orders']);
    hoisted.unsubscribeFromTopics.mockResolvedValueOnce({
      success: false,
      failures: 1,
      unsubscribed: ['branch_b1_orders'],
    } as never);

    await push.clearCachedToken();

    expect(persistedRecord()).toEqual({ token: 'tok-1', topics: ['branch_b1_orders'] });
    expect(await push.getCachedToken()).toBe('tok-1');

    await push.clearCachedToken(); // retry, now succeeding
    expect(persistedRecord()).toBeUndefined();
    expect(await push.getCachedToken()).toBeNull();
    expect(hoisted.unsubscribeFromTopics).toHaveBeenCalledTimes(2);
  });

  it('thrown unsubscribe keeps the record for retry', async () => {
    const push = await freshPushModule();
    seedTopics('tok-2', ['branch_b2_orders', 'tickets_escalated']);
    hoisted.unsubscribeFromTopics.mockRejectedValueOnce(new Error('network down'));

    await push.clearCachedToken();

    expect(persistedRecord()).toEqual({
      token: 'tok-2',
      topics: ['branch_b2_orders', 'tickets_escalated'],
    });
  });

  it('successful unsubscribe still clears the record and token', async () => {
    const push = await freshPushModule();
    seedTopics('tok-3', ['branch_b3_orders']);

    await push.clearCachedToken();

    expect(persistedRecord()).toBeUndefined();
    expect(await push.getCachedToken()).toBeNull();
  });
});

describe('pushNotifications — listener guard is set only after attach succeeds', () => {
  it('failed plugin import does not disable push for the session', async () => {
    const push = await freshPushModule();
    hoisted.mode = 'missing';
    await push.initPushNotifications(null);
    expect(hoisted.listeners.get('registration')).toBeUndefined();

    hoisted.mode = 'ok';
    await push.initPushNotifications(null);
    expect(hoisted.listeners.get('registration')).toHaveLength(1);

    await push.initPushNotifications(null); // attached: no duplicates
    expect(hoisted.listeners.get('registration')).toHaveLength(1);
  });

  it('throwing addListener does not disable push for the session', async () => {
    const push = await freshPushModule();
    hoisted.mode = 'throw';
    await push.initPushNotifications(null);
    expect(hoisted.listeners.get('registration')).toBeUndefined();

    hoisted.mode = 'ok';
    await push.initPushNotifications(null);
    expect(hoisted.listeners.get('registration')).toHaveLength(1);

    await push.initPushNotifications(null);
    expect(hoisted.listeners.get('registration')).toHaveLength(1);
  });
});
