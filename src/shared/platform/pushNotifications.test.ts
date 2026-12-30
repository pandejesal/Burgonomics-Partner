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
  navigateInApp: vi.fn((_path: string): void => {}),
  invalidateQueries: vi.fn((_filters?: unknown): Promise<void> => Promise.resolve()),
  safeDeepLink: false,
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

vi.mock('@/core/query/queryClient', () => ({
  queryClient: { invalidateQueries: hoisted.invalidateQueries },
}));

vi.mock('@/utils/urlSafety', () => ({
  isSafeDeepLink: (): boolean => hoisted.safeDeepLink,
}));

vi.mock('@/shared/platform/deepLinkRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/platform/deepLinkRouter')>();
  return { ...actual, navigateInApp: hoisted.navigateInApp };
});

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
  // currentToken, lastRegisteredKey) start clean without depending on the
  // test-only reset, so these assertions also run against the pre-fix source.
  vi.resetModules();
  hoisted.listeners.clear();
  hoisted.store.clear();
  hoisted.mockUser = null;
  hoisted.safeDeepLink = false;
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

function fireTrayAction(notification: unknown): void {
  const handlers = hoisted.listeners.get('pushNotificationActionPerformed') ?? [];
  expect(handlers.length).toBeGreaterThan(0);
  for (const handler of handlers) handler(notification);
}

