import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/**
 * Item 11 (LIVE FINDING). At Ready, the partner order page offered
 * "ADVANCE TO DISPATCHED" on a delivery order with NO courier booking and NO
 * in-house rider. Pressing it really moved an order to OUT_FOR_DELIVERY and the
 * Delivery Queue then claimed "With assigned courier" while nothing was booked
 * — the customer was told the food was on the way with no rider.
 *
 * Server side is done (backend 15e839c): bumpStatus refuses that transition
 * with 409 DISPATCH_RIDER_REQUIRED. The client must not offer it and must
 * surface that code if it arrives anyway.
 *
 * Fields are the ones the server writes (orderStatus.ts hasLiveCourierBooking /
 * hasInHouseRider / isParkedForDispatchDecision).
 */
import {
  canAdvanceToDispatched,
  hasAssignedRider,
  hasBlockingRiderForCancel,
  hasLiveCourierBooking,
  isParkedForDispatchDecision,
} from '../src/features/delivery/riderEvidence';
import { OrderStatusStepper } from '../src/features/orders/components/OrderStatusStepper';

/** A delivery order sitting at Ready with nothing assigned. */
function readyDeliveryOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ord_11_ready',
    customerId: 'cust_1',
    customerName: 'Aarav',
    customerPhone: '+919876543210',
    branchId: 'branch_surat_01',
    items: [],
    subtotal: 400,
    tax: 20,
    deliveryFee: 30,
    total: 450,
    orderType: 'delivery',
    status: 'ready',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    // The real "nothing assigned" shape: no booking, no rider, no park.
    deliveryStatus: 'ready',
    createdAt: { seconds: 1762099000 },
    updatedAt: { seconds: 1762100000 },
    ...overrides,
  } as any;
}

function renderStepper(order: any, isSubmitting = false) {
  return renderToStaticMarkup(
    <OrderStatusStepper
      currentStatus={order.status}
      orderType={order.orderType}
      isSubmitting={isSubmitting}
      onUpdateStatus={vi.fn()}
      order={order}
    />
  );
}

