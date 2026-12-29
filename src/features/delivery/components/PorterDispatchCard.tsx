import React, { useEffect } from 'react';
import {
  Phone,
  MapPin,
  Clock,
  ExternalLink,
  UserCheck,
  RotateCcw,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Zap,
} from 'lucide-react';
import type { Order } from '@/types';
import {
  dispatchProviderLabel,
  type DispatchFareConfirm,
  type DispatchProviderId,
  type DispatchQuoteResult,
} from '@/services/partnerFunctionsApi';
import {
  isDispatchCancelBlocking,
  providerDashboardName,
  providerShortName,
  readDispatchCancelAlert,
  readPendingDispatchCancel,
} from '@/features/delivery/dispatchPendingCancel';
import { hasAssignedRider, hasLiveCourierBooking } from '@/features/delivery/riderEvidence';
import { isDispatchQuoteExpired } from '@/features/delivery/utils/dispatchability';
import { RiderTrackingCard } from '@/features/delivery/components/RiderTrackingCard';
import { isSafeTelNumber } from '@/utils/urlSafety';
import { playKDSChime } from '@/utils/kdsAudio';
import { ConfirmDialog } from '../../../admin/components/Utilities';

interface PorterDispatchCardProps {
  order: Order;
  /** Cheapest-serviceable-wins multi-provider quote (DR1). */
  quote?: DispatchQuoteResult;
  loadingQuote?: boolean;
  isDispatching?: boolean;
  isRebooking?: boolean;
  /** True while POST /dispatch/cancel (and any local status reset) is in flight. */
  isCancelling?: boolean;
  /** DR7 fare drift the server refused to book without staff sign-off. */
  fareConfirm?: DispatchFareConfirm | null;
  /** DR8 Porter manual lane — book in the Porter app, paste details back. */
  manualLane?: { instructions: string; pasteEndpoint?: string } | null;
  /** True while POST /dispatch/porter-manual is in flight. */
  isPasting?: boolean;
  onFetchQuote: (order: Order) => void;
  /**
   * Re-run the automatic quote fetch when this changes (e.g. the branch
   * directory finished loading its coordinates). The card deliberately ignores
   * `onFetchQuote` identity, and pickup pins can arrive after mount, so without
   * an explicit signal the first fetch that ran too early was never retried.
   */
  quoteRetryKey?: string | number | boolean | null;
  onDispatchPorter: (order: Order) => void;
  onOpenAssignModal: (order: Order) => void;
  /**
   * Owner operation 2026-11-30: the pilot has no in-house riders (Borzo and
   * Shadowfax only). Default closed so a caller that forgets the prop cannot
   * re-enable the manual path; a branch with its own riders opts in explicitly.
   */
  allowInHouse?: boolean;
  onCancelPorter: (orderId: string) => void | Promise<unknown>;
  onRebookPorter?: (order: Order) => void;
  /** 8-minute no-acceptance: cancel the overdue booking and rebook via a chosen provider. */
  onRebookOverdue?: (order: Order, preferredProvider?: DispatchProviderId) => void;
  /** DR7: book at the NEW fare the staff just confirmed. */
  onConfirmFare?: (order: Order) => void;
  onDismissFareConfirm?: (order: Order) => void;
  /** DR8: persist the Porter-app booking staff pasted in. */
  onPastePorter?: (order: Order, porterOrderId: string, trackingUrl?: string) => void;
  /** P1-D: staff confirm a dashboard cancellation, releasing the block. */
  onConfirmDashboardCancel?: (order: Order, note?: string) => void | Promise<unknown>;
  /**
   * Read-only role (support / regional_manager / customer): the server refuses
   * dispatch writes for them, so hide every dispatch, rebook, cancel and
   * manual-booking control instead of offering dead buttons.
   */
  readOnly?: boolean;
}

