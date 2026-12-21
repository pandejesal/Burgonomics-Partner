import { describe, expect, it } from 'vitest';
import { isStaleOrderConflict } from './orderConflict';

/**
 * A 409 is not proof of a stale-terminal race: the bump route answers 409 for
 * deliberate refusals too (DISPATCH_RIDER_REQUIRED, DELIVERY_OTP_REQUIRED,
 * ORDER_NOT_PAID, DISPATCH_CANCEL_UNCONFIRMED). Only a stale/conflict-shaped
 * rejection may be reported as "another terminal moved this order".
 */
describe('isStaleOrderConflict', () => {
  it('keeps the stale-terminal race for an explicit STALE_ORDER_STATUS 409', () => {
    expect(
      isStaleOrderConflict(
        Object.assign(new Error('Order o moved to READY since the screen loaded; refresh before acting'), {
          status: 409,
          code: 'STALE_ORDER_STATUS',
        }),
      ),
    ).toBe(true);
  });

  it('keeps a terminal ORDER_STATUS_CONFLICT 409 as stale', () => {
    expect(
      isStaleOrderConflict(
        Object.assign(new Error('Order o is already COMPLETED; status can no longer be changed'), {
          status: 409,
          code: 'ORDER_STATUS_CONFLICT',
        }),
      ),
    ).toBe(true);
  });

  it('does not hide a DISPATCH_RIDER_REQUIRED 409 as a race', () => {
    expect(
      isStaleOrderConflict(
        Object.assign(new Error('No rider is assigned to this delivery yet'), {
          status: 409,
          code: 'DISPATCH_RIDER_REQUIRED',
        }),
      ),
    ).toBe(false);
  });

  it('does not hide a DELIVERY_OTP_REQUIRED 409 as a race', () => {
    expect(
      isStaleOrderConflict(
        Object.assign(new Error('Delivery orders are completed by the handover OTP'), {
          status: 409,
          code: 'DELIVERY_OTP_REQUIRED',
        }),
      ),
    ).toBe(false);
  });

  it('does not hide an order-paid refusal or an unconfirmed dispatch cancel', () => {
    expect(
      isStaleOrderConflict(
        Object.assign(new Error('Walk-in UPI payment is pending'), {
          status: 409,
          code: 'ORDER_NOT_PAID',
        }),
      ),
    ).toBe(false);
    expect(
      isStaleOrderConflict(
        Object.assign(new Error('Booking was released locally but not confirmed cancelled'), {
          statusCode: 409,
          code: 'DISPATCH_CANCEL_UNCONFIRMED',
        }),
      ),
    ).toBe(false);
  });

  it('still recognises a message-only stale rejection', () => {
    expect(isStaleOrderConflict(new Error('Precondition Failed'))).toBe(true);
    expect(isStaleOrderConflict(new Error('Order already moved by another terminal'))).toBe(true);
    expect(isStaleOrderConflict(new Error('STATUS_CONFLICT: expected_status mismatch'))).toBe(true);
  });

  it('keeps the historical reading of a bare untyped 409', () => {
    // Nothing typed disproves a race; this is the shape the old callers tested.
    expect(isStaleOrderConflict({ status: 409 })).toBe(true);
  });

  it('does not treat a 409 carrying an unrelated message as a race', () => {
    expect(
      isStaleOrderConflict({ status: 409, message: 'Walk-in UPI payment is pending' }),
    ).toBe(false);
  });

  it('rejects non-conflict failures', () => {
    expect(isStaleOrderConflict(new Error('network down'))).toBe(false);
    expect(isStaleOrderConflict(null)).toBe(false);
    expect(isStaleOrderConflict(undefined)).toBe(false);
  });
});
