/**
 * Session-end detach lifecycle (notification audit defects 1/2):
 *  - a failed server detach KEEPS the cached token and persists a replay
 *    record (the old signOut cleared the token anyway, leaving it bound to the
 *    old uid: next operator push-dead, previous operator still paged);
 *  - replaying that record on the next launch detaches and forgets it;
 *  - a record belonging to another operator is never replayed under a new uid;
 *  - a 403/409 refusal is surfaced, not just console.warn'd.
 *
 * Hermetic: Capacitor, API surface, secure storage, auth store, toast and
 * logger are all faked in-module. No network, no Firebase.
 */
import { describe, it, expect, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  store: new Map<string, string>(),
  unregisterDeviceToken: vi.fn(
    async (_token: string): Promise<{ success: boolean }> => ({ success: true }),
  ),
  registerDeviceToken: vi.fn(async (_token: string, _platform?: string) => ({ success: true })),
  subscribeToTopics: vi.fn(async (_token: string, topics: string[]) => ({
    success: true,
    subscribed: topics,
  })),
  unsubscribeFromTopics: vi.fn(async (_token: string, topics: string[]) => ({
    success: true,
    unsubscribed: topics,
  })),
  mockUser: null as null | { id: string },
  toastError: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: (): boolean => true,
    getPlatform: (): string => 'android',
  },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    unregisterDeviceToken: hoisted.unregisterDeviceToken,
    registerDeviceToken: hoisted.registerDeviceToken,
    subscribeToTopics: hoisted.subscribeToTopics,
    unsubscribeFromTopics: hoisted.unsubscribeFromTopics,
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: {
    getState: (): { user: { id: string } | null } => ({ user: hoisted.mockUser }),
  },
}));

vi.mock('@/core/storage/secureStorage', () => ({
  SECURE_KEYS: { DEVICE_TOKEN: 'push.deviceToken' },
  secureStorage: {
    get: vi.fn(async (key: string): Promise<string | null> => hoisted.store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string): Promise<void> => {
      hoisted.store.set(key, value);
    }),
    remove: vi.fn(async (key: string): Promise<void> => {
      hoisted.store.delete(key);
    }),
  },
}));

vi.mock('sonner', () => {
  const toast = Object.assign(vi.fn(), { error: hoisted.toastError });
  return { toast };
});

vi.mock('@/core/logging/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: hoisted.loggerWarn,
    error: hoisted.loggerError,
    critical: vi.fn(),
  },
}));

vi.mock('@/utils/urlSafety', () => ({ isSafeDeepLink: (): boolean => false }));

vi.mock('@/shared/platform/deepLinkRouter', () => ({
  clampPushBranchSelection: vi.fn(() => null),
  isSafeInAppPath: (): boolean => true,
  navigateInApp: vi.fn(),
}));

const TOKEN_KEY = 'push.deviceToken';
const PENDING_KEY = 'push.pendingDetach';
const TOPICS_KEY = 'push.subscribedTopics';

function seedToken(token: string): void {
  hoisted.store.set(TOKEN_KEY, token);
}

function seedTopics(token: string, topics: string[]): void {
  hoisted.store.set(TOKEN_KEY, token);
  hoisted.store.set(TOPICS_KEY, JSON.stringify({ token, topics }));
}

function topicsRecord(): { token: string; topics: string[] } | undefined {
  const raw = hoisted.store.get(TOPICS_KEY);
  return raw ? (JSON.parse(raw) as { token: string; topics: string[] }) : undefined;
}

function pendingRecord(): { token: string; uid: string | null } | undefined {
  const raw = hoisted.store.get(PENDING_KEY);
  return raw ? (JSON.parse(raw) as { token: string; uid: string | null }) : undefined;
}

async function freshPushModule(): Promise<
  typeof import('@/shared/platform/pushNotifications')
> {
  vi.resetModules();
  hoisted.store.clear();
  hoisted.mockUser = null;
  vi.clearAllMocks();
  hoisted.unregisterDeviceToken.mockImplementation(async () => ({ success: true }));
  hoisted.unsubscribeFromTopics.mockImplementation(async (_token: string, topics: string[]) => ({
    success: true,
    unsubscribed: topics,
  }));
  return import('@/shared/platform/pushNotifications');
}