export function getRiderStatusMeta(order: Order): {
  statusText: string;
  className: string;
  isPorter: boolean;
  isInHouse: boolean;
  isManualReview: boolean;
} {
  const deliveryStatus = (order as any).deliveryStatus || (order as any).delivery?.status;
  const status = (order.status || '').toLowerCase();
  const dispatchType = (order as any).dispatchType as string | undefined;
  const dispatchProvider = (order as any).dispatchProvider as string | undefined;
  const rebookTrigger = (order as any).rebookTrigger as string | undefined;

  // §4 No-Driver Rebook state: server flags needsRebook when a driver
  // cancelled or no driver was found. Highest-priority pill so the alert card
  // reads urgent even if a stale riderName still lingers on the doc.
  const rebookNeeded =
    (order as any).needsRebook === true ||
    deliveryStatus === 'rider_cancelled' ||
    deliveryStatus === 'no_riders_available';

  if (rebookNeeded) {
    return {
      statusText: 'Rider Cancelled — Rebook Needed',
      className: 'bg-rose-950/80 text-rose-300 border-rose-500/50 animate-pulse',
      isPorter: false,
      isInHouse: false,
      isManualReview: false,
    };
  }

  // F6 containment (dispatch.webhooks): customer-cancelled / returned parcels
  // are manual-review outcomes on the needs_review state (needsRebook=false).
  // They are NOT automatic carrier rebooks and NOT kitchen cooking.
  const manualReview =
    deliveryStatus === 'needs_review' ||
    rebookTrigger === 'customer_cancelled' ||
    rebookTrigger === 'returned_to_seller';

  if (manualReview) {
    return {
      statusText: 'Flagged — Manual Review',
      className: 'bg-amber-950/80 text-amber-300 border-amber-500/40',
      isPorter: false,
      isInHouse: false,
      isManualReview: true,
    };
  }

  // REAL server manual-dispatch shape: POST /orders/manualDispatch writes
  // dispatchType 'manual_branch_terminal' + deliveryStatus 'dispatched'
  // (porter.service.ts). The legacy client shape used 'manually_assigned'.
  // Either way the rider is the restaurant's OWN — never labelled Porter.
  if (
    deliveryStatus === 'manually_assigned' ||
    dispatchType === 'manual_branch_terminal'
  ) {
    return {
      statusText: 'In-House Staff Assigned',
      className: 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40',
      isPorter: false,
      isInHouse: true,
      isManualReview: false,
    };
  }

  // Terminal states (queue cards never get these from the feed, but the meta
  // is public — a delivered/cancelled order is not "cooking").
  if (deliveryStatus === 'delivered' || status === 'delivered') {
    return {
      statusText: 'Delivered',
      className: 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40',
      isPorter: false,
      isInHouse: false,
      isManualReview: false,
    };
  }
  if (status === 'cancelled') {
    return {
      statusText: 'Cancelled',
      className: 'bg-neutral-800 text-neutral-300 border-neutral-700',
      isPorter: false,
      isInHouse: false,
      isManualReview: false,
    };
  }

  if (deliveryStatus === 'driver_allocated' || order.riderName) {
    // A riderName with no booking and no in-house assignment is a stale name
    // (a provider webhook, or a released booking) — not a courier who exists.
    // Claiming a rider for it is how the queue came to say "With assigned
    // courier" over an order nobody was carrying (item 11).
    const riderEvidence =
      hasAssignedRider(order as unknown as Record<string, unknown>) ||
      deliveryStatus === 'driver_allocated';
    if (!riderEvidence) {
      return {
        statusText: 'No Rider Assigned',
        className: 'bg-amber-950/80 text-amber-300 border-amber-500/40',
        isPorter: false,
        isInHouse: false,
        isManualReview: false,
      };
    }
    // Real provider labels: Borzo/Shadowfax bookings carry dispatchProvider;
    // showing them as Porter fabricated a vendor that never ran this order.
    if (dispatchProvider && dispatchProvider !== 'porter') {
      return {
        statusText: `${dispatchProviderLabel(dispatchProvider)} Courier Allocated`,
        className: 'bg-blue-950/80 text-blue-300 border-blue-500/40',
        isPorter: false,
        isInHouse: false,
        isManualReview: false,
      };
    }
    // Porter only on EXPLICIT historical Porter evidence: the provider field
    // itself, a pasted Porter order id, or the driver_allocated status —
    // which was written solely by Porter-era webhooks. A bare riderName is
    // NOT Porter evidence.
    if (
      dispatchProvider === 'porter' ||
      (order as any).porterOrderId ||
      deliveryStatus === 'driver_allocated'
    ) {
      return {
        statusText: 'Porter Rider Allocated',
        className: 'bg-blue-950/80 text-blue-300 border-blue-500/40',
        isPorter: true,
        isInHouse: false,
        isManualReview: false,
      };
    }
    return {
      statusText: 'Courier Rider Allocated',
      className: 'bg-blue-950/80 text-blue-300 border-blue-500/40',
      isPorter: false,
      isInHouse: false,
      isManualReview: false,
    };
  }

  if (deliveryStatus === 'arrived_at_store') {
    return {
      statusText: 'Rider Arrived at Store',
      className: 'bg-indigo-950/80 text-indigo-300 border-indigo-500/40',
      // Provider-webhook status without a provider field — the historical
      // Porter gateway wrote it; not a rider-name inference.
      isPorter: true,
      isInHouse: false,
      isManualReview: false,
    };
  }

  if (status === 'out_for_delivery') {
    return {
      statusText: 'Out for Delivery (In-Transit)',
      className: 'bg-cyan-950/80 text-cyan-300 border-cyan-500/40',
      // An order-status value alone is not evidence of WHICH carrier ran it.
      isPorter: false,
      isInHouse: false,
      isManualReview: false,
    };
  }

  if (status === 'ready') {
    return {
      statusText: 'Packed — Awaiting Courier',
      className: 'bg-amber-950/80 text-amber-400 border-amber-500/40 animate-pulse',
      isPorter: false,
      isInHouse: false,
      isManualReview: false,
    };
  }

  return {
    statusText: 'Kitchen Cooking',
    className: 'bg-neutral-800 text-neutral-300 border-neutral-700',
    isPorter: false,
    isInHouse: false,
    isManualReview: false,
  };
}

