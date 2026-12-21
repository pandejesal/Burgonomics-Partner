import type { Order } from '@/types';
import { isDispatchCancelBlocking } from '@/features/delivery/dispatchPendingCancel';

/**
 * "Is a rider actually going to this delivery?" — the client mirror of the
 * server's rider guard.
 *
 * LIVE FINDING (item 11): the partner order page offered "ADVANCE TO
 * DISPATCHED" at Ready on a delivery order with no courier booking and no
 * in-house rider. Pressing it moved the order to OUT_FOR_DELIVERY and the
 * Delivery Queue then said "With assigned courier" — the customer was told
 * their food was on the way with nobody coming.
 *
 * The server now refuses that transition with 409 DISPATCH_RIDER_REQUIRED
 * (backend 15e839c, functions/src/modules/orders/orderStatus.ts
 * assertRiderForOutForDelivery). This module repeats that evidence test on the
 * client so the control is hidden instead of dialling a guaranteed 409, and so
 * the queue cannot claim a courier that does not exist.
 *
 * Evidence accepted (the server's rider list, reading the same stored fields):
 *   - a live carrier booking: an active deliveryStatus, or dispatchStatus
 *     'dispatched' with a bound provider id, plus a provider + bound provider
 *     order id, and NOT released/staff-cancelled;
 *   - an in-house assignment: dispatchType 'manual_branch_terminal' with an
 *     active deliveryStatus (what /orders/manualDispatch writes).
 *
 * A PARKED order (needsRebook, needs_review, rider_cancelled, dispatch_failed,
 * manual_pending) is NOT evidence. The server's guard deliberately lets it
 * through so a parked KDS ticket is not dead-ended (functions orderStatus.ts
 * isParkedForDispatchDecision), but that is permission to keep working the
 * order, not proof somebody will carry it. Counting the park as a rider here
 * re-opened the exact lie the guard exists to stop: the partner page offered
 * "Advance to Dispatched" and the customer was told the food was on the way
 * with nobody coming. Parked orders must be rebooked or given a rider first.
 *
 * Fail-closed: anything absent is "no rider". A riderName alone is NOT
 * evidence — provider webhooks and stale docs leave names behind.
 */

const ACTIVE_DELIVERY_STATUSES = ['dispatched', 'in_transit', 'driver_allocated'];

function providerOrderIdOf(order: Record<string, any> | null | undefined): string | null {
  if (!order) return null;
  const id =
    order.dispatchOrderId ?? order.porterOrderId ?? order.borzoOrderId ?? order.shadowfaxOrderId;
  return typeof id === 'string' && id.trim() ? id.trim() : typeof id === 'number' ? String(id) : null;
}

/** True when the order presents a live carrier booking (any provider). */
export function hasLiveCourierBooking(order: Order | Record<string, any> | null | undefined): boolean {
  const o = order as Record<string, any> | null | undefined;
  if (!o) return false;
  const deliveryStatus = String(o.deliveryStatus || '');
  const active = ACTIVE_DELIVERY_STATUSES.includes(deliveryStatus);
  const boundProviderId = providerOrderIdOf(o) !== null;
  const provider = typeof o.dispatchProvider === 'string' && o.dispatchProvider ? o.dispatchProvider : null;
  const settled = o.dispatchStatus === 'dispatched' && boundProviderId;
  // A released/staff-cancelled booking no longer owns the order.
  if (o.dispatchProviderCancel === 'manual-required') return false;
  // An unconfirmed remote cancellation means the old rider may STILL be live,
  // but it is not a booking we may dispatch on — the server refuses a
  // replacement too, so this is not "a rider is assigned".
  if (isDispatchCancelBlocking(o)) return false;
  // A parked order (rebook / review / failed / manual pending) is a command
  // to replace or inspect the booking, never proof a rider is coming. The
  // server's hasOwnedLiveBooking excludes the same needs_rebook/needs_review
  // shapes; mirror that here even when a stale binding is still retained.
  if (o.needsRebook === true || o.deliveryStatus === 'needs_review') return false;
  if (!(active || settled) && !(boundProviderId && provider)) return false;
  return boundProviderId && (active || settled || !!provider);
}

/** True while an in-house rider owns the order (the /orders/manualDispatch shape). */
export function hasInHouseRider(order: Order | Record<string, any> | null | undefined): boolean {
  const o = order as Record<string, any> | null | undefined;
  if (!o) return false;
  return (
    o.dispatchType === 'manual_branch_terminal' &&
    ACTIVE_DELIVERY_STATUSES.includes(String(o.deliveryStatus || ''))
  );
}

/** True when the order is parked for a staff dispatch decision. */
export function isParkedForDispatchDecision(
  order: Order | Record<string, any> | null | undefined
): boolean {
  const o = order as Record<string, any> | null | undefined;
  if (!o) return false;
  return (
    o.needsRebook === true ||
    o.deliveryStatus === 'needs_review' ||
    o.deliveryStatus === 'rider_cancelled' ||
    o.dispatchStatus === 'dispatch_failed' ||
    o.dispatchStatus === 'manual_pending'
  );
}

/**
 * True when cancelling the order must wait for the Delivery Queue: a live
 * courier booking or an explicit in-house rider still owns fulfillment.
 *
 * A parked/dead dispatch keeps stale provider ids for reconciliation and must
 * not block cancellation, but an in-house rider (manual_branch_terminal with
 * an active deliveryStatus) stays a live assignment even when a park flag like
 * manual_pending/dispatch_failed lingers alongside it.
 */
export function hasBlockingRiderForCancel(
  order: Order | Record<string, any> | null | undefined
): boolean {
  const o = order as Record<string, any> | null | undefined;
  if (!o) return false;
  if (hasInHouseRider(o)) return true;
  if (isParkedForDispatchDecision(o)) return false;
  return (
    o.hasLiveCourierBooking === true ||
    hasLiveCourierBooking(o) ||
    o.deliveryStatus === 'dispatched' ||
    o.deliveryStatus === 'in_transit' ||
    Boolean(o.porterOrderId || o.borzoOrderId || o.shadowfaxOrderId || o.dispatchOrderId)
  );
}

/** True when a real rider (courier booking or in-house) is assigned. */
export function hasAssignedRider(order: Order | Record<string, any> | null | undefined): boolean {
  return hasLiveCourierBooking(order) || hasInHouseRider(order);
}

/** True only for a real courier booking (not an in-house rider). */
export function hasCourierBooking(order: Order | Record<string, any> | null | undefined): boolean {
  return hasLiveCourierBooking(order);
}

/**
 * May this order be marked out for delivery right now?
 *
 * Delivery orders need a REAL rider (a live courier booking or an in-house
 * assignment); takeaway/dine-in have no courier and are never gated. A parked
 * order is not a rider: the server tolerates the park so the KDS keeps moving,
 * but the handover control must not claim a rider who does not exist.
 */
export function canAdvanceToDispatched(
  order: Order | Record<string, any> | null | undefined
): boolean {
  const o = order as Record<string, any> | null | undefined;
  if (!o) return false;
  const fulfillment = String(o.orderType ?? o.fulfillment ?? 'delivery');
  if (fulfillment !== 'delivery' && fulfillment !== 'deliver') return true;
  if (isParkedForDispatchDecision(o) && !hasInHouseRider(o)) return false;
  return hasAssignedRider(o);
}

/** Copy telling the operator what to do instead of advancing. */
export const NO_RIDER_DISPATCH_COPY =
  'No courier is assigned yet. Book a courier from the Delivery Queue before marking this order dispatched - otherwise the customer is told the food is on the way with nobody coming.';
