import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Bike,
  ShoppingBag,
  UtensilsCrossed,
  Printer,
  ChevronRight,
  Clock,
  Send,
  AlertCircle,
} from 'lucide-react';
import { OrderStatusBadge } from './OrderStatusBadge';
import { orderRef } from '../utils/orderRef';
import { orderPaymentChannel } from '@/utils/analyticsMath';
import { istTimeLabel } from '@/utils/istDay';
import type { Order } from '@/types';

interface OrderTableListProps {
  orders: Order[];
  onPrintKot?: (order: Order) => void;
  /**
   * Row-level KOT print shows the customer phone and address on paper. Roles
   * that may not export that data to CSV must not print it either.
   */
  canPrintKot?: boolean;
  /** Kept for export/caller compatibility; the table is read-only for paid
   * dispatch — staff act in the delivery queue (see the Dispatch link). */
  onDispatchPorter?: (orderId: string) => void;
  isLoading?: boolean;
  className?: string;
  onClearFilters?: () => void;
}

/**
 * UX audit 2026-11-26 #17: this table painted EVERY order in the feed (the
 * data layer caps at 100) inside one `overflow-x-auto` scroller with two
 * sticky columns. On the Android tablet that is the default surface after
 * login and the pinned columns tear during a diagonal drag. Render one page of
 * rows with an explicit "show more" so painted cost stays flat.
 */
export const ORDER_TABLE_PAGE_SIZE = 25;

/** Fulfillment channel pill, shared by the table row and the phone card. */
function FulfillmentBadge({ order }: { order: Order }) {
  if (order.orderType === 'delivery') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-orange-500/20 text-orange-400 font-bold text-[10px] uppercase">
        <Bike className="w-3 h-3" />
        <span>Delivery</span>
      </span>
    );
  }
  if (order.orderType === 'takeaway') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-bold text-[10px] uppercase">
        <ShoppingBag className="w-3 h-3" />
        <span>Takeaway</span>
      </span>
    );
  }
  if (order.orderType === 'dinein') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-400 font-bold text-[10px] uppercase">
        <UtensilsCrossed className="w-3 h-3" />
        <span>T-{order.tableNumber || '01'}</span>
      </span>
    );
  }
  return null;
}