export function PorterDispatchCard({
  order,
  quote,
  loadingQuote = false,
  isDispatching = false,
  isRebooking = false,
  isCancelling = false,
  fareConfirm = null,
  manualLane = null,
  isPasting = false,
  onFetchQuote,
  quoteRetryKey = null,
  onDispatchPorter,
  onOpenAssignModal,
  allowInHouse = false,
  onCancelPorter,
  onRebookPorter,
  onRebookOverdue,
  onConfirmFare,
  onDismissFareConfirm,
  onPastePorter,
  onConfirmDashboardCancel,
  readOnly = false,
}: PorterDispatchCardProps) {
  // Loop 11: dispatch books a real paid courier — require explicit confirm
  // (every other money path already confirms). Fare shown before commit.
  const [confirmDispatch, setConfirmDispatch] = React.useState(false);
  // Loop: cancelling kills a live courier booking (rider may be en route) —
  // require explicit confirm, same as dispatch.
  const [confirmCancel, setConfirmCancel] = React.useState(false);
  const cancelConfirmBusyRef = React.useRef(false);
  // P1-D: confirming a dashboard cancellation is a statement that the rider is
  // gone — it needs its own confirm step and an optional dashboard reference.
  const [confirmDashboardCancel, setConfirmDashboardCancel] = React.useState(false);
  const [dashboardCancelNote, setDashboardCancelNote] = React.useState('');
  // DR8 manual lane inputs (Porter order id pasted from the Porter app).
  const [pastePorterOrderId, setPastePorterOrderId] = React.useState('');
  const [pasteTrackingUrl, setPasteTrackingUrl] = React.useState('');

  const riderMeta = getRiderStatusMeta(order);
  const quoteRouteStatus = (order.status || '').toLowerCase();
  const quoteDeliveryStatus = (order as any).deliveryStatus || (order as any).delivery?.status;
  // A live courier (third-party booking or an in-house/terminal assignment)
  // means no booking can happen for this order; its outcome is a rebook, not a
  // quote. Quoting it would burn provider quota/rate limit and delay quotes for
  // orders that actually need one.
  const quoteDispatched =
    !((order as any).needsRebook === true ||
      quoteDeliveryStatus === 'rider_cancelled' ||
      quoteDeliveryStatus === 'no_riders_available') &&
    (quoteRouteStatus === 'out_for_delivery' ||
      hasLiveCourierBooking(order) ||
      (order as any).dispatchType === 'manual_branch_terminal' ||
      quoteDeliveryStatus === 'manually_assigned');
  // Quotes cost real provider calls: skip them for states that hide all
  // booking actions anyway (manual review, cancelled-with-rebook, a terminal
  // delivered order, a released booking whose cancellation is still
  // unconfirmed, or an order a courier already holds - nothing may be booked).
  const quoteBlocked =
    riderMeta.isManualReview ||
    quoteRouteStatus === 'delivered' ||
    isDispatchCancelBlocking(order) ||
    quoteDispatched;
  // Readiness inputs: the hook refuses to quote until BOTH pins are real, so
  // a fetch that ran too early must be retried once the branch/address
  // coordinates arrive. Scalars keep the effect from re-running on every
  // snapshot churn of the order object.
  const quotePickupLat = (order as any).branchCoordinates?.lat ?? (order as any).store?.lat;
  const quotePickupLng = (order as any).branchCoordinates?.lng ?? (order as any).store?.lng;
  const quoteDropLat = order.deliveryAddress?.lat;
  const quoteDropLng = order.deliveryAddress?.lng;

  useEffect(() => {
    if (quoteBlocked) return;
    onFetchQuote(order);
    // onFetchQuote is intentionally not a dependency: the hook recreates it on
    // every quote-state change, and chasing that identity would re-run this
    // effect on its own output. The inputs below are the real retry reasons:
    // a new order, coordinates becoming ready, leaving a blocked state, or the
    // branch directory arriving (quoteRetryKey).
  }, [order.id, quoteBlocked, quotePickupLat, quotePickupLng, quoteDropLat, quoteDropLng, quoteRetryKey]);

  const shortCode =
    (order as any).shortCode ||
    (order as any).orderNumber ||
    (typeof order.id === 'string' && order.id.length > 0
      ? order.id.slice(-6).toUpperCase()
      : 'ORDER');

  // §4 No-Driver Rebook state (mirrors the pill logic in getRiderStatusMeta).
  // Computed before isDispatched: a rebook-parked order is NOT with a courier,
  // however stale an out_for_delivery status or riderName lingers (the queue's
  // isDispatchedDeliveryOrder applies the same rule).
  const deliveryStatus = (order as any).deliveryStatus || (order as any).delivery?.status;
  const needsRebook =
    (order as any).needsRebook === true ||
    deliveryStatus === 'rider_cancelled' ||
    deliveryStatus === 'no_riders_available';

  // An in-house terminal assignment is not a live third-party booking —
  // there is nothing to cancel and nothing being spent to undo. It still means
  // an owner for the order exists, so it counts as dispatched below: without
  // that, an in-house rider order fell into the booking branch and offered
  // "Call Courier" over the branch's own rider (a second-rider risk).
  const isInHouseTerminal =
    (order as any).dispatchType === 'manual_branch_terminal' ||
    deliveryStatus === 'manually_assigned';

  const isDispatched =
    !needsRebook &&
    (order.status === 'out_for_delivery' || hasLiveCourierBooking(order) || isInHouseTerminal);

  const hasRiderIdentity =
    (typeof (order as any).riderName === 'string' && (order as any).riderName.trim() !== '') ||
    (typeof (order as any).riderPhone === 'string' && (order as any).riderPhone.trim() !== '') ||
    (typeof (order as any).delivery?.riderName === 'string' &&
      (order as any).delivery.riderName.trim() !== '') ||
    (typeof (order as any).delivery?.riderPhone === 'string' &&
      (order as any).delivery.riderPhone.trim() !== '');

  // 8-minute no-acceptance marker written by the server sweep. Only live while
  // the booking is still merely `dispatched` with no rider identity: an
  // accepted rider may arrive while deliveryStatus stays `dispatched`, and
  // offering cancel/rebook then could cancel a live rider.
  const acceptOverdue =
    (order as any).dispatchAcceptOverdue === true &&
    deliveryStatus === 'dispatched' &&
    !needsRebook &&
    !hasRiderIdentity;

  // F6 containment mirrors the pill: customer-cancelled / returned parcels
  // need a staff decision, not an automatic carrier rebook.
  const manualReview = riderMeta.isManualReview && !needsRebook;
  const rebookTriggerSource = (order as any).rebookTrigger as string | undefined;

  // P1-D: a released booking whose REMOTE cancellation is unproven still owns
  // the order. Nothing here may book a replacement (the server refuses with
  // 409 DISPATCH_CANCEL_UNCONFIRMED anyway) and the card must say a rider may
  // still be coming. `dispatchCancelAlert` is rendered even when the order is
  // already cancelled — that is exactly when a live rider needs a human.
  const pendingCancel = readPendingDispatchCancel(order);
  const cancelBlocked = isDispatchCancelBlocking(pendingCancel);
  const cancelAlert = readDispatchCancelAlert(order);

  // §4 urgent audio notification — one-shot chime when the alert card appears,
  // guarded so re-renders of the same order never re-fire it.
  const chimeFiredRef = React.useRef(false);
  useEffect(() => {
    if (needsRebook && !chimeFiredRef.current) {
      chimeFiredRef.current = true;
      playKDSChime();
    }
  }, [needsRebook]);

  const addressText =
    order.deliveryAddress?.full ||
    [
      (order.deliveryAddress as any)?.line1,
      (order.deliveryAddress as any)?.line2,
      (order.deliveryAddress as any)?.landmark,
      (order.deliveryAddress as any)?.city,
      (order.deliveryAddress as any)?.pincode,
    ]
      .filter(Boolean)
      .join(', ') ||
    (order.deliveryAddress as any)?.street ||
    (order.deliveryAddress as any)?.address ||
    order.deliveryAddress?.label ||
    'Customer Address';

  // MT-23: explicit route origin — desktop/POS riders have no GPS fix, so
  // the directions URL needs the branch/store kitchen as `origin` to plot
  // the real pickup→drop route. Absent/malformed coords = no origin param
  // (Google falls back to asking the rider where they are).
  const branchLat = quotePickupLat;
  const branchLng = quotePickupLng;
  const hasBranchOrigin =
    typeof branchLat === 'number' &&
    typeof branchLng === 'number' &&
    Number.isFinite(branchLat) &&
    Number.isFinite(branchLng);
  const mapsOriginParam = hasBranchOrigin ? `&origin=${branchLat},${branchLng}` : '';

  // No invented fallback fare: without a live quote the card says so and
  // booking stays disabled (see hasLiveQuote below). The old '₹45' default
  // showed a fake fare for a real paid booking.
  // Multi-provider (DR1): the quote's winner is the cheapest serviceable
  // provider; serviceable:false means the address is outside the 8km zone.
  const zoneOut = quote ? quote.serviceable === false : false;
  const winnerLabel = quote?.winner ? dispatchProviderLabel(quote.winner) : null;
  const fareEstimate =
    quote && quote.serviceable !== false && typeof quote.estimatedFare === 'number'
      ? `₹${quote.estimatedFare}`
      : null;
  const pickupTime =
    quote && typeof quote.estimatedPickupMinutes === 'number'
      ? `${quote.estimatedPickupMinutes}m pickup`
      : null;
  // A quote is a timed offer: past expiresAt the fare is no longer what the
  // provider will charge, so it cannot be booked or shown as current.
  const quoteExpired = isDispatchQuoteExpired(quote);
  // Booking spends real money at the quoted fare, so it needs a LIVE quote:
  // present, serviceable, numeric fare, unexpired (the OrderDetailPage
  // guard). Without one the dispatch button stays disabled and the confirm
  // dialog refuses — staff refresh the quote instead of booking blind.
  const hasLiveQuote =
    !!quote &&
    quote.serviceable === true &&
    typeof quote.estimatedFare === 'number' &&
    !quoteExpired;
  // Provider that owns the live booking (for cancel copy). Porter only on
  // explicit Porter evidence: the provider field, a pasted Porter order id,
  // or the driver_allocated status (Porter-era webhook only). A bare rider
  // name is NOT evidence that Porter ran this order.
  const hasExplicitPorterEvidence =
    (order as any).dispatchProvider === 'porter' ||
    !!(order as any).porterOrderId ||
    deliveryStatus === 'driver_allocated';
  const activeProviderLabel = (order as any).dispatchProvider
    ? dispatchProviderLabel((order as any).dispatchProvider)
    : hasExplicitPorterEvidence
      ? 'Porter'
      : 'Courier';

  // An in-house terminal assignment is not a live third-party booking —
  // there is nothing to cancel and nothing being spent to undo.
  return (
    <div className="p-5 rounded-3xl bg-[#090909] border border-neutral-800 space-y-4 shadow-lg hover:border-neutral-700 transition-colors">
      {/* Card Header: Order #, Status Pill, and Total */}
      <div className="flex items-start justify-between gap-3 border-b border-neutral-850 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono font-black text-base sm:text-lg text-white">
              #{shortCode}
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${riderMeta.className}`}
            >
              {riderMeta.statusText}
            </span>
          </div>
          <p className="text-xs text-neutral-400 flex items-center gap-1.5 mt-0.5">
            <Clock className="w-3.5 h-3.5 text-neutral-500" />
            <span>
              {manualReview
                ? 'Awaiting staff review'
                : riderMeta.isInHouse
                  ? 'In-house delivery — handover via order lifecycle'
                  : deliveryStatus === 'delivered' || order.status === 'delivered'
                    ? 'Delivery complete'
                    : hasAssignedRider(order)
                      ? 'With assigned courier'
                      : // The status says out_for_delivery but NOTHING is booked:
                        // say so instead of claiming a courier who does not exist.
                        order.status === 'out_for_delivery'
                        ? 'Marked dispatched — no rider on record'
                        : 'Ready for dispatch'}
            </span>
            <span>•</span>
            <span className="font-mono font-bold text-white">₹{order.total || order.subtotal}</span>
          </p>
        </div>

        {/* Live multi-provider quote badge — winner = cheapest serviceable */}
        <div className="text-right">
          <span className="text-[10px] font-bold text-neutral-400 block uppercase">
            {winnerLabel ? `${winnerLabel} Cheapest Quote` : 'Courier Quote'}
          </span>
          <span className="font-mono font-black text-sm text-[#FF6600]">
            {loadingQuote
              ? 'Estimating...'
              : zoneOut
                ? 'Outside delivery zone'
                : quoteExpired
                  ? 'Quote expired'
                  : (fareEstimate ?? 'Quote unavailable')}
          </span>
          <span className="text-[10px] text-neutral-500 block">
            {zoneOut ? 'Not serviced' : quoteExpired ? 'Refresh before booking' : (pickupTime ?? '—')}
          </span>
          {!loadingQuote && (
            <button
              type="button"
              onClick={() => onFetchQuote(order)}
              className="mt-1 inline-flex min-h-8 items-center gap-1 text-[10px] font-bold text-neutral-400 hover:text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Refresh quote</span>
            </button>
          )}
        </div>
      </div>

      {quoteExpired && !zoneOut && (
        <div className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-950/40 border border-amber-700/60 text-[11px] font-semibold text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            This courier quote has expired. Refresh it before booking so the fare you confirm is
            the fare that is charged.
          </span>
        </div>
      )}

      {/* Per-provider fan-out strip (DR2/DR3) — every quote verdict shown */}
      {quote && !zoneOut && quote.providers && quote.providers.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 -mt-1">
          <span className="text-[10px] font-bold text-neutral-500 uppercase mr-0.5">
            Providers:
          </span>
          {quote.providers.map((p) => {
            const isWinner = p.provider === quote.winner;
            return (
              <span
                key={p.provider}
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${
                  isWinner
                    ? 'bg-emerald-950/70 border-emerald-600/60 text-emerald-300'
                    : 'bg-neutral-900 border-neutral-800 text-neutral-400'
                }`}
                title={p.error}
              >
                {dispatchProviderLabel(p.provider)}
                {p.outcome === 'ok' && typeof p.fare === 'number'
                  ? ` ₹${p.fare}`
                  : p.outcome === 'not_serviced'
                    ? ' n/a'
                    : ' retry'}
                {isWinner ? ' Selected' : ''}
              </span>
            );
          })}
        </div>
      )}

      {/* Read-only role notice: the server refuses dispatch writes for this
          role, so no booking/cancel/rebook controls render below. */}
      {readOnly && (
        <p
          role="note"
          className="rounded-xl border border-neutral-800 bg-neutral-950/60 p-3 text-[11px] font-bold text-neutral-400 leading-relaxed"
        >
          Read-only: your role can view delivery status but cannot dispatch, rebook, or
          cancel couriers.
        </p>
      )}

      {/* F6 manual-review containment: customer-cancelled / returned parcels
          need a STAFF decision — no auto rebook, no refund, no redelivery. */}
      {manualReview && (
        <div className="p-4 rounded-2xl bg-amber-950/30 border border-amber-700/60 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-black text-amber-300 uppercase tracking-wide">
                Flagged for Manual Review
              </p>
              <p className="text-xs text-amber-200/80 mt-0.5 leading-relaxed">
                {rebookTriggerSource === 'returned_to_seller'
                  ? 'The parcel was returned to the store — review this delivery with staff before taking any action. No automatic rebooking, refund or redelivery is applied.'
                  : 'The customer cancelled this delivery — review the order with staff before taking any action. No automatic rebooking, refund or redelivery is applied.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* P1-D: the released booking's remote cancellation is UNPROVEN. This
          card is the only place that fact is visible, so it is rendered before
          everything else and survives the order turning cancelled. */}
      {cancelBlocked && pendingCancel && (
        <div className="p-4 rounded-2xl bg-amber-950/40 border border-amber-600/70 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-black text-amber-300 uppercase tracking-wide">
                Courier not confirmed cancelled — a rider may still be coming
              </p>
              <p className="text-xs text-amber-100/85 mt-1 leading-relaxed">
                Booking {pendingCancel.providerOrderId || '(unknown id)'} with{' '}
                {providerShortName(pendingCancel.provider)} was released here, but the cancellation
                is not confirmed on their side
                {pendingCancel.state === 'manual_required'
                  ? ' — this provider has no cancel API we can call.'
                  : pendingCancel.state === 'dead_lettered'
                    ? ' and automatic retries have stopped.'
                    : ` (attempt ${pendingCancel.attempts}).`}
              </p>
              <p className="text-xs text-amber-100/85 mt-1.5 leading-relaxed">
                <span className="font-bold text-amber-200">What to do: </span>
                {pendingCancel.staffActionRequired ||
                  `Cancel booking ${pendingCancel.providerOrderId || ''} in the ${providerDashboardName(
                    pendingCancel.provider
                  )}, then confirm it below.`}
              </p>
              {pendingCancel.lastError && (
                <p className="text-[11px] font-mono text-amber-300/70 mt-1 break-words">
                  Last attempt: {pendingCancel.lastError}
                </p>
              )}
              <p className="text-[11px] text-amber-200/70 mt-1">
                No replacement courier can be booked until this is confirmed — booking one now
                would put two riders on this order.
              </p>
            </div>
          </div>

          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDashboardCancel(true)}
                className="flex-1 min-w-[12rem] py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-[0.98] cursor-pointer min-h-[44px]"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Confirm dashboard cancellation</span>
              </button>
            </div>
          )}

          {!readOnly && confirmDashboardCancel && (
            <div className="p-3 rounded-xl bg-neutral-950 border border-amber-700/60 space-y-2">
              <p className="text-[11px] text-amber-100/85 leading-relaxed">
                Only confirm once {providerShortName(pendingCancel.provider)} shows booking{' '}
                {pendingCancel.providerOrderId || '(unknown id)'} as cancelled. This releases the
                block so a replacement rider can be booked.
              </p>
              <input
                type="text"
                value={dashboardCancelNote}
                onChange={(e) => setDashboardCancelNote(e.target.value)}
                placeholder="Dashboard reference (optional)"
                className="w-full px-3 py-2 rounded-xl bg-neutral-900 border border-amber-700/50 text-white placeholder-neutral-500 text-xs focus:outline-none focus:border-amber-500"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDashboardCancel(false);
                    setDashboardCancelNote('');
                    void Promise.resolve(
                      onConfirmDashboardCancel?.(order, dashboardCancelNote.trim() || undefined)
                    ).catch(() => undefined);
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-black text-xs uppercase tracking-wider min-h-[44px] cursor-pointer"
                >
                  Yes, it is cancelled there
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDashboardCancel(false);
                    setDashboardCancelNote('');
                  }}
                  className="py-2.5 px-3.5 rounded-xl bg-neutral-900 border border-neutral-700 text-neutral-300 font-bold text-xs min-h-[44px] cursor-pointer"
                >
                  Not yet
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* The server's own alert (dispatchCancelAlert), shown as a badge. Codes:
          DISPATCH_CANCEL_MANUAL_REQUIRED / _DEAD_LETTERED / _PENDING. */}
      {cancelAlert && (
        <div className="flex flex-wrap items-start gap-2 p-3 rounded-2xl bg-rose-950/40 border border-rose-700/60">
          <span className="px-2 py-0.5 rounded-md bg-rose-600/20 border border-rose-500/50 text-rose-300 font-mono text-[10px] font-black uppercase tracking-wider">
            {cancelAlert.code}
          </span>
          <p className="text-[11px] text-rose-200/85 leading-relaxed flex-1 min-w-[12rem]">
            {cancelAlert.message ||
              `Rider cancellation for booking ${cancelAlert.providerOrderId || '(unknown id)'} needs staff action in the ${providerDashboardName(
                cancelAlert.provider
              )}.`}
          </p>
        </div>
      )}

  // 8-minute no-acceptance: the carrier booking exists but no rider has
      // accepted. Staff decide — cancel and rebook (current provider or best
      // available) rather than the system silently booking a second courier.
      {acceptOverdue && !cancelBlocked && (() => {
        const overdueProvider = (order as any).dispatchProvider as DispatchProviderId | undefined;
        return (
        <div className="p-4 rounded-2xl bg-amber-950/30 border border-amber-700/60 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-black text-amber-300 uppercase tracking-wide">
                No rider accepted in 8 minutes
              </p>
              <p className="text-xs text-amber-200/80 mt-0.5 leading-relaxed">
                The {overdueProvider ? providerDashboardName(overdueProvider) : 'courier'} booking has not
                produced an accepted rider. Cancel it and rebook, or keep waiting if you have
                already spoken to the rider.
              </p>
            </div>
          </div>
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2">
              {overdueProvider && (
                <button
                  type="button"
                  disabled={isRebooking}
                  onClick={() => onRebookOverdue?.(order, overdueProvider)}
                  className="flex-1 min-h-[44px] py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-[0.98] cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className={`w-3.5 h-3.5 ${isRebooking ? 'animate-spin' : ''}`} />
                  <span>
                    {isRebooking
                      ? 'Rebooking...'
                      : `Rebook via ${providerDashboardName(overdueProvider)}`}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={isRebooking}
                onClick={() => onRebookOverdue?.(order)}
                className="min-h-[44px] py-2.5 px-3.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-amber-700/60 text-amber-200 font-bold text-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                Rebook best available
              </button>
            </div>
          )}
        </div>
        );
      })()}

      {/* §4 No-Driver Alert Card: urgent — the allocated driver cancelled or
          none was found (any provider). */}
      {needsRebook && !cancelBlocked && (
        <div className="p-4 rounded-2xl bg-rose-950/30 border border-rose-700/60 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 animate-pulse" />
            <div className="min-w-0">
              <p className="text-sm font-black text-rose-300 uppercase tracking-wide">
                Courier Cancelled
              </p>
              <p className="text-xs text-rose-200/80 mt-0.5 leading-relaxed">
                {order.riderCancellationReason ||
                  'No driver was available for this order. Rebook a new courier or switch to in-house delivery to keep it moving.'}
              </p>
            </div>
          </div>

          {!readOnly && (
            <div className="flex items-center gap-2">
              {/* 1-Click Rebook (delivery_porter.md §4) — re-requests a new Porter rider */}
              <button
                type="button"
                disabled={isRebooking}
                onClick={() => onRebookPorter?.(order)}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-[0.98] cursor-pointer disabled:opacity-50 min-h-[44px]"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${isRebooking ? 'animate-spin' : ''}`} />
                <span>{isRebooking ? 'Booking New Rider...' : '1-Click Rebook'}</span>
              </button>

              {/* Fallback: Switch to In-House Delivery (only where riders exist) */}
              {allowInHouse && (
                <button
                  type="button"
                  onClick={() => onOpenAssignModal(order)}
                  className="py-2.5 px-3.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-emerald-700/60 text-emerald-300 hover:text-emerald-200 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                  title="Assign In-House Store Rider"
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>Switch to In-House Delivery</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* DR8 manual lane (legacy opt-in) — courier booked externally, paste the ids back */}
      {manualLane && !isDispatched && !needsRebook && !manualReview && !cancelBlocked && !readOnly && (
        <div className="p-4 rounded-2xl bg-amber-950/30 border border-amber-700/60 space-y-2.5">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-black text-amber-300 uppercase tracking-wide">
                Manual Courier Booking
              </p>
              <p className="text-xs text-amber-200/80 mt-0.5 leading-relaxed">
                {manualLane.instructions}
              </p>
            </div>
          </div>
          <input
            type="text"
            value={pastePorterOrderId}
            onChange={(e) => setPastePorterOrderId(e.target.value)}
            placeholder="Courier order id"
            className="w-full px-3 py-2 rounded-xl bg-neutral-950 border border-amber-700/50 text-white placeholder-neutral-500 text-xs font-mono focus:outline-none focus:border-amber-500"
          />
          <input
            type="text"
            value={pasteTrackingUrl}
            onChange={(e) => setPasteTrackingUrl(e.target.value)}
            placeholder="Tracking link (https://..., optional)"
            className="w-full px-3 py-2 rounded-xl bg-neutral-950 border border-amber-700/50 text-white placeholder-neutral-500 text-xs focus:outline-none focus:border-amber-500"
          />
          <button
            type="button"
            disabled={isPasting || !pastePorterOrderId.trim()}
            onClick={() => {
              // savePorterManual rethrows real failures so the paste lane
              // stays open; keep that rejection from becoming unhandled
              // noise here — the hook's toast already surfaced it.
              void Promise.resolve(
                onPastePorter?.(order, pastePorterOrderId, pasteTrackingUrl)
              ).catch(() => undefined);
            }}
            className="w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-[0.98] cursor-pointer disabled:opacity-50 min-h-[44px]"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{isPasting ? 'Saving...' : 'Save Manual Booking'}</span>
          </button>
        </div>
      )}

      {/* DR7 fare-change confirm — opens automatically when the server gated
          the booking; staff must approve the NEW fare before anything books.
          NOT gated on !needsRebook: /dispatch/rebook returns this gate too
          (a drifted re-quote), and the rebook alert is exactly the state it
          arrives in. The confirm re-enters /dispatch/book with the approved
          fare, where the server re-runs the drift check, so a stale gate can
          never book an unapproved fare. It stays hidden while a live booking
          exists or a remote cancellation is unproven. */}
      {fareConfirm && !isDispatched && !manualReview && !cancelBlocked && !readOnly && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => onDismissFareConfirm?.(order)}
          onConfirm={() => onConfirmFare?.(order)}
          title="Fare changed — confirm?"
          description={
            fareConfirm.quotedFare == null
              ? `No previous fare was recorded for this order. ${dispatchProviderLabel(fareConfirm.provider)}'s fresh fare is ₹${fareConfirm.newFare} (confirm threshold ₹${fareConfirm.threshold}). Confirm to book at the new fare — this action spends money.`
              : `${dispatchProviderLabel(fareConfirm.provider)}'s live fare moved from ₹${fareConfirm.quotedFare} to ₹${fareConfirm.newFare} (confirm threshold ₹${fareConfirm.threshold}). Confirm to book at the new fare — this action spends money.`
          }
          confirmLabel={`Book at ₹${fareConfirm.newFare}`}
        />
      )}

      {/* Customer & Address Details */}
      <div className="space-y-2 text-xs">
        <div className="flex items-center justify-between">
          <span className="font-bold text-white text-xs truncate">{order.customerName}</span>
          {isSafeTelNumber(order.customerPhone || '') ? (
            <a
              href={`tel:${order.customerPhone}`}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-400 hover:underline"
            >
              <Phone className="w-3 h-3" />
              <span>{order.customerPhone}</span>
            </a>
          ) : (
            // No reachable number yet (the backend writes customerPhone at
            // booking): say so rather than rendering a dead tel: link.
            <span
              className="text-[11px] font-bold text-neutral-500"
              title="No customer number is on this order yet — it is recorded when a courier is booked."
            >
              {order.customerPhone?.trim() ? order.customerPhone : 'No customer number yet'}
            </span>
          )}
        </div>

        <div className="flex items-start gap-2 text-neutral-400">
          <MapPin className="w-3.5 h-3.5 text-orange-400 shrink-0 mt-0.5" />
          <p className="line-clamp-3 break-words flex-1">{addressText}</p>
        </div>

        {order.deliveryAddress?.lat && order.deliveryAddress?.lng && (
          <a
            href={`https://www.google.com/maps/dir/?api=1${mapsOriginParam}&destination=${order.deliveryAddress.lat},${order.deliveryAddress.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 text-[11px] font-bold text-[#FF6600] hover:underline pt-0.5"
          >
            <span>Open Navigation Map</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>

      {/* Rider identity + live tracking. Gated on real rider evidence, not a
          bare riderName (a stale name left by a cancelled booking is not a
          rider), and tracking renders even when no phone is on record. */}
      {!needsRebook && !manualReview && !cancelBlocked && (
        <RiderTrackingCard
          order={order}
          riderAssigned={hasAssignedRider(order) || riderMeta.isInHouse}
        />
      )}

      {/* Action Triggers (hidden while the §4 rebook or manual-review alert
          card is active, while a released booking's cancellation is
          unconfirmed — booking anything then is the two-riders defect — and
          for read-only roles the server refuses). */}
      {!readOnly && !needsRebook && !manualReview && !cancelBlocked && (
      <div className="flex items-center gap-2 pt-1">
        {!isDispatched ? (
          <>
            {/* Primary Action: book the cheapest serviceable provider
                (confirmed — real paid booking, DR1) */}
            <button
              type="button"
              disabled={isDispatching || zoneOut || quoteExpired || !hasLiveQuote}
              onClick={() => setConfirmDispatch(true)}
              className="flex-1 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-[0.98] cursor-pointer disabled:opacity-50 min-h-[44px]"
            >
              <Zap className="w-3.5 h-3.5 fill-current" />
              <span>
                {isDispatching
                  ? 'Booking...'
                  : zoneOut
                    ? 'Outside Delivery Zone'
                    : quoteExpired
                      ? 'Quote Expired — Refresh'
                      : !hasLiveQuote
                        ? loadingQuote
                          ? 'Getting Live Quote…'
                          : 'No Live Quote — Refresh Above'
                        : `Call ${winnerLabel ?? 'Courier'}${fareEstimate ? ` (${fareEstimate})` : ''}`}
              </span>
            </button>
            {confirmDispatch && (
              <ConfirmDialog
                isOpen={true}
                onClose={() => setConfirmDispatch(false)}
                onConfirm={() => {
                  setConfirmDispatch(false);
                  // The clock can cross expiresAt between render and confirm:
                  // never book a fare the quote no longer stands behind.
                  // Same for a quote that never arrived or carries no fare.
                  if (!hasLiveQuote || isDispatchQuoteExpired(quote)) {
                    onFetchQuote(order);
                    return;
                  }
                  onDispatchPorter(order);
                }}
                title={`Book ${winnerLabel ?? 'courier'}?`}
                description={fareEstimate
                  ? `This books a real paid courier via ${winnerLabel ?? 'the cheapest provider'} for order ${shortCode} at an estimated fare of ${fareEstimate} (cheapest serviceable provider). This action spends money.`
                  : `No live courier quote is available for order ${shortCode} yet — refresh the quote above before booking. This action spends money, so it will not run without a live fare.`}
                confirmLabel="Book Courier"
              />
            )}

            {/* Fallback Action: In-House Staff Assignment (only where riders exist) */}
            {allowInHouse && (
              <button
                type="button"
                onClick={() => onOpenAssignModal(order)}
                className="py-2.5 px-3.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 hover:text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Assign In-House Store Rider"
              >
                <UserCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>In-House</span>
              </button>
            )}
          </>
        ) : isInHouseTerminal ? (
          // An in-house rider was assigned from this branch terminal — there
          // is NO live third-party booking here, so there is nothing to
          // cancel and no money being spent. The order lifecycle (out for
          // delivery on actual handover) stays server/app-owned; assignment
          // alone is never claimed as pickup proof.
          <p className="w-full text-[11px] font-semibold text-neutral-400 leading-relaxed">
            In-house rider assigned from this terminal. Handover (out for
            delivery) is recorded through the order lifecycle — nothing was
            booked with a courier partner for this order.
          </p>
        ) : (
          <>
          {/* Cancel / Re-dispatch button (confirmed — kills a live booking) */}
          <button
            type="button"
            disabled={isRebooking || isDispatching || isCancelling}
            onClick={() => {
              if (isRebooking || isDispatching || isCancelling) return;
              setConfirmCancel(true);
            }}
            className="w-full py-2 rounded-xl bg-rose-950/40 hover:bg-rose-950/80 border border-rose-800/60 text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[44px]"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Cancel {activeProviderLabel} / Re-assign</span>
          </button>
          {confirmCancel && (
            <ConfirmDialog
              isOpen={true}
              onClose={() => {
                if (!cancelConfirmBusyRef.current) setConfirmCancel(false);
              }}
              onConfirm={async () => {
                if (
                  cancelConfirmBusyRef.current ||
                  isRebooking ||
                  isDispatching ||
                  isCancelling
                ) {
                  return;
                }
                cancelConfirmBusyRef.current = true;
                try {
                  await onCancelPorter(order.id);
                  setConfirmCancel(false);
                } finally {
                  cancelConfirmBusyRef.current = false;
                }
              }}
              title={`Cancel ${activeProviderLabel} booking?`}
              description={`This cancels the live courier for order ${shortCode} and reverts it to the Ready queue. The rider may already be en route.`}
              confirmLabel="Cancel Booking"
              isDestructive={true}
            />
          )}
          </>
        )}
      </div>
      )}
    </div>
  );
}

export default PorterDispatchCard;
