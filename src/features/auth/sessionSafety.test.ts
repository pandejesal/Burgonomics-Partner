/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const appStoreSetState = vi.hoisted(() => vi.fn());
vi.mock('@/stores/appStore', () => ({
  useAppStore: { setState: appStoreSetState },
}));

import {
  clearSessionScopedState,
  failClosedStaleSession,
  isStalePrivilegedSession,
} from './sessionSafety';
import { registerUserDataResetter } from '@/core/session/userDataResetRegistry';
import {
  CANCEL_ORDER_ROLES,
  REFUND_RELEASE_ROLES,
  canCancelOrder,
  canReleaseOrderRefund,
} from '@/features/orders/orderCancelRoles';

beforeEach(() => {
  appStoreSetState.mockClear();
  window.localStorage.clear();
});

describe('order cancel/refund role lists mirror the server contract', () => {
  it('cancel grants exactly the POST /orders/bumpStatus roles — no client-only role', () => {
    expect([...CANCEL_ORDER_ROLES]).toEqual([
      'brand_owner',
      'developer',
      'branch_owner',
      'branch_staff',
    ]);
    for (const role of ['support', 'regional_manager', 'customer', 'superadmin', 'manager']) {
      expect(canCancelOrder(role)).toBe(false);
    }
    expect(canCancelOrder(undefined)).toBe(false);
    expect(canCancelOrder(null)).toBe(false);
    expect(canCancelOrder('')).toBe(false);
  });

  it('refund release grants exactly the POST /payments/refund roles', () => {
    expect([...REFUND_RELEASE_ROLES]).toEqual(['brand_owner', 'developer', 'support']);
    expect(canReleaseOrderRefund('support')).toBe(true);
    expect(canReleaseOrderRefund('branch_owner')).toBe(false);
    expect(canReleaseOrderRefund('branch_staff')).toBe(false);
    expect(canReleaseOrderRefund('regional_manager')).toBe(false);
    expect(canReleaseOrderRefund(undefined)).toBe(false);
  });
});

describe('stale sessions fail closed', () => {
  const branchOwner = { role: 'branch_owner' };

  it('detects offline-grace and profile-without-firebase-user sessions', () => {
    expect(
      isStalePrivilegedSession({ user: branchOwner, firebaseUser: {}, offlineNotice: 'Offline' }),
    ).toBe(true);
    expect(isStalePrivilegedSession({ user: branchOwner, firebaseUser: null })).toBe(true);
    expect(isStalePrivilegedSession({ user: { role: 'brand_owner' }, firebaseUser: {} })).toBe(false);
    expect(isStalePrivilegedSession({ user: null })).toBe(false);
    expect(isStalePrivilegedSession(undefined)).toBe(false);
  });

  it('denies cancel/refund for a stale session even for a privileged role', () => {
    const stale = {
      user: { role: 'brand_owner' },
      firebaseUser: null,
      offlineNotice: 'Offline — showing your last verified session.',
    };
    expect(canCancelOrder('brand_owner', stale)).toBe(false);
    expect(canReleaseOrderRefund('brand_owner', stale)).toBe(false);
    const fresh = { user: { role: 'brand_owner' }, firebaseUser: { uid: 'u1' } };
    expect(canCancelOrder('brand_owner', fresh)).toBe(true);
  });

  it('forces sign-out and wipes outlet/order state for a stale session', async () => {
    window.localStorage.setItem('burgonomics-partner-app-storage', '{"state":{"selectedBranchId":"b1"}}');
    window.localStorage.setItem('kds-pending-bumps:v1', '[]');
    window.localStorage.setItem('burgonomics.petpooja.outbox.v1', '[{"orderId":"ord_1"}]');
    window.localStorage.setItem(
      'burgonomics.partner.posSyncPending.branch_1',
      '[{"productId":"prod_1"}]',
    );
    window.localStorage.setItem('burg.partner.auth.cachedProfile', '{}');
    const signOut = vi.fn().mockResolvedValue(undefined);

    const forced = await failClosedStaleSession(
      { user: branchOwner, firebaseUser: {}, offlineNotice: 'Offline' },
      signOut,
    );

    expect(forced).toBe(true);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(appStoreSetState).toHaveBeenCalledWith({
      selectedBranchId: null,
      selectedCity: 'all',
    });
    expect(window.localStorage.getItem('burg.partner.auth.cachedProfile')).toBeNull();
    expect(window.localStorage.getItem('kds-pending-bumps:v1')).toBeNull();
    expect(window.localStorage.getItem('burgonomics.petpooja.outbox.v1')).toBeNull();
    expect(
      window.localStorage.getItem('burgonomics.partner.posSyncPending.branch_1'),
    ).toBeNull();
  });
});

describe('clearSessionScopedState', () => {
  it('clears outlet selection and cached order/profile storage', async () => {
    window.localStorage.setItem('burgonomics-partner-app-storage', '{"state":{"selectedBranchId":"b9"}}');
    window.localStorage.setItem('kds-checklist:v1', '{}');
    window.localStorage.setItem('burgonomics.petpooja.outbox.v1', '[{"orderId":"ord_9"}]');
    window.localStorage.setItem(
      'burgonomics.partner.posSyncPending.branch_9',
      '[{"productId":"prod_9"}]',
    );
    window.localStorage.setItem('burg.partner.auth.cachedProfile', '{}');

    await clearSessionScopedState();

    expect(appStoreSetState).toHaveBeenCalledWith({
      selectedBranchId: null,
      selectedCity: 'all',
    });
    expect(window.localStorage.getItem('burg.partner.auth.cachedProfile')).toBeNull();
    expect(window.localStorage.getItem('kds-checklist:v1')).toBeNull();
    expect(window.localStorage.getItem('burgonomics.petpooja.outbox.v1')).toBeNull();
    expect(
      window.localStorage.getItem('burgonomics.partner.posSyncPending.branch_9'),
    ).toBeNull();
  });

  it('runs registered in-memory storage resetters during session teardown', async () => {
    const reset = vi.fn();
    const unregister = registerUserDataResetter(reset);
    try {
      await clearSessionScopedState();
      expect(reset).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });
});