/** Payment-stream pill, shared by the table row and the phone card. */
function PaymentBadge({ order }: { order: Order }) {
  const stream = orderPaymentChannel(order);
  const meta =
    stream === 'razorpay'
      ? { label: 'Razorpay', cls: 'bg-purple-500/20 text-purple-300 border-purple-500/40' }
      : stream === 'cash'
        ? { label: 'Cash', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' }
        : stream === 'counterUpi'
          ? { label: 'Counter UPI', cls: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' }
          : { label: 'Unpaid', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' };
  return (
    <span
      data-payment-stream={stream}
      title={
        stream === 'razorpay'
          ? 'Gateway payment confirmed by the server'
          : stream === 'cash'
            ? 'Collected at the counter / cash on delivery'
            : stream === 'counterUpi'
              ? 'Counter UPI collected at the store'
              : 'No server gateway marker — earns nothing'
      }
      className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-black uppercase tracking-wider ${meta.cls}`}
    >
      {meta.label}
    </span>
  );
}

export function OrderTableList({
  orders,
  onPrintKot,
  canPrintKot = true,
  isLoading = false,
  className = '',
  onClearFilters,
}: OrderTableListProps) {
  // Route-aware queue link: the admin shell mounts this list under /admin,
  // the POS shell under the root; the delivery queue lives at both.
  const location = useLocation();
  const deliveryQueuePath = (location.pathname || '').startsWith('/admin')
    ? '/admin/delivery-queue'
    : '/delivery-queue';

  // UX #17: page the rows. Hooks must run before the early returns below, and a
  // filter change (a shrinking feed) resets the window so "show more" never
  // leaves an empty tail on screen.
  const [visibleCount, setVisibleCount] = useState(ORDER_TABLE_PAGE_SIZE);
  useEffect(() => {
    setVisibleCount((current) =>
      current > ORDER_TABLE_PAGE_SIZE && orders.length <= ORDER_TABLE_PAGE_SIZE
        ? ORDER_TABLE_PAGE_SIZE
        : current
    );
  }, [orders.length]);
  const visibleOrders = orders.slice(0, visibleCount);
  const hiddenCount = Math.max(0, orders.length - visibleOrders.length);
  if (isLoading) {
    return (
      <div className="p-8 text-center text-neutral-400 bg-neutral-900/60 rounded-2xl border border-neutral-800 animate-pulse">
        <Clock className="w-8 h-8 mx-auto mb-2 text-neutral-500 animate-spin" />
        <p className="text-sm font-bold">Loading live orders stream...</p>
      </div>
    );
  }

  if (orders.length === 0) {
    return (
      <div className="p-12 text-center text-neutral-400 bg-neutral-900/40 rounded-2xl border border-dashed border-neutral-800">
        <AlertCircle className="w-10 h-10 mx-auto mb-2 text-neutral-600" />
        <p className="text-sm font-bold text-white">No orders matching filter criteria.</p>
        <p className="text-xs text-neutral-500 mt-0.5">Try selecting another channel, status chip, or clearing search query.</p>
        {onClearFilters && (
          <button
            type="button"
            onClick={onClearFilters}
            className="mt-3 px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-bold transition-colors cursor-pointer min-h-[44px]"
          >
            Clear filters
          </button>
        )}
      </div>
    );
  }

  // Business time, never device time: Firestore Timestamps, serialized
  // {seconds,nanoseconds} objects and ISO strings all normalize to one instant,
  // and istTimeLabel renders it in Asia/Kolkata. The old toLocaleTimeString()
  // followed the DEVICE timezone and painted a timestamp-less order as
  // "Just now" (inventing an arrival). A missing/unreadable value is said
  // plainly instead.
  const formatTime = (ts: any) => {
    if (ts === null || ts === undefined || ts === '') return 'Time not recorded';
    let value: unknown = ts;
    try {
      if (typeof ts === 'object' && typeof ts.toDate === 'function') {
        value = ts.toDate();
      } else if (typeof ts === 'object' && typeof ts.seconds === 'number') {
        value = new Date(ts.seconds * 1000 + Math.floor((ts.nanoseconds ?? 0) / 1_000_000));
      }
    } catch {
      return 'Time not recorded';
    }
    return istTimeLabel(value as number | string | Date | null | undefined) ?? 'Time not recorded';
  };

  return (
    <div className={`space-y-3 ${className}`} data-testid="orders-list-root">
      {/* Phone layout: the 860px table is unusable below a desktop column, so
          each order becomes a card with the same facts and the same actions.
          Both surfaces stay mounted; CSS decides visibility (no JS viewport). */}
      <ul className="grid gap-3 lg:hidden" data-testid="orders-card-list">
        {visibleOrders.map((order) => {
          const shortCode = orderRef(order);
          const isDelivery = order.orderType === 'delivery';
          const itemsSummary =
            order.items && order.items.length > 0
              ? `${order.items[0].quantity}x ${order.items[0].name}${
                  order.items.length > 1 ? ` + ${order.items.length - 1} more` : ''
                }`
              : 'No items';

          return (
            <li
              key={order.id}
              data-testid="order-card"
              className="rounded-2xl border border-neutral-800 bg-neutral-950/80 shadow-md overflow-hidden"
            >
              <div className="flex items-start justify-between gap-3 p-3">
                <div className="min-w-0">
                  <span className="font-mono text-base font-black text-white block">
                    #{shortCode}
                  </span>
                  <span className="text-[11px] text-neutral-500">
                    {formatTime(order.createdAt)}
                  </span>
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <span className="font-mono font-black text-white text-sm">
                    ₹{order.total || order.subtotal || 0}
                  </span>
                  <OrderStatusBadge status={order.status} />
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-neutral-800 px-3 py-2">
                <FulfillmentBadge order={order} />
                <div className="text-right shrink-0">
                  <PaymentBadge order={order} />
                </div>
              </div>

              <div className="border-t border-neutral-800 px-3 py-2 space-y-0.5">
                <p className="font-bold text-white text-xs truncate" title={order.customerName}>{order.customerName}</p>
                {order.customerPhone ? (
                  <a
                    href={`tel:${order.customerPhone}`}
                    title={order.customerPhone}
                    className="font-mono text-[11px] text-neutral-400 underline decoration-dotted underline-offset-2"
                  >
                    {order.customerPhone}
                  </a>
                ) : null}
                <p className="text-[11px] text-neutral-400 truncate" title={itemsSummary}>{itemsSummary}</p>
              </div>

              <div className="border-t border-neutral-800 px-3 py-2">
                <div className="flex items-center justify-end gap-1.5">
                  {canPrintKot && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPrintKot?.(order);
                    }}
                    aria-label={`Print KOT for order ${shortCode}`}
                    className="p-1.5 min-h-[44px] min-w-[44px] grid place-items-center rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white border border-neutral-700 transition-colors cursor-pointer"
                    title="Print KOT Thermal Slip"
                  >
                    <Printer className="w-3.5 h-3.5" />
                  </button>
                  )}

                  {isDelivery && order.status === 'ready' && (
                    <Link
                      to={deliveryQueuePath}
                      data-dispatch-choice
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Open Delivery Queue for order ${shortCode}`}
                      className="px-2 py-1 min-h-[44px] rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-bold text-[10px] flex items-center gap-1 transition-colors cursor-pointer"
                      title="Open Delivery Queue"
                    >
                      <Send className="w-3 h-3" />
                      <span>Delivery queue</span>
                    </Link>
                  )}

                  <Link
                    to={`/orders/${order.id}`}
                    aria-label={`View full details for order ${shortCode}`}
                    className="p-1.5 min-h-[44px] min-w-[44px] grid place-items-center rounded-lg bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 border border-emerald-500/40 transition-colors cursor-pointer"
                    title="View Full Order Details"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="hidden lg:block">
      <div
      // A wide table inside a narrow column hides STATUS and ACTIONS from a
      // kitchen operator at 1024px with no affordance that more exists. The
      // region is now keyboard-scrollable and labelled (WCAG 2.1.1: a
      // scrollable region must be focusable), identity and actions are pinned
      // with sticky columns, and the hint below says the table scrolls.
      className="relative overflow-x-auto rounded-2xl border border-neutral-800 bg-neutral-950/80 shadow-md"
      role="region"
      aria-label="Live orders table, scrollable horizontally"
      tabIndex={0}
      data-testid="orders-table-scroll-region"
    >
      <table className="w-full min-w-[860px] text-left text-xs text-neutral-300 border-collapse">
        <thead className="bg-neutral-900/90 text-neutral-400 font-bold uppercase tracking-wider text-[10px] border-b border-neutral-800">
          <tr>
            <th scope="col" className="py-3 px-4 sticky left-0 z-20 bg-neutral-900">
              Order # &amp; Time
            </th>
            <th scope="col" className="py-3 px-4">Customer</th>
            <th scope="col" className="py-3 px-4">Channel</th>
            <th scope="col" className="py-3 px-4">Items Summary</th>
            <th scope="col" className="py-3 px-4">Total</th>
            <th scope="col" className="py-3 px-4">Payment</th>
            <th scope="col" className="py-3 px-4">Status</th>
            <th scope="col" className="py-3 px-4 text-right right-0 z-20 bg-neutral-900 lg:sticky">
              Actions
            </th>
          </tr>
        </thead>

        <tbody className="divide-y divide-neutral-850">
          {visibleOrders.map((order) => {
            // Every order id starts `ord_17…`, so truncating from the LEFT made
            // every row render the same reference. orderRef() prefers shortCode
            // and falls back to the identifying tail.
            const shortCode = orderRef(order);

            const isDelivery = order.orderType === 'delivery';

            const itemsSummary =
              order.items && order.items.length > 0
                ? `${order.items[0].quantity}x ${order.items[0].name}${
                    order.items.length > 1 ? ` + ${order.items.length - 1} more` : ''
                  }`
                : 'No items';

            return (
              <tr
                key={order.id}
                className="hover:bg-neutral-900/60 transition-colors group cursor-pointer"
              >
                {/* Order Number & Placed Time. Sticky so the identity stays
                    visible while the operator scrolls to STATUS/ACTIONS. */}
                <td className="py-3 px-4 font-mono sticky left-0 z-10 bg-neutral-950/95">
                  <span className="font-black text-white text-sm block">#{shortCode}</span>
                  <span className="text-[11px] text-neutral-500">{formatTime(order.createdAt)}</span>
                </td>

                {/* Customer Details */}
                <td className="py-3 px-4">
                  <p className="font-bold text-white truncate max-w-[140px]" title={order.customerName}>{order.customerName}</p>
                  <p className="font-mono text-[11px] text-neutral-500 truncate max-w-[140px]" title={order.customerPhone}>
                    {order.customerPhone}
                  </p>
                </td>

                {/* Fulfillment Channel */}
                <td className="py-3 px-4">
                  <FulfillmentBadge order={order} />
                </td>

                {/* Items Summary */}
                <td className="py-3 px-4 max-w-[200px]">
                  <p className="font-medium text-white truncate" title={itemsSummary}>{itemsSummary}</p>
                  <span className="text-[10px] text-neutral-500">
                    {order.items?.length || 0} {order.items?.length === 1 ? 'item' : 'items'}
                  </span>
                </td>

                {/* Total Bill */}
                <td className="py-3 px-4 font-mono font-black text-white text-sm">
                  ₹{order.total || order.subtotal || 0}
                </td>

                {/* Payment Mode */}
                <td className="py-3 px-4">
                  <PaymentBadge order={order} />
                  <span className="capitalize font-bold text-[11px] text-neutral-300 block mt-1">
                    {order.paymentMethod === 'cod'
                      ? 'Cash'
                      : order.paymentMethod === 'upi'
                      ? 'UPI QR'
                      : // A Razorpay capture is not necessarily a card (UPI and
                        // netbanking ride the same gateway); the old "Card"
                        // label mislabelled every gateway payment.
                        'Razorpay'}
                  </span>
                  <span
                    className={`text-[10px] font-semibold ${
                      order.paymentStatus === 'completed'
                        ? 'text-emerald-400'
                        : order.paymentStatus === 'failed'
                        ? 'text-rose-400'
                        : 'text-amber-400'
                    }`}
                  >
                    {order.paymentStatus === 'completed'
                      ? 'Paid'
                      : order.paymentStatus === 'failed'
                      ? 'Failed'
                      : 'Pending'}
                  </span>
                </td>

                {/* Order Status Badge */}
                <td className="py-3 px-4">
                  <OrderStatusBadge status={order.status} />
                </td>

                {/* 1-Tap Row Actions. Pinned only from `lg` up: below that the
                    two pinned columns tore during a diagonal drag on the demo
                    tablet, and the identity column alone is enough. */}
                <td className="py-3 px-4 text-right right-0 z-10 bg-neutral-950/95 lg:sticky">
                  <div className="flex items-center justify-end gap-1.5">
                    {/* Print KOT */}
                    {canPrintKot && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPrintKot?.(order);
                      }}
                      aria-label={`Print KOT for order ${shortCode}`}
                      className="p-1.5 min-h-[44px] min-w-[44px] grid place-items-center rounded-lg bg-neutral-850 hover:bg-neutral-700 text-neutral-300 hover:text-white border border-neutral-700 transition-colors cursor-pointer"
                      title="Print KOT Thermal Slip"
                    >
                      <Printer className="w-3.5 h-3.5" />
                    </button>
                    )}

                    {/* Dispatch view for delivery — the old row button booked
                        a paid Porter courier straight from the table. Porter
                        is retired; staff book Borzo/Shadowfax in the existing
                        delivery queue. */}
                    {isDelivery && order.status === 'ready' && (
                      <Link
                        to={deliveryQueuePath}
                        data-dispatch-choice
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Open Delivery Queue for order ${shortCode}`}
                        className="px-2 py-1 min-h-[44px] rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-bold text-[10px] flex items-center gap-1 transition-colors cursor-pointer"
                        title="Open Delivery Queue"
                      >
                        <Send className="w-3 h-3" />
                        <span>Delivery queue</span>
                      </Link>
                    )}

                    {/* View Details */}
                    <Link
                      to={`/orders/${order.id}`}
                      aria-label={`View full details for order ${shortCode}`}
                      className="p-1.5 min-h-[44px] min-w-[44px] grid place-items-center rounded-lg bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 border border-emerald-500/40 transition-colors cursor-pointer"
                      title="View Full Order Details"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {/* A kitchen operator at 1024px could not tell the table scrolled, so
          STATUS and ACTIONS were effectively invisible. The hint now sits
          outside the scroller, so it never scrolls away. */}
      <p className="border-t border-neutral-800 px-4 py-2 text-[11px] text-neutral-500">
        Scroll the table sideways for Status and Actions. Actions stay pinned on
        the right.
      </p>
      </div>
      </div>

      {hiddenCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-neutral-800 bg-neutral-950/80 px-4 py-2">
          <span className="text-[11px] font-semibold text-neutral-400">
            Showing {visibleOrders.length} of {orders.length} orders.
          </span>
          <button
            type="button"
            onClick={() => setVisibleCount((current) => current + ORDER_TABLE_PAGE_SIZE)}
            className="min-h-11 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            Show more ({hiddenCount} more)
          </button>
        </div>
      )}
    </div>
  );
}

export default OrderTableList;