describe('pushNotifications — toInAppPath rejects protocol-relative derived paths', () => {
  it('accepts allowlisted app/https links', async () => {
    const push = await freshPushModule();
    expect(push.toInAppPath('burgonomics://menu/offers')).toBe('/menu/offers');
    expect(push.toInAppPath('https://burgonomics.com/orders/ord_1?x=1')).toBe('/orders/ord_1?x=1');
    expect(push.toInAppPath('https://partner.burgonomics.com/tickets/t1')).toBe('/tickets/t1');
  });

  it('rejects retired Netlify push deep links (Netlify retired, ledger P-85)', async () => {
    const push = await freshPushModule();
    expect(push.toInAppPath('https://burgonomics.netlify.app/orders/ord_1')).toBeNull();
    expect(push.toInAppPath('https://burgonomics.netlify.app/tickets/t1?x=1')).toBeNull();
  });

  it.each([
    'https://burgonomics.com//evil%2ecom',
    'https://burgonomics.com//evil.com',
    'https://burgonomics.com/\\evil.com',
    'https://burgonomics.com/%2fevil.com',
    'https://burgonomics.com/%5cevil.com',
    'https://burgonomics.com/%2e%2e/tickets',
    'burgonomics:////evil.com',
    'burgonomics://orders/../tickets',
    'burgonomics://orders/./x',
    'burgonomics://orders/%2e%2e/tickets',
    'burgonomics://orders\\..\\tickets',
    'https://evil.com/orders/ord_1',
  ])('returns null for %s', async (link) => {
    const push = await freshPushModule();
    expect(push.toInAppPath(link)).toBeNull();
  });

  it('tray deepLink to //evil never navigates; valid orderId still does', async () => {
    const push = await freshPushModule();
    hoisted.safeDeepLink = true;
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    fireTrayAction({
      notification: { data: { deepLink: 'https://burgonomics.com//evil%2ecom' } },
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(hoisted.navigateInApp).not.toHaveBeenCalled();

    fireTrayAction({ notification: { data: { orderId: 'ord_1', type: 'order' } } });
    await vi.waitFor(() => {
      expect(hoisted.navigateInApp).toHaveBeenCalledWith('/orders/ord_1');
    });
  });
});

/**
 * Contract: every `data.type` the server actually sends must land on a record
 * (or deliberately nowhere), independent of the type string. Enumerated from
 * the functions templates/services (templates.ts, posPendingAlerts.ts,
 * petpooja scheduler/orderCancel, porter.service, shadowfax.reconcile,
 * tickets notificationDispatcher). The handler resolves by ID first, so a NEW
 * server type is routed by construction instead of becoming a dead tray tap.
 */
describe('pushNotifications — tray routing contract for server data.type values', () => {
  const serverCases: Array<{ type: string; data: Record<string, unknown>; path: string }> = [
    { type: 'NEW_KOT', data: { orderId: 'ord_kot' }, path: '/orders/ord_kot' },
    { type: 'ORDER_STATUS_UPDATE', data: { orderId: 'ord_status' }, path: '/orders/ord_status' },
    { type: 'payment_captured', data: { orderId: 'ord_paid' }, path: '/orders/ord_paid' },
    { type: 'REFUND_REVIEW_REQUIRED', data: { orderId: 'ord_refund' }, path: '/orders/ord_refund' },
    { type: 'TICKET_ESCALATION', data: { ticketId: 'tkt_upper' }, path: '/tickets/tkt_upper' },
    { type: 'ticket_escalated', data: { ticketId: 'tkt_lower' }, path: '/tickets/tkt_lower' },
    { type: 'ticket_reminder', data: { ticketId: 'tkt_remind' }, path: '/tickets/tkt_remind' },
    { type: 'kot_sync_failed', data: { orderId: 'ord_pos1' }, path: '/orders/ord_pos1' },
    { type: 'pos_pending_alert', data: { orderId: 'ord_pos2' }, path: '/orders/ord_pos2' },
    { type: 'pos_pending_escalation', data: { orderId: 'ord_pos3' }, path: '/orders/ord_pos3' },
    { type: 'kot_cancel_failed', data: { orderId: 'ord_pos4' }, path: '/orders/ord_pos4' },
    { type: 'pos_originated_cancel', data: { orderId: 'ord_pos5' }, path: '/orders/ord_pos5' },
    { type: 'porter_tracking_lost', data: { orderId: 'ord_porter' }, path: '/orders/ord_porter' },
    { type: 'dispatch_manual_review', data: { orderId: 'ord_disp1' }, path: '/orders/ord_disp1' },
    { type: 'dispatch_cancel_manual_required', data: { orderId: 'ord_disp2' }, path: '/orders/ord_disp2' },
  ];

  it.each(serverCases)('$type routes by id to $path', async ({ data, path }) => {
    const push = await freshPushModule();
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    fireTrayAction({ notification: { data } });
    await vi.waitFor(() => {
      expect(hoisted.navigateInApp).toHaveBeenCalledWith(path);
    });
  });

  it('a ticket-typed payload carrying BOTH ids opens the ticket', async () => {
    const push = await freshPushModule();
    expect(push.pushTargetPath({ type: 'TICKET_ESCALATION', ticketId: 'tkt_1', orderId: 'ord_1' })).toBe(
      '/tickets/tkt_1',
    );
    expect(push.pushTargetPath({ type: 'NEW_KOT', orderId: 'ord_1' })).toBe('/orders/ord_1');
    expect(push.pushTargetPath({ type: 'badge_clear' })).toBeNull();
  });
});

describe('pushNotifications — registration guard is keyed by uid + token', () => {
  it('a second operator on the same device re-registers instead of inheriting the skip', async () => {
    const push = await freshPushModule();
    hoisted.mockUser = TEST_USER;
    await push.initPushNotifications(TEST_USER);
    await fireRegistration('shared-token');
    expect(hoisted.registerDeviceToken).toHaveBeenCalledTimes(1);

    // Same physical token, NEW uid: the old global guard would have skipped.
    hoisted.mockUser = { ...TEST_USER, id: 'staff-2' };
    await push.initPushNotifications({ ...TEST_USER, id: 'staff-2' });
    expect(hoisted.registerDeviceToken).toHaveBeenCalledTimes(2);
    expect(hoisted.registerDeviceToken).toHaveBeenLastCalledWith('shared-token', 'android');
  });
});

describe('pushNotifications — interpolated orderId/ticketId charset gated', () => {  it.each([
    ['order', '//evil.com'],
    ['order', '../tickets/t1'],
    ['order', 'ord/1'],
    ['order', 'ord?x=1'],
    ['order', 'ord 1'],
    ['ticket', '//evil.com'],
    ['ticket', '..%2ft1'],
    ['ticket', 't.1'],
  ])('tray %s id %j never navigates', async (kind, badId) => {
    const push = await freshPushModule();
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    fireTrayAction({
      notification: {
        data: kind === 'order' ? { orderId: badId, type: 'order' } : { ticketId: badId, type: 'ticket' },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(hoisted.navigateInApp).not.toHaveBeenCalled();
  });

  it('foreground toast carries no action for an unsafe orderId', async () => {
    const push = await freshPushModule();
    vi.stubGlobal('navigator', { vibrate: hoisted.vibrate });
    installAudio(() => Promise.resolve());
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();
    fireForeground({
      title: 'New order',
      body: '',
      data: { orderId: '//evil.com', type: 'order' },
    });
    expect(hoisted.toast).toHaveBeenCalledTimes(1);
    const firstOpts = hoisted.toast.mock.calls[0]?.[1] as { action?: { label: string } } | undefined;
    expect(firstOpts?.action).toBeUndefined();
    fireForeground({
      title: 'New order',
      body: '',
      data: { orderId: 'ord-1_A', type: 'order' },
    });
    const secondOpts = hoisted.toast.mock.calls[1]?.[1] as { action?: { label: string } } | undefined;
    expect(secondOpts?.action?.label).toBe('View Order');
  });
});

/**
 * Staleness contract: a foreground push or a tray tap is exactly when the
 * inbox list and the unread badge go stale, so both handlers must invalidate
 * the two query prefixes useNotifications owns. badge_clear stays silent.
 */
describe('pushNotifications — inbox/badge query invalidation', () => {
  it('foreground push invalidates the notifications and unread-count queries', async () => {
    const push = await freshPushModule();
    vi.stubGlobal('navigator', { vibrate: hoisted.vibrate });
    installAudio(() => Promise.resolve());
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();

    fireForeground({
      title: 'New order',
      body: 'KOT #45',
      data: { orderId: 'ord_inv1', type: 'NEW_KOT' },
    });

    expect(hoisted.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['notifications'] });
    expect(hoisted.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['notifications-unread-count'],
    });
  });

  it('tray tap invalidates the same queries', async () => {
    const push = await freshPushModule();
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();

    fireTrayAction({
      notification: { data: { ticketId: 'tkt_inv1', type: 'TICKET_ESCALATION' } },
    });

    expect(hoisted.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['notifications'] });
    expect(hoisted.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['notifications-unread-count'],
    });
  });

  it('badge_clear pushes stay SILENT but refresh the inbox the server just marked read', async () => {
    const push = await freshPushModule();
    await push.initPushNotifications(TEST_USER);
    vi.clearAllMocks();

    fireForeground({ data: { type: 'badge_clear', badge: '0' } });
    fireTrayAction({ notification: { data: { type: 'badge_clear', badge: '0' } } });

    // The server marks the inbox read in the same operation, so the bell must
    // refetch instead of showing the stale badge until the next window focus.
    expect(hoisted.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['notifications'] });
    expect(hoisted.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['notifications-unread-count'],
    });
    // No user-facing interruption for a silent data push.
    expect(hoisted.toast).not.toHaveBeenCalled();
    expect(hoisted.playKDSChime).not.toHaveBeenCalled();
  });
});