describe('a delivery order at Ready with no rider is not "advanceable" to dispatched', () => {
  it('accepts none of the non-evidence shapes', () => {
    const noEvidence = [
      {},
      { deliveryStatus: 'ready' },
      // A riderName alone is not evidence — webhooks leave stale names.
      { riderName: 'Ravi' },
      { riderPhone: '+919000000000' },
      // A provider name with no bound booking id is not a booking.
      { dispatchProvider: 'borzo', deliveryStatus: 'ready' },
      // A bound id without an active state or a provider is not a booking.
      { borzoOrderId: 'BZ-1', deliveryStatus: 'ready' },
    ];
    for (const shape of noEvidence) {
      expect(hasLiveCourierBooking(shape)).toBe(false);
      expect(hasAssignedRider(shape)).toBe(false);
      expect(canAdvanceToDispatched(readyDeliveryOrder(shape))).toBe(false);
    }
  });

  it('accepts a live courier booking and an in-house assignment', () => {
    expect(
      canAdvanceToDispatched(
        readyDeliveryOrder({ dispatchProvider: 'borzo', borzoOrderId: 'BZ-9', deliveryStatus: 'dispatched' })
      )
    ).toBe(true);
    expect(
      canAdvanceToDispatched(
        readyDeliveryOrder({
          dispatchProvider: 'shadowfax',
          shadowfaxOrderId: 'SF-9',
          dispatchStatus: 'dispatched',
        })
      )
    ).toBe(true);
    // /orders/manualDispatch writes exactly this.
    expect(
      canAdvanceToDispatched(
        readyDeliveryOrder({ dispatchType: 'manual_branch_terminal', deliveryStatus: 'dispatched' })
      )
    ).toBe(true);
  });

  it('does not treat a parked order as a rider (server tolerates the park, handover still needs one)', () => {
    // The server's rider guard deliberately lets parked orders through so a
    // KDS ticket is not dead-ended. The partner handover control must not: a
    // park is a dispatch decision, not somebody carrying the food.
    const parkedShapes = [
      { needsRebook: true },
      { deliveryStatus: 'rider_cancelled' },
      { deliveryStatus: 'needs_review' },
      { dispatchStatus: 'dispatch_failed' },
      { dispatchStatus: 'manual_pending' },
    ];
    for (const shape of parkedShapes) {
      expect(isParkedForDispatchDecision(shape)).toBe(true);
      expect(hasAssignedRider(readyDeliveryOrder(shape))).toBe(false);
      expect(canAdvanceToDispatched(readyDeliveryOrder(shape))).toBe(false);
    }

    // A stale courier binding retained on a parked order is not a live rider:
    // the server's hasOwnedLiveBooking excludes the same shapes, so the
    // handover control must not send the customer a rider who was cancelled or
    // whose booking is waiting for review.
    const staleBinding = {
      dispatchProvider: 'borzo',
      borzoOrderId: 'BZ-9',
      dispatchStatus: 'dispatched',
      deliveryStatus: 'dispatched',
    };
    for (const shape of [
      { ...staleBinding, needsRebook: true },
      { ...staleBinding, deliveryStatus: 'needs_review' },
    ]) {
      expect(hasLiveCourierBooking(readyDeliveryOrder(shape))).toBe(false);
      expect(hasAssignedRider(readyDeliveryOrder(shape))).toBe(false);
      expect(canAdvanceToDispatched(readyDeliveryOrder(shape))).toBe(false);
    }

    // An explicit in-house rider is still a real assignment.
    expect(
      canAdvanceToDispatched(
        readyDeliveryOrder({
          needsRebook: true,
          dispatchType: 'manual_branch_terminal',
          deliveryStatus: 'dispatched',
        })
      )
    ).toBe(true);
  });

  it('hides the advance control for a parked order', () => {
    const html = renderStepper(
      readyDeliveryOrder({ needsRebook: true, deliveryStatus: 'rider_cancelled' })
    );
    expect(html).not.toMatch(/Advance to Dispatched/i);
    expect(html).toContain('Book a courier from the Delivery Queue');
  });

  it('does not count a released or still-unconfirmed cancellation as a rider', () => {
    expect(
      hasLiveCourierBooking({
        dispatchProvider: 'borzo',
        borzoOrderId: 'BZ-1',
        deliveryStatus: 'dispatched',
        dispatchProviderCancel: 'manual-required',
      })
    ).toBe(false);
    expect(
      hasLiveCourierBooking({
        dispatchProvider: 'borzo',
        borzoOrderId: 'BZ-1',
        deliveryStatus: 'dispatched',
        dispatchPendingCancel: {
          provider: 'borzo',
          providerOrderId: 'BZ-1',
          state: 'manual_required',
          reason: 'staff_cancelled',
          requestedBy: 'Ops',
          attempts: 0,
          lastError: null,
          staffActionRequired: 'cancel it',
        },
      })
    ).toBe(false);
  });

  it('does not gate takeaway or dine-in orders (they have no courier)', () => {
    for (const orderType of ['takeaway', 'dinein'] as const) {
      expect(canAdvanceToDispatched(readyDeliveryOrder({ orderType }))).toBe(true);
    }
  });

  it('blocks cancel for a live in-house rider even when a park flag lingers, but not for parked courier ids', () => {
    expect(
      hasBlockingRiderForCancel({
        dispatchType: 'manual_branch_terminal',
        deliveryStatus: 'in_transit',
        dispatchStatus: 'manual_pending',
        needsRebook: true,
      })
    ).toBe(true);
    expect(
      hasBlockingRiderForCancel({
        deliveryStatus: 'rider_cancelled',
        needsRebook: true,
        dispatchOrderId: 'P-DEAD-1',
        borzoOrderId: 'P-DEAD-1',
      })
    ).toBe(false);
    expect(hasBlockingRiderForCancel({ deliveryStatus: 'dispatched' })).toBe(true);
    expect(hasBlockingRiderForCancel(null)).toBe(false);
  });

  it('hides the advance control and says what to do instead', () => {
    const html = renderStepper(readyDeliveryOrder());

    expect(html).not.toMatch(/Advance to Dispatched/i);
    expect(html).toContain('Book a courier from the Delivery Queue');
    // The step icons themselves still render — only the handover action goes.
    expect(html).toContain('Order Status Progression');
  });

  it('shows the advance control once a rider really exists', () => {
    const html = renderStepper(
      readyDeliveryOrder({ dispatchProvider: 'borzo', borzoOrderId: 'BZ-9', deliveryStatus: 'dispatched' })
    );

    expect(html).toMatch(/Advance to Dispatched/i);
    expect(html).not.toContain('Book a courier from the Delivery Queue');
  });

  it('still gates the control for takeaway/dine-in orders', () => {
    for (const orderType of ['takeaway', 'dinein'] as const) {
      const html = renderStepper(readyDeliveryOrder({ orderType, status: 'ready' }));
      expect(html).not.toContain('Book a courier from the Delivery Queue');
    }
  });
});
