import { describe, expect, it } from 'vitest';
import { isActiveDeliveryOrder } from './dispatchability';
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
});
