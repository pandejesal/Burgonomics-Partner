import { describe, it, expect } from 'vitest';
import {
  isDispatchedDeliveryOrder,
  orderMatchesDeliverySearch,
  orderMatchesDeliveryTab,
} from './DeliveryQueuePage';
import type { Order } from '@/types';

function makeOrder(overrides: Record<string, unknown> = {}): Order {
  return {
    id: 'ord_abcdef123456',
    branchId: 'demo',
    orderType: 'delivery',
    status: 'ready',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    customerName: 'Asha Verma',
    customerPhone: '+91 98765-43210',
    ...overrides,
  } as Order;
}

describe('DeliveryQueuePage search (fresh hunt)', () => {
  it('matches a phone by digits regardless of +91, spaces, and dashes', () => {
    const order = makeOrder();
    expect(orderMatchesDeliverySearch(order, '9876543210')).toBe(true);
    expect(orderMatchesDeliverySearch(order, '98765 43210')).toBe(true);
    expect(orderMatchesDeliverySearch(order, '+91-98765')).toBe(true);
    expect(orderMatchesDeliverySearch(order, '11111')).toBe(false);
  });

  it('still matches code, customer, rider, and empty query', () => {
    const order = makeOrder({ riderName: 'Vikram Rathore', shortCode: 'BG-77XYZ1' });
    expect(orderMatchesDeliverySearch(order, 'bg-77xyz1')).toBe(true);
    expect(orderMatchesDeliverySearch(order, 'asha')).toBe(true);
    expect(orderMatchesDeliverySearch(order, 'vikram')).toBe(true);
    expect(orderMatchesDeliverySearch(order, '  ')).toBe(true);
    expect(orderMatchesDeliverySearch(order, 'nobody')).toBe(false);
  });
});

describe('DeliveryQueuePage released booking (fresh hunt)', () => {
  it('does not bucket a released booking as in-transit', () => {
    const order = makeOrder({
      deliveryStatus: 'dispatched',
      dispatchProvider: 'borzo',
      borzoOrderId: 'bz_123',
      dispatchProviderCancel: 'manual-required',
    });
    expect(isDispatchedDeliveryOrder(order)).toBe(false);
    expect(orderMatchesDeliveryTab(order, 'in_transit')).toBe(false);
    expect(orderMatchesDeliveryTab(order, 'unassigned')).toBe(true);
  });

  it('still buckets a live dispatched booking as in-transit', () => {
    const order = makeOrder({
      deliveryStatus: 'dispatched',
      dispatchProvider: 'borzo',
      borzoOrderId: 'bz_123',
    });
    expect(isDispatchedDeliveryOrder(order)).toBe(true);
    expect(orderMatchesDeliveryTab(order, 'in_transit')).toBe(true);
  });
});
