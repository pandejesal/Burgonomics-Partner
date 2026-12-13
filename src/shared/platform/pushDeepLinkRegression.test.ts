/**
 * Regression tests for two push/deep-link defects:
 * 1. Topic soft-failure ({success:false} with the whole chunk echoed back)
 *    was trusted, so failed topics were persisted as applied and never
 *    retried on the next reconcile.
 * 2. Global-role users (resolveScopedBranchIds -> [] brand-wide sentinel)
 *    had every payload branchId clamp-rejected, so order pushes never
 *    switched their outlet.
 * Hermetic: plugin/API/stores faked in-module, branchScope + router real.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { User } from '@/types';
import type { Timestamp } from 'firebase/firestore';

const hoisted = vi.hoisted(() => ({
  listeners: new Map<string, Array<(arg: unknown) => unknown>>(),
  subscribeToTopics: vi.fn(
    async (_token: string, topics: string[]): Promise<unknown> => ({
      success: true,
      subscribed: topics,
    }),
  ),
  unsubscribeFromTopics: vi.fn(
    async (_token: string, topics: string[]): Promise<unknown> => ({
      success: true,
      unsubscribed: topics,
    }),
  ),
  registerDeviceToken: vi.fn(
    async (_token: string, _platform?: string): Promise<{ success: boolean }> => ({ success: true }),
  ),
  setSelectedBranchId: vi.fn((_id: string | null): void => {}),
  navigateInApp: vi.fn((_path: string): void => {}),
  store: new Map<string, string>(),
  mockUser: null as User | null,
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

vi.mock('@/stores/appStore', () => ({
  useAppStore: {
    getState: (): { setSelectedBranchId: typeof hoisted.setSelectedBranchId } => ({
      setSelectedBranchId: hoisted.setSelectedBranchId,
    }),
  },
}));

vi.mock('@/core/storage/secureStorage', () => ({
  SECURE_KEYS: { DEVICE_TOKEN: 'push.deviceToken' },
  secureStorage: {
    get: vi.fn(async (key: string): Promise<string | null> =>
      hoisted.store.get(`burg.partner.secure.${key}`) ?? null,
    ),
    set: vi.fn(async (key: string, value: string): Promise<void> => {
      hoisted.store.set(`burg.partner.secure.${key}`, value);
    }),
    remove: vi.fn(async (key: string): Promise<void> => {
      hoisted.store.delete(`burg.partner.secure.${key}`);
    }),
  },
}));

vi.mock('sonner', () => ({ toast: vi.fn(() => 'toast-id') }));
vi.mock('@/utils/urlSafety', () => ({ isSafeDeepLink: (): boolean => false }));
vi.mock('@/core/logging/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), critical: vi.fn() },
}));
vi.mock('@/shared/platform/deepLinkRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/platform/deepLinkRouter')>();
  return { ...actual, navigateInApp: hoisted.navigateInApp };
});

function makeUser(role: User['role'], branchIds: string[]): User {
  return {
    id: 'u1',
    name: 'Test',
    email: 't@example.com',
    role,
    branchIds,
    cityIds: ['c1'],
    phone: '+910000000000',
    createdAt: {} as unknown as Timestamp,
  } satisfies User;
}

async function freshPushModule(): Promise<typeof import('@/shared/platform/pushNotifications')> {
  vi.resetModules();
  hoisted.listeners.clear();
  hoisted.store.clear();
  hoisted.mockUser = null;
  vi.clearAllMocks();
  // clearAllMocks keeps implementations; restore the success defaults.
  hoisted.subscribeToTopics.mockImplementation(
    async (_token: string, topics: string[]) => ({ success: true, subscribed: topics }),
  );
  hoisted.unsubscribeFromTopics.mockImplementation(
    async (_token: string, topics: string[]) => ({ success: true, unsubscribed: topics }),
  );
  return import('@/shared/platform/pushNotifications');
}

async function fire(event: string, arg: unknown): Promise<void> {
  const handlers = hoisted.listeners.get(event) ?? [];
  expect(handlers.length).toBeGreaterThan(0);
  for (const handler of handlers) await handler(arg);
}

describe('topic soft-failure is retried on next reconcile', () => {
  beforeEach(() => {
    hoisted.mockUser = makeUser('branch_staff', ['b1']);
  });

  it('success:false chunk is not persisted as applied; next init retries it', async () => {
    const push = await freshPushModule();
    hoisted.mockUser = makeUser('branch_staff', ['b1']);
    hoisted.subscribeToTopics.mockResolvedValueOnce({
      success: false,
      subscribed: ['branch_b1_orders', 'branch_b1_tickets', 'tickets_escalated'],
      failures: 1,
    });

    await push.initPushNotifications(hoisted.mockUser);
    await fire('registration', { value: 'tok-1' });
    expect(hoisted.subscribeToTopics).toHaveBeenCalledTimes(1);

    // Retry: soft-failed chunk was not marked applied, so it re-issues.
    await push.initPushNotifications(hoisted.mockUser);
    expect(hoisted.subscribeToTopics).toHaveBeenCalledTimes(2);

    // Now applied+persisted: a further reconcile is a no-op.
    await push.initPushNotifications(hoisted.mockUser);
    expect(hoisted.subscribeToTopics).toHaveBeenCalledTimes(2);
  });
});

describe('branch clamp: global roles are unrestricted, scoped stay clamped', () => {
  it('clampPushBranchSelection(null scope) honours a sane id; [] honours none', async () => {
    const { clampPushBranchSelection } = await import('@/shared/platform/deepLinkRouter');
    expect(clampPushBranchSelection('branch_other_01', null)).toBe('branch_other_01');
    expect(clampPushBranchSelection('branch_other_01', [])).toBeNull();
    expect(clampPushBranchSelection(' ../evil', null)).toBeNull();
    expect(clampPushBranchSelection('branch/a', null)).toBeNull();
  });

  it('brand_owner tray push selects payload branch; scoped staff cannot widen', async () => {
    await freshPushModule();
    hoisted.mockUser = makeUser('brand_owner', []);
    await (await import('@/shared/platform/pushNotifications')).initPushNotifications(hoisted.mockUser);
    vi.clearAllMocks();

    await fire('pushNotificationActionPerformed', {
      notification: { data: { orderId: 'ord_1', type: 'order', branchId: 'branch_other_01' } },
    });
    await vi.waitFor(() => {
      expect(hoisted.navigateInApp).toHaveBeenCalledWith('/orders/ord_1');
    });
    expect(hoisted.setSelectedBranchId).toHaveBeenCalledWith('branch_other_01');

    vi.clearAllMocks();
    hoisted.mockUser = makeUser('branch_staff', ['b1']);
    await fire('pushNotificationActionPerformed', {
      notification: { data: { orderId: 'ord_2', type: 'order', branchId: 'branch_other_01' } },
    });
    await vi.waitFor(() => {
      expect(hoisted.navigateInApp).toHaveBeenCalledWith('/orders/ord_2');
    });
    expect(hoisted.setSelectedBranchId).not.toHaveBeenCalled();
  });
});
