/**
 * desiredTopicsFor role gating (audit fix 5): the server narrowed
 * `tickets_escalated` (the cross-branch escalation fan-out) to
 * brand/support/regional_manager. Branch roles subscribing to it only earn
 * a filtered (dropped) subscription server-side and get paged with other
 * outlets' escalations — the client must not ask. Every role keeps its own
 * branch_<id>_tickets topic, which still carries its own escalations.
 */
import { describe, it, expect, vi } from 'vitest';
import type { User } from '@/types';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: (): boolean => true, getPlatform: (): string => 'android' },
}));
vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    createChannel: vi.fn(async (): Promise<void> => {}),
    checkPermissions: vi.fn(async (): Promise<{ receive: string }> => ({ receive: 'granted' })),
    requestPermissions: vi.fn(async (): Promise<{ receive: string }> => ({ receive: 'granted' })),
    register: vi.fn(async (): Promise<void> => {}),
  },
}));
vi.mock('@capacitor/haptics', () => ({
  Haptics: { notification: vi.fn(async (): Promise<void> => {}) },
  NotificationType: { Success: 'SUCCESS' },
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    registerDeviceToken: vi.fn(async () => ({ success: true })),
    subscribeToTopics: vi.fn(async () => ({ success: true, subscribed: [] })),
    unsubscribeFromTopics: vi.fn(async () => ({ success: true, unsubscribed: [] })),
  },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: { getState: (): { user: User | null } => ({ user: null }) },
}));
vi.mock('@/core/storage/secureStorage', () => ({
  SECURE_KEYS: { DEVICE_TOKEN: 'push.deviceToken' },
  secureStorage: {
    get: vi.fn(async (): Promise<string | null> => null),
    set: vi.fn(async (): Promise<void> => {}),
    remove: vi.fn(async (): Promise<void> => {}),
  },
}));
vi.mock('@/core/query/queryClient', () => ({
  queryClient: { invalidateQueries: vi.fn(async (): Promise<void> => {}) },
}));
vi.mock('@/utils/urlSafety', () => ({ isSafeDeepLink: (): boolean => false }));
vi.mock('@/shared/platform/deepLinkRouter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/platform/deepLinkRouter')>();
  return { ...actual, navigateInApp: vi.fn() };
});
vi.mock('@/core/logging/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), critical: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: vi.fn(() => 'toast-id') }));

import { desiredTopicsFor } from './pushNotifications';

const user = (role: User['role']): User =>
  ({
    id: 'u1',
    name: 'Op',
    email: 'op@x.in',
    role,
    branchIds: ['b1', 'b2'],
    cityIds: [],
    phone: '+910000000000',
    createdAt: {},
  }) as unknown as User;

describe('desiredTopicsFor — tickets_escalated gating', () => {
  it('branch_staff gets only its own branch topics, never tickets_escalated', () => {
    expect(desiredTopicsFor(user('branch_staff'))).toEqual([
      'branch_b1_orders',
      'branch_b1_tickets',
      'branch_b2_orders',
      'branch_b2_tickets',
    ]);
  });

  it('branch_owner gets only its own branch topics, never tickets_escalated', () => {
    const topics = desiredTopicsFor(user('branch_owner'));
    expect(topics).not.toContain('tickets_escalated');
    expect(topics).toContain('branch_b1_tickets');
    expect(topics).toContain('branch_b2_tickets');
  });

  it.each(['brand_owner', 'developer', 'support', 'regional_manager'] as const)(
    '%s keeps tickets_escalated (server allowlist)',
    (role) => {
      expect(desiredTopicsFor(user(role))).toContain('tickets_escalated');
    },
  );

  it('null user wants no topics', () => {
    expect(desiredTopicsFor(null)).toEqual([]);
  });
});
