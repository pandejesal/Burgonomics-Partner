import { orderPaymentChannel } from '@/utils/analyticsMath';
import type { Order } from '@/types';
import type { DispatchQuoteResult } from '@/services/partnerFunctionsApi';
import { isDispatchCancelBlocking } from '@/features/delivery/dispatchPendingCancel';

const ACTIVE_DELIVERY_STATUSES = new Set([
  'ready',
  'preparing',
  'out_for_delivery',
  'pending',
  'placed',
  'accepted',
]);

/**
 * Whether an order belongs on the delivery dispatch board.
 *
 * The board is the staff queue that spends courier money and tells the kitchen
 * an order is real, so it must agree with the KDS makeline: an online order
 * whose payment never completed is not in the kitchen and cannot be booked.
 * Before this gate the unpaid order still rendered as "Ready for dispatch"
 * while the customer app correctly said the kitchen had not received it.
 * Cash orders keep their pending payment status — that is how COD works.
 */
export function isActiveDeliveryOrder(
  order: Order,
  selectedBranchId?: string | null,
): boolean {
  if (selectedBranchId && order.branchId !== selectedBranchId) return false;

  const fulfillment = (order as any).fulfillment || order.orderType;
  if (fulfillment !== 'delivery') return false;

  // Cleanup override: a released booking whose REMOTE cancellation is
  // unproven (dispatchPendingCancel pending/manual_required/dead_lettered)
  // keeps the order on the board even after its own status went terminal.
  // The only "Confirm dashboard cancellation" control lives on this queue's
  // card, so hiding the row stranded a rider who may still be live. Fully
  // closed orders carry no blocking record and stay filtered as before.
  if (isDispatchCancelBlocking(order)) return true;

  if (orderPaymentChannel(order) === 'unpaid' && order.paymentStatus !== 'completed') {
    return false;
  }

  const status = String(order.status || '').toLowerCase();
  return ACTIVE_DELIVERY_STATUSES.has(status);
}

/** Cached lifetime of an out-of-zone ("not serviceable") quote answer. */
export const UNSERVICEABLE_QUOTE_TTL_MS = 60_000;

/**
 * Whether a courier quote is too old to book at.
 *
 * A serviceable quote is a priced offer with a server `expiresAt`; once that
 * passes, the fare on screen is no longer the fare the provider will charge.
 * An out-of-zone answer is a 60s cached answer and carries no expiresAt.
 * A missing quote is NOT "expired": "no quote" has its own honest copy and the
 * booking dialog already says the fare is confirmed at booking.
 */
export function isDispatchQuoteExpired(
  quote: DispatchQuoteResult | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!quote) return false;
  if (quote.serviceable === false) {
    const quotedAt = typeof quote.quotedAt === 'number' ? quote.quotedAt : 0;
    return quotedAt + UNSERVICEABLE_QUOTE_TTL_MS <= now;
  }
  // Fail closed: a serviceable quote without a timestamp cannot prove it is
  // still valid, so it must be refreshed rather than booked.
  return typeof quote.expiresAt !== 'number' || quote.expiresAt <= now;
}
