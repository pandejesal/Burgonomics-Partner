import { orderPaymentChannel } from '@/utils/analyticsMath';
import type { Order } from '@/types';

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

  if (orderPaymentChannel(order) === 'unpaid' && order.paymentStatus !== 'completed') {
    return false;
  }

  const status = String(order.status || '').toLowerCase();
  return ACTIVE_DELIVERY_STATUSES.has(status);
}
