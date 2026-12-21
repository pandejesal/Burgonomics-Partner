import { describe, expect, it } from 'vitest';
import { isActiveDeliveryOrder, isDispatchQuoteExpired } from './dispatchability';
import type { Order } from '@/types';

function order(overrides: Partial<Order> & Record<string, unknown> = {}): Order {
  return {
    id: 'ord_1',
    branchId: 'demo',
    orderType: 'delivery',
    status: 'ready',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    ...overrides,
  } as unknown as Order;
}

describe('isActiveDeliveryOrder', () => {
  it('keeps a paid online delivery order', () => {
    expect(isActiveDeliveryOrder(order({ paymentChannel: 'razorpay' }))).toBe(true);
  });

  it('keeps a paid online order even before the channel stamp exists', () => {
    expect(isActiveDeliveryOrder(order({ paymentStatus: 'completed' }))).toBe(true);
  });

  it('drops an online order whose payment never completed', () => {
    // The exact shape the checkout creates before Razorpay confirms: online
    // tender, payment pending, order already readable by the partner client.
    expect(
      isActiveDeliveryOrder(order({ paymentStatus: 'pending', paymentChannel: undefined })),
    ).toBe(false);
  });

  it('drops a failed online payment', () => {
    expect(isActiveDeliveryOrder(order({ paymentStatus: 'failed' }))).toBe(false);
  });

  it('keeps a cash-on-delivery order while its payment is pending', () => {
    expect(
      isActiveDeliveryOrder(
        order({
          paymentMethod: 'cod',
          paymentStatus: 'pending',
          paymentChannel: 'cash',
        }),
      ),
    ).toBe(true);
  });

  it('rejects another branch and non-delivery orders', () => {
    expect(isActiveDeliveryOrder(order({ branchId: 'other' }), 'demo')).toBe(false);
    expect(
      isActiveDeliveryOrder(order({ orderType: 'takeaway', branchId: 'demo' }), 'demo'),
    ).toBe(false);
  });

  it('rejects terminal statuses', () => {
    expect(isActiveDeliveryOrder(order({ status: 'cancelled' }))).toBe(false);
    expect(isActiveDeliveryOrder(order({ status: 'delivered' }))).toBe(false);
  });

  it('keeps a terminal order while a courier cancellation is unconfirmed', () => {
    // The confirm-cancel control lives on the queue card: a blocking cleanup
    // record must keep the row visible even after the order went cancelled.
    expect(
      isActiveDeliveryOrder(
        order({ status: 'cancelled', dispatchPendingCancel: { state: 'manual_required' } }),
      ),
    ).toBe(true);
    expect(
      isActiveDeliveryOrder(
        order({ status: 'cancelled', dispatchPendingCancel: { state: 'confirmed' } }),
      ),
    ).toBe(false);
  });
});

describe('isDispatchQuoteExpired', () => {
  const now = 1_700_000_000_000;

  it('keeps a serviceable quote only while expiresAt is in the future', () => {
    expect(isDispatchQuoteExpired({ serviceable: true, expiresAt: now + 1 }, now)).toBe(false);
    expect(isDispatchQuoteExpired({ serviceable: true, expiresAt: now }, now)).toBe(true);
    expect(isDispatchQuoteExpired({ serviceable: true, expiresAt: now - 1 }, now)).toBe(true);
  });

  it('fails closed for a serviceable quote with no expiry', () => {
    expect(isDispatchQuoteExpired({ serviceable: true }, now)).toBe(true);
  });

  it('expires an out-of-zone cached answer after a minute', () => {
    expect(isDispatchQuoteExpired({ serviceable: false, quotedAt: now - 30_000 }, now)).toBe(false);
    expect(isDispatchQuoteExpired({ serviceable: false, quotedAt: now - 60_000 }, now)).toBe(true);
    expect(isDispatchQuoteExpired({ serviceable: false }, now)).toBe(true);
  });

  it('does not call a missing quote expired', () => {
    expect(isDispatchQuoteExpired(undefined, now)).toBe(false);
    expect(isDispatchQuoteExpired(null, now)).toBe(false);
  });
});
