import { describe, expect, it } from 'vitest';
import {
  canCancelOrder,
  canWriteOrderStatus,
  ORDER_STATUS_WRITE_ROLES,
} from './orderCancelRoles';

/**
 * The OMS may only OFFER what the server bump route admits. regional_manager
 * and support are read-only for order writes: the buttons used to dial a
 * guaranteed 403.
 */
describe('order-status write capability', () => {
  it('mirrors the server bump-status role set', () => {
    expect([...ORDER_STATUS_WRITE_ROLES].sort()).toEqual(
      ['branch_owner', 'branch_staff', 'brand_owner', 'developer'].sort(),
    );
  });

  it('grants the roles the server admits', () => {
    for (const role of ['brand_owner', 'developer', 'branch_owner', 'branch_staff']) {
      expect(canWriteOrderStatus(role)).toBe(true);
      expect(canCancelOrder(role)).toBe(true);
    }
  });

  it('denies admitted-but-read-only roles', () => {
    // Both can open the Control Room; neither may write order status.
    expect(canWriteOrderStatus('regional_manager')).toBe(false);
    expect(canWriteOrderStatus('support')).toBe(false);
  });

  it('fails closed for absent or unknown roles', () => {
    expect(canWriteOrderStatus(null)).toBe(false);
    expect(canWriteOrderStatus(undefined)).toBe(false);
    expect(canWriteOrderStatus('')).toBe(false);
    expect(canWriteOrderStatus('superadmin')).toBe(false);
  });

  it('denies an otherwise privileged role on a stale session', () => {
    expect(
      canWriteOrderStatus('brand_owner', { user: { role: 'brand_owner' }, firebaseUser: null }),
    ).toBe(false);
    expect(
      canWriteOrderStatus('brand_owner', {
        user: { role: 'brand_owner' },
        firebaseUser: {},
        offlineNotice: 'offline grace',
      }),
    ).toBe(false);
    expect(
      canWriteOrderStatus('brand_owner', { user: { role: 'brand_owner' }, firebaseUser: {} }),
    ).toBe(true);
  });
});