describe('pushNotifications — session-end detach', () => {
  it('failed detach keeps the cached token and a replay record', async () => {
    const push = await freshPushModule();
    seedToken('tok-1');
    hoisted.unregisterDeviceToken.mockRejectedValueOnce(
      Object.assign(new Error('backend unavailable'), { status: 503 }),
    );

    const outcome = await push.detachPushSession('uid-1');

    expect(outcome).toBe('retained');
    expect(await push.getCachedToken()).toBe('tok-1');
    expect(pendingRecord()).toMatchObject({ token: 'tok-1', uid: 'uid-1' });
  });

  it('a 403 refusal is surfaced to the operator, not only logged', async () => {
    const push = await freshPushModule();
    seedToken('tok-1');
    hoisted.unregisterDeviceToken.mockRejectedValueOnce(
      Object.assign(new Error('forbidden'), { status: 403 }),
    );

    await push.detachPushSession('uid-1');

    expect(hoisted.toastError).toHaveBeenCalledTimes(1);
    expect(pendingRecord()).toMatchObject({ token: 'tok-1', uid: 'uid-1' });
  });

  it('confirmed detach forgets the token and queues nothing', async () => {
    const push = await freshPushModule();
    seedToken('tok-1');

    const outcome = await push.detachPushSession('uid-1');

    expect(outcome).toBe('detached');
    expect(hoisted.unregisterDeviceToken).toHaveBeenCalledWith('tok-1');
    expect(await push.getCachedToken()).toBeNull();
    expect(pendingRecord()).toBeUndefined();
  });

  it('replays a pending detach on the next launch and clears both records', async () => {
    const push = await freshPushModule();
    seedToken('tok-1');
    await push.queuePendingDetach('tok-1', 'uid-1');

    // Simulate a relaunch: a fresh module instance reads the persisted record.
    vi.resetModules();
    const relaunched = await import('@/shared/platform/pushNotifications');
    const replayed = await relaunched.replayPendingDetach('uid-1');

    expect(replayed).toBe(true);
    expect(hoisted.unregisterDeviceToken).toHaveBeenCalledWith('tok-1');
    expect(pendingRecord()).toBeUndefined();
    expect(hoisted.store.get(TOKEN_KEY)).toBeUndefined();
  });

  it('a failed replay keeps the record for the next attempt', async () => {
    const push = await freshPushModule();
    seedToken('tok-1');
    await push.queuePendingDetach('tok-1', 'uid-1');
    hoisted.unregisterDeviceToken.mockRejectedValueOnce(new Error('network down'));

    const replayed = await push.replayPendingDetach('uid-1');

    expect(replayed).toBe(false);
    expect(pendingRecord()).toMatchObject({ token: 'tok-1', uid: 'uid-1' });
    expect(await push.getCachedToken()).toBe('tok-1');
  });

  it('never replays another operator’s pending detach under a new uid', async () => {
    const push = await freshPushModule();
    seedToken('tok-1');
    await push.queuePendingDetach('tok-1', 'uid-1');

    const replayed = await push.replayPendingDetach('uid-2');

    expect(replayed).toBe(false);
    expect(hoisted.unregisterDeviceToken).not.toHaveBeenCalled();
    expect(pendingRecord()).toMatchObject({ token: 'tok-1', uid: 'uid-1' });
  });
});

describe('pushNotifications — unconfirmed topic release at session end', () => {
  it('a thrown unsubscribe keeps the token and topics record and queues a detach instead of unregistering', async () => {
    const push = await freshPushModule();
    seedTopics('tok-1', ['branch_b1_orders']);
    hoisted.unsubscribeFromTopics.mockRejectedValueOnce(new Error('network down'));

    const outcome = await push.detachPushSession('uid-1');

    expect(outcome).toBe('retained');
    // The persisted {token, topics} record is the only retry state.
    expect(topicsRecord()).toEqual({ token: 'tok-1', topics: ['branch_b1_orders'] });
    expect(await push.getCachedToken()).toBe('tok-1');
    // Unregistering now would make /notifications/unsubscribe (ownership-
    // gated) permanently unable to release the topics.
    expect(hoisted.unregisterDeviceToken).not.toHaveBeenCalled();
    expect(pendingRecord()).toMatchObject({ token: 'tok-1', uid: 'uid-1' });
  });

  it('a soft-failed ({success:false}) unsubscribe keeps the record too', async () => {
    const push = await freshPushModule();
    seedTopics('tok-2', ['branch_b1_orders', 'branch_b2_orders']);
    hoisted.unsubscribeFromTopics.mockResolvedValueOnce({
      success: false,
      failures: 2,
      unsubscribed: ['branch_b1_orders', 'branch_b2_orders'],
    } as never);

    const outcome = await push.detachPushSession('uid-1');

    expect(outcome).toBe('retained');
    expect(topicsRecord()).toEqual({
      token: 'tok-2',
      topics: ['branch_b1_orders', 'branch_b2_orders'],
    });
    expect(hoisted.unregisterDeviceToken).not.toHaveBeenCalled();
    expect(pendingRecord()).toMatchObject({ token: 'tok-2', uid: 'uid-1' });
  });

  it('the next authorized launch retries the release before unregistering', async () => {
    const push = await freshPushModule();
    seedTopics('tok-1', ['branch_b1_orders']);
    hoisted.unsubscribeFromTopics.mockRejectedValueOnce(new Error('network down'));
    await push.detachPushSession('uid-1');

    // Simulate a relaunch: a fresh module instance reads the persisted state.
    vi.resetModules();
    const relaunched = await import('@/shared/platform/pushNotifications');
    const replayed = await relaunched.replayPendingDetach('uid-1');

    expect(replayed).toBe(true);
    expect(hoisted.unsubscribeFromTopics).toHaveBeenCalledTimes(2);
    expect(hoisted.unregisterDeviceToken).toHaveBeenCalledTimes(1);
    const releaseOrder = hoisted.unsubscribeFromTopics.mock.invocationCallOrder[1];
    const unregisterOrder = hoisted.unregisterDeviceToken.mock.invocationCallOrder[0];
    expect(releaseOrder).toBeLessThan(unregisterOrder);
    expect(topicsRecord()).toBeUndefined();
    expect(pendingRecord()).toBeUndefined();
    expect(hoisted.store.get(TOKEN_KEY)).toBeUndefined();
  });

  it('a replay whose release fails again keeps the record for the next attempt', async () => {
    const push = await freshPushModule();
    seedTopics('tok-1', ['branch_b1_orders']);
    hoisted.unsubscribeFromTopics.mockRejectedValueOnce(new Error('network down'));
    await push.detachPushSession('uid-1');

    vi.resetModules();
    const relaunched = await import('@/shared/platform/pushNotifications');
    hoisted.unsubscribeFromTopics.mockRejectedValueOnce(new Error('still down'));
    const replayed = await relaunched.replayPendingDetach('uid-1');

    expect(replayed).toBe(false);
    expect(hoisted.unregisterDeviceToken).not.toHaveBeenCalled();
    expect(topicsRecord()).toEqual({ token: 'tok-1', topics: ['branch_b1_orders'] });
    expect(pendingRecord()).toMatchObject({ token: 'tok-1', uid: 'uid-1', attempts: 1 });
  });
});
