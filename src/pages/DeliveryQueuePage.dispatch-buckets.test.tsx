import { describe, it, expect } from 'vitest';
import {
  isDispatchedDeliveryOrder,
  orderMatchesDeliveryTab,
  orderNeedsCourierRebook,
} from './DeliveryQueuePage';
import type { Order } from '@/types';

function makeOrder(overrides: Record<string, unknown> = {}): Order {
  return {
    id: 'ord_1',
    branchId: 'demo',
    orderType: 'delivery',
    status: 'ready',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    ...overrides,
  } as Order;
}

describe('DeliveryQueuePage dispatch bucketing (rebook / stale rider)', () => {
  it('treats a rider_cancelled order as needing rebook, not in-transit, even with a stale riderName', () => {
    const order = makeOrder({
      status: 'out_for_delivery',
      riderName: 'Stale Rider',
      deliveryStatus: 'rider_cancelled',
    });
    expect(orderNeedsCourierRebook(order)).toBe(true);
    expect(isDispatchedDeliveryOrder(order)).toBe(false);
    expect(orderMatchesDeliveryTab(order, 'unassigned')).toBe(true);
    expect(orderMatchesDeliveryTab(order, 'in_transit')).toBe(false);
  });

  it('reads the nested delivery.status for no_riders_available', () => {
    const order = makeOrder({
      status: 'out_for_delivery',
      riderName: 'Stale Rider',
      delivery: { status: 'no_riders_available' },
    });
    expect(orderNeedsCourierRebook(order)).toBe(true);
    expect(isDispatchedDeliveryOrder(order)).toBe(false);
    expect(orderMatchesDeliveryTab(order, 'unassigned')).toBe(true);
  });

  it('treats the needsRebook flag alone as unassigned', () => {
    const order = makeOrder({ status: 'out_for_delivery', needsRebook: true });
    expect(orderNeedsCourierRebook(order)).toBe(true);
    expect(isDispatchedDeliveryOrder(order)).toBe(false);
  });

  it('does not count a bare riderName on a ready order as dispatched (no booking evidence)', () => {
    const order = makeOrder({ status: 'ready', riderName: 'Name Only' });
    expect(isDispatchedDeliveryOrder(order)).toBe(false);
    expect(orderMatchesDeliveryTab(order, 'ready')).toBe(true);
    expect(orderMatchesDeliveryTab(order, 'unassigned')).toBe(true);
    expect(orderMatchesDeliveryTab(order, 'in_transit')).toBe(false);
  });

  it('counts driver_allocated and live provider bookings as dispatched', () => {
    expect(
      isDispatchedDeliveryOrder(makeOrder({ deliveryStatus: 'driver_allocated', riderName: 'Vikram' })),
    ).toBe(true);
    expect(
      isDispatchedDeliveryOrder(
        makeOrder({
          status: 'ready',
          deliveryStatus: 'dispatched',
          dispatchProvider: 'borzo',
          borzoOrderId: 'bz_123',
        }),
      ),
    ).toBe(true);
    expect(
      isDispatchedDeliveryOrder(
        makeOrder({ dispatchType: 'manual_branch_terminal', deliveryStatus: 'dispatched' }),
      ),
    ).toBe(true);
  });

  it('preserves plain out_for_delivery and plain ready bucketing', () => {
    expect(isDispatchedDeliveryOrder(makeOrder({ status: 'out_for_delivery' }))).toBe(true);
    const ready = makeOrder({ status: 'ready' });
    expect(isDispatchedDeliveryOrder(ready)).toBe(false);
    expect(orderMatchesDeliveryTab(ready, 'ready')).toBe(true);
    expect(orderMatchesDeliveryTab(ready, 'all')).toBe(true);
  });

  it('never counts delivered/cancelled orders as dispatched', () => {
    expect(isDispatchedDeliveryOrder(makeOrder({ status: 'delivered' }))).toBe(false);
    expect(isDispatchedDeliveryOrder(makeOrder({ status: 'cancelled' }))).toBe(false);
  });
});
