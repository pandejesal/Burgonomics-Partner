/** @vitest-environment jsdom */
/**
 * P1 regressions: native hash navigation, cold-start launch-URL drain, and
 * silent badge_clear drops in pushNotifications.
 * Hermetic: Capacitor/push/app plugins, stores, storage and audio faked.
 * `navigateInApp` is mocked to a no-op so a passing hash assertion can only
 * come from the module's own `window.location.hash` assignment.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { User } from '@/types';
import type { Timestamp } from 'firebase/firestore';

const hoisted = vi.hoisted(() => ({
  listeners: new Map<string, Array<(arg: unknown) => unknown>>(),
  launchUrl: null as string | null,
  getLaunchUrl: vi.fn(async (): Promise<{ url: string } | null> =>
    hoisted.launchUrl ? { url: hoisted.launchUrl } : null,
  ),
  toast: vi.fn((_title: string, _opts?: unknown): string => 'toast-id'),
  navigateInApp: vi.fn((_path: string): void => {}),
  store: new Map<string, string>(),
  mockUser: null as User | null,
  audioPlay: vi.fn(async (): Promise<void> => {}),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: (): boolean => true, getPlatform: (): string => 'android' },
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
vi.mock('@capacitor/app', () => ({ App: { getLaunchUrl: hoisted.getLaunchUrl } }));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    registerDeviceToken: vi.fn(async (): Promise<{ success: boolean }> => ({ success: true })),
    subscribeToTopics: vi.fn(async (_t: string, topics: string[]) => ({ success: true, subscribed: topics })),
    unsubscribeFromTopics: vi.fn(async (_t: string, topics: string[]) => ({ success: true, unsubscribed: topics })),
  },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: { getState: (): { user: User | null } => ({ user: hoisted.mockUser }) },
}));
vi.mock('@/core/storage/secureStorage', () => ({
  SECURE_KEYS: { DEVICE_TOKEN: 'push.deviceToken' },
  secureStorage: {
    get: vi.fn(async (k: string): Promise<string | null> => hoisted.store.get(k) ?? null),
    set: vi.fn(async (k: string, v: string): Promise<void> => void hoisted.store.set(k, v)),
    remove: vi.fn(async (k: string): Promise<void> => void hoisted.store.delete(k)),
  },
}));
vi.mock('sonner', () => ({ toast: hoisted.toast }));
vi.mock('@/utils/urlSafety', () => ({ isSafeDeepLink: (): boolean => false }));
vi.mock('@/core/logging/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), critical: vi.fn() },
}));
vi.mock('@/shared/platform/deepLinkRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/platform/deepLinkRouter')>();
  return { ...actual, navigateInApp: hoisted.navigateInApp };
});

const TEST_USER = {
  id: 'staff-1', name: 'Test', email: 's@example.com', role: 'branch_staff',
  branchIds: ['b1'], cityIds: ['c1'], phone: '', createdAt: {} as unknown as Timestamp,
} satisfies User;

async function freshPushModule(): Promise<typeof import('@/shared/platform/pushNotifications')> {
  vi.resetModules();
  hoisted.listeners.clear();
  hoisted.store.clear();
  hoisted.launchUrl = null;
  vi.clearAllMocks();
  window.location.hash = '';
  vi.stubGlobal('Audio', class { play = hoisted.audioPlay; });
  return import('@/shared/platform/pushNotifications');
}

function fire(event: string, arg: unknown): void {
  for (const h of hoisted.listeners.get(event) ?? []) h(arg);
}

describe('pushNotifications — native hash navigation', () => {
  beforeEach(() => { hoisted.mockUser = TEST_USER; });

  it('tray order push assigns window.location.hash (not a raw path)', async () => {
    const push = await freshPushModule();
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    fire('pushNotificationActionPerformed', { notification: { data: { orderId: 'ord_1', type: 'order' } } });
    await vi.waitFor(() => expect(window.location.hash).toBe('#/orders/ord_1'));
    expect(hoisted.navigateInApp).toHaveBeenCalledWith('/orders/ord_1');
  });
});

describe('pushNotifications — cold-start launch URL drain', () => {
  it('routes App.getLaunchUrl() once via hash; a second init does not re-drain', async () => {
    hoisted.launchUrl = 'https://partner.burgonomics.com/tickets/t_cold';
    const push = await freshPushModule();
    hoisted.launchUrl = 'https://partner.burgonomics.com/tickets/t_cold';
    await push.initPushNotifications(TEST_USER);
    expect(hoisted.getLaunchUrl).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/tickets/t_cold');
    await push.initPushNotifications(TEST_USER);
    expect(hoisted.getLaunchUrl).toHaveBeenCalledTimes(1);
  });

  it('ignores a launch URL on a non-allowlisted host', async () => {
    const push = await freshPushModule();
    hoisted.launchUrl = 'https://evil.example/orders/x';
    // freshPushModule reset launchUrl before the mock reads it; set via hoisted again pre-init.
    await push.initPushNotifications(TEST_USER);
    expect(window.location.hash).toBe('');
    expect(hoisted.navigateInApp).not.toHaveBeenCalled();
  });
});

describe('pushNotifications — badge_clear is dropped silently', () => {
  it('foreground badge_clear: no chime, no toast', async () => {
    const push = await freshPushModule();
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    fire('pushNotificationReceived', { data: { type: 'badge_clear', badge: '0' } });
    await new Promise((r) => setTimeout(r, 20));
    expect(hoisted.toast).not.toHaveBeenCalled();
    expect(hoisted.audioPlay).not.toHaveBeenCalled();
  });

  it('tray badge_clear: no navigation', async () => {
    const push = await freshPushModule();
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    fire('pushNotificationActionPerformed', { notification: { data: { type: 'badge_clear', badge: '0' } } });
    await new Promise((r) => setTimeout(r, 150));
    expect(hoisted.navigateInApp).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });
});
