import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useOrders } from '@/hooks/useOrders';
import { useBranches } from '@/hooks/useBranches';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { manualBranchDispatch } from '@/services/porterDelivery';
import {
  ApiRequestError,
  dispatchProviderLabel as providerLabel,
  partnerFunctionsApi,
  type DispatchBookResult,
  type DispatchCancelResult,
  type DispatchFareConfirm,
  type DispatchManualLane,
  type DispatchQuoteResult,
  type DispatchProviderId,
} from '@/services/partnerFunctionsApi';
import { toast } from 'sonner';
import { logger } from '@/core/logging/logger';
import { isActiveDeliveryOrder, isDispatchQuoteExpired } from '@/features/delivery/utils/dispatchability';
import { formatDispatchFailureMessage } from '@/features/delivery/utils/formatDispatchFailure';
import { canWriteOrderStatusRole } from '@/features/orders/orderWriteRoles';
import type { Order } from '@/types';

export interface InHouseRiderInfo {
  name: string;
  phone: string;
  vehicleNumber?: string;
}

/**
 * DR7 gate plus the origin's provider preference. A gate opened by
 * /dispatch/rebook (rebookOverdue with a staff-chosen provider) must carry
 * that preference into the confirm tap, which re-enters /dispatch/book: the
 * server would otherwise fall back to cheapest-wins instead of the provider
 * staff picked. Book-origin gates never set it.
 */
type PendingFareConfirm = DispatchFareConfirm & {
  preferredProvider?: DispatchProviderId;
};

/**
 * What the queue page may claim about the delivery order feed. React Query
 * keeps `isLoading` true only until the first read settles, so an errored
 * feed is NOT loading — it is an error, and the page must say so instead of
 * rendering "No Delivery Orders In Queue" over a feed it never read.
 */
export type DeliveryFeedState = 'loading' | 'error' | 'ready';

/**
 * Copy for a dispatch refusal. A released booking whose remote cancellation is
 * unproven comes back as 409 DISPATCH_CANCEL_UNCONFIRMED with a
 * `staffActionRequired` sentence from the server; showing only `err.message`
 * loses the booking id and the dashboard step, so it is preferred when present
 * (dispatch.cancelPending.ts:118-155).
 */
export function dispatchRefusalCopy(err: unknown): {
  title: string;
  description: string;
  blockedOnUnconfirmedCancel: boolean;
} {
  if (err instanceof ApiRequestError && err.code === 'DISPATCH_CANCEL_UNCONFIRMED') {
    return {
      title: 'Cancellation not confirmed — no replacement rider booked',
      description:
        err.staffActionRequired ||
        err.message ||
        'Confirm the existing booking was cancelled in the courier dashboard first.',
      blockedOnUnconfirmedCancel: true,
    };
  }
  return {
    title: 'Rebook failed — no new courier dispatched.',
    description: err instanceof Error ? err.message : 'Could not reach the dispatcher.',
    blockedOnUnconfirmedCancel: false,
  };
}

function isAlreadyCancelledDispatchError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { status?: unknown; statusCode?: unknown; code?: unknown };
  return (
    (candidate.status === 409 || candidate.statusCode === 409) &&
    candidate.code === 'NOTHING_TO_CANCEL'
  );
}

export function deriveDeliveryFeedState(input: {
  isLoading: boolean;
  error: unknown;
}): DeliveryFeedState {
  if (input.isLoading) return 'loading';
  if (input.error) return 'error';
  return 'ready';
}

export function usePorterLogistics() {
  const { selectedBranchId } = useAppStore();
  // error/refetch are propagated verbatim so the queue page can render a
  // real failure panel with Retry instead of a false empty queue.
  const {
    orders = [],
    isLoading,
    error: ordersError,
    refetch: refetchOrders,
    updateOrderStatus,
  } = useOrders();
  const { branches = [] } = useBranches();
  const staffName = useAuthStore((s) => s.user?.name || s.user?.email) || 'Branch Staff';
  // Same server role matrix as the /dispatch/* routes: support,
  // regional_manager and customer may read the queue but the server refuses
  // their dispatch writes. Fail closed in the hook as well as the UI.
  const role = useAuthStore((s) => s.user?.role);
  const canWriteDispatch = canWriteOrderStatusRole(role);
  const denyDispatchWrite = useCallback(() => {
    toast.error('Your role cannot dispatch or cancel couriers.', {
      description: 'Ask a brand owner, developer, branch owner, or branch staff to manage dispatch.',
    });
  }, []);

  const [quotes, setQuotes] = useState<Record<string, DispatchQuoteResult>>({});
  const [loadingQuotes, setLoadingQuotes] = useState<Record<string, boolean>>({});
  const [dispatchingOrderIds, setDispatchingOrderIds] = useState<Record<string, boolean>>({});
  const [rebookingOrderIds, setRebookingOrderIds] = useState<Record<string, boolean>>({});
  // Synchronous guards run before React state commits, so double-taps within
  // one tick cannot pass a state-only check. Keep state mirrors for the cards.
  const rebookingRef = useRef<Record<string, boolean>>({});
  const cancellingRef = useRef<Set<string>>(new Set());
  const [cancellingOrderIds, setCancellingOrderIds] = useState<Record<string, boolean>>({});
  const cancelScopeGenerationRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Branch scope changes abandon the visible busy state for the old scope;
    // its late-finishing requests must not clear a newer scope's busy flag.
    const mounted = mountedRef;
    const scopeGeneration = cancelScopeGenerationRef;
    const cancelling = cancellingRef;
    return () => {
      scopeGeneration.current += 1;
      cancelling.current.clear();
      if (mounted.current) setCancellingOrderIds({});
    };
  }, [selectedBranchId]);
  // DR7: the server refused to book because the fare drifted past the
  // threshold — stored here so the card can ask staff to confirm the NEW fare.
  const [fareConfirms, setFareConfirms] = useState<Record<string, PendingFareConfirm>>({});
  // DR8: Porter has no API key — staff books in the Porter app and pastes
  // the order id back through the manual lane.
  const [manualLanes, setManualLanes] = useState<Record<string, DispatchManualLane>>({});
  const [pastingOrderIds, setPastingOrderIds] = useState<Record<string, boolean>>({});

  // Status this screen is currently showing for an order — sent as the
  // expectedStatus precondition the backend lane may enforce; the client
  // only carries the value, it does not enforce it.
  const currentStatusOf = useCallback(
    (orderId: string) => orders.find((o) => o.id === orderId)?.status,
    [orders]
  );

  // Filter only active delivery orders for branch. Fail-closed like the
  // KDS makeline: unroutable orders (no branchId) never render anywhere.
  const activeDeliveryOrders = useMemo(() => {
    return orders.filter((o) => isActiveDeliveryOrder(o, selectedBranchId));
  }, [orders, selectedBranchId]);

  // The branch directory this account can read, and a key that changes only
  // when it (or a pickup pin) actually changes. The queue page clamps a stale
  // persisted selection against the ids, and hands the key to each dispatch
  // card as the explicit retry signal for a quote that ran before the
  // directory loaded.
  const accessibleBranchIds = useMemo(() => branches.map((b) => b.id), [branches]);
  const branchDirectoryKey = useMemo(
    () =>
      branches
        .map((b) => `${b.id}:${b.coordinates?.lat ?? ''}:${b.coordinates?.lng ?? ''}`)
        .sort()
        .join('|'),
    [branches],
  );

  // Multi-provider quote (POST /dispatch/quote): pickup comes from the
  // branch record's real coordinates (never fabricated defaults); a missing
  // pin on either end throws client-side and lands in the "quote
  // unavailable" path below. serviceable:false (out of zone) is a cached
  // answer for 60s — it has no expiresAt.
  const fetchOrderQuote = useCallback(async (order: Order) => {
    const cached = quotes[order.id];
    const now = Date.now();
    const fresh =
      cached &&
      ((cached.serviceable !== false && !!cached.expiresAt && cached.expiresAt > now) ||
        (cached.serviceable === false && (cached.quotedAt || 0) + 60_000 > now));
    if (fresh || loadingQuotes[order.id]) return;

    setLoadingQuotes((prev) => ({ ...prev, [order.id]: true }));
    try {
      const branchId = (order as any).branchId || selectedBranchId;
      const branch = branches.find((b) => b.id === branchId);
      const coords = [
        branch?.coordinates?.lat,
        branch?.coordinates?.lng,
        order.deliveryAddress?.lat,
        order.deliveryAddress?.lng,
      ];
      const isRealPair = (lat: unknown, lng: unknown): boolean =>
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        Math.abs(lat) <= 90 &&
        Math.abs(lng) <= 180 &&
        // normalizeOrderDoc's num() turns a missing address pin into 0, and
        // 0,0 is the Gulf of Guinea, not a delivery. Refuse it.
        !(lat === 0 && lng === 0);
      if (!isRealPair(coords[0], coords[1]) || !isRealPair(coords[2], coords[3])) {
        throw new Error('Quote needs real pickup and drop coordinates — refusing to estimate from defaults.');
      }
      const q = await partnerFunctionsApi.dispatchQuote({
        pickupLat: coords[0] as number,
        pickupLng: coords[1] as number,
        dropLat: coords[2] as number,
        dropLng: coords[3] as number,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        orderId: order.id,
      });
      setQuotes((prev) => ({ ...prev, [order.id]: q }));
    } catch (err: any) {
      // Redacted id (full ids link logs to customer PII) + message only.
      logger.warn(`[PorterLogistics] Quote unavailable for order …${order.id.slice(-6)}`, {
        message: err?.message,
      });
    } finally {
      setLoadingQuotes((prev) => ({ ...prev, [order.id]: false }));
    }
  }, [quotes, loadingQuotes, branches, selectedBranchId]);

  // Shared /dispatch/book|rebook result routing: exactly one of —
  // 202 in-progress, fare-confirm gate, manual lane, or a real booking.
  // Status flips ONLY after the server confirms a booking (Loop 16/120).
  const applyDispatchResult = useCallback(
    async (
      orderId: string,
      res: DispatchBookResult,
      originPreferredProvider?: DispatchProviderId
    ): Promise<void> => {
      const shortCode = `#${orderId.slice(-6).toUpperCase()}`;

      // 202 in-flight body — the first tap's claim is still settling.
      if (res.error && typeof res.retryAfterMs === 'number') {
        toast.info('Dispatch already in progress — no second rider was booked.', {
          description: res.error,
        });
        return;
      }

      if (res.needsFareConfirm && typeof res.newFare === 'number') {
        setFareConfirms((prev) => ({
          ...prev,
          [orderId]: {
            provider: res.provider || 'porter',
            // The server omits quotedFare when it had no recorded baseline
            // (plain rebook). Keep that as null so the card says "no previous
            // fare" instead of inventing a ₹0 one.
            quotedFare: typeof res.quotedFare === 'number' ? res.quotedFare : null,
            newFare: res.newFare as number,
            delta: res.delta ?? 0,
            threshold: res.threshold ?? 0,
            message: res.message,
            // Only a rebook origin with a staff-chosen provider records one;
            // book-origin gates stay exactly as before.
            ...(originPreferredProvider ? { preferredProvider: originPreferredProvider } : {}),
          },
        }));
        toast.warning(`Fare changed to ₹${res.newFare} — confirm to book.`, {
          description: res.message,
        });
        return;
      }

      if (res.manual_action_required) {
        // The server resolved this order into the manual lane: the DR7 gate
        // (if any) is settled, so a stale confirm modal must not survive the
        // confirm→manual transition.
        setFareConfirms((prev) => {
          const next = { ...prev };
          delete next[orderId];
          return next;
        });
        setManualLanes((prev) => ({
          ...prev,
          [orderId]: {
            instructions:
              res.instructions ||
              'Book this order in the Porter app, then paste the Porter order id below.',
            pasteEndpoint: res.pasteEndpoint,
          },
        }));
        toast.info('Porter booking needed — book in the Porter app, then paste the details.', {
          description: res.instructions,
        });
        return;
      }

      // Booked (fresh booking or idempotent reuse of the stored summary).
      // NOTE — no client-side out_for_delivery write here: the server owns
      // the rider/dispatched fields (deliveryStatus 'dispatched') and a
      // BOOKING IS NOT PICKUP PROOF. Out for delivery is claimed through the
      // existing order lifecycle (actual handover), never inferred from a
      // saved rider name. The card switches to its dispatched UI via
      // riderName/deliveryStatus, so nothing is lost by not fabricating it.
      setFareConfirms((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
      setManualLanes((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });

      const label = providerLabel(res.provider);
      const bookedWho = res.riderName ? `${label} courier booked: ${res.riderName}` : `${label} dispatch active`;
      const failoverNote = res.failover
        ? ` — failed over from ${providerLabel(res.failover.from)} (cheapest was ${providerLabel(res.failover.cheapestProvider)})`
        : '';
      toast.success(bookedWho, {
        description: `${shortCode} · ${res.providerOrderId || ''}${res.reused ? ' · existing booking reused' : ''}${failoverNote}`,
      });
    },
    [],
  );

  // Dispatch the cheapest serviceable provider (POST /dispatch/book).
  // The card's confirm dialog already showed the quoted fare, so it is
  // passed as quotedFare — the server runs the DR7 delta check against it
  // and may come back with needsFareConfirm instead of a booking.
  const dispatchPorter = useCallback(
    async (order: Order) => {
      if (!canWriteDispatch) {
        denyDispatchWrite();
        return;
      }
      const q = quotes[order.id];
      // A quote is a timed offer. The card disables booking once it expires,
      // but the click can land after that moment (or another tab refreshed
      // nothing at all): refuse to spend money on a fare the provider no
      // longer stands behind, and force a fresh quote instead.
      if (isDispatchQuoteExpired(q)) {
        toast.error('Courier quote expired — refreshing it before booking.');
        void fetchOrderQuote(order);
        return;
      }
      // No live quote at all (never fetched, or fetched without a fare):
      // refuse. Booking with quotedFare undefined spends money the staff
      // never saw or confirmed — the same guard OrderDetailPage applies
      // (quote present + serviceable + numeric fare). Force a fresh quote
      // instead of booking blind.
      if (!q || q.serviceable !== true || typeof q.estimatedFare !== 'number') {
        toast.error('No live courier quote — refreshing it before booking.');
        void fetchOrderQuote(order);
        return;
      }
      setDispatchingOrderIds((prev) => ({ ...prev, [order.id]: true }));
      try {
        const quotedFare = q.estimatedFare;
        const res = await partnerFunctionsApi.dispatchBook({
          orderId: order.id,
          staffName,
          quotedFare,
          // The button names quote.winner — ask the server to try that provider
          // first (it still fails over to the next-ranked quote on failure).
          ...(q.winner ? { preferredProvider: q.winner } : {}),
        });
        await applyDispatchResult(order.id, res);
      } catch (err) {
        toast.error('Dispatch failed — no courier booked.', {
          description: formatDispatchFailureMessage(err, 'Could not reach the dispatcher.'),
        });
      } finally {
        setDispatchingOrderIds((prev) => ({ ...prev, [order.id]: false }));
      }
    },
    [quotes, staffName, applyDispatchResult, fetchOrderQuote, canWriteDispatch, denyDispatchWrite],
  );

  // DR7 confirm: re-book at the NEW fare the staff just approved. The
  // pending gate is cleared first so a second drift can set it again.
  // This is the confirm path for BOTH origins: a gate returned by
  // /dispatch/rebook is confirmed by re-entering /dispatch/book with
  // quotedFare + confirmFare (the backend re-runs the same drift check and its
  // own tests pin this retry), so the rebook guard is not run a second time.
  const confirmFareDispatch = useCallback(
    async (order: Order) => {
      if (!canWriteDispatch) {
        denyDispatchWrite();
        return;
      }
      const pending = fareConfirms[order.id];
      // Nothing pending (already dismissed/submitted): never call the booking
      // endpoint without the numeric fare staff actually approved.
      if (!pending) return;
      setFareConfirms((prev) => {
        const next = { ...prev };
        delete next[order.id];
        return next;
      });
      setDispatchingOrderIds((prev) => ({ ...prev, [order.id]: true }));
      try {
        const res = await partnerFunctionsApi.dispatchBook({
          orderId: order.id,
          staffName,
          quotedFare: pending.newFare,
          confirmFare: true,
          // A rebook-origin gate re-enters book with the provider staff chose;
          // book-origin gates have no preference and send nothing extra.
          ...(pending.preferredProvider ? { preferredProvider: pending.preferredProvider } : {}),
        });
        await applyDispatchResult(order.id, res);
      } catch (err) {
        toast.error('Booking failed at the confirmed fare.', {
          description: formatDispatchFailureMessage(err, 'Could not reach the dispatcher.'),
        });
      } finally {
        setDispatchingOrderIds((prev) => ({ ...prev, [order.id]: false }));
      }
    },
    [fareConfirms, staffName, applyDispatchResult, canWriteDispatch, denyDispatchWrite],
  );

  // Staff declined the fare change — drop the gate; a fresh dispatch
  // re-quotes and re-runs the DR7 check from scratch.
  const dismissFareConfirm = useCallback((orderId: string) => {
    setFareConfirms((prev) => {
      const next = { ...prev };
      delete next[orderId];
      return next;
    });
  }, []);

  // DR8 manual lane: persist the Porter-app booking staff made outside the
  // API. Server validates the id + tracking URL and binds both order maps.
  const savePorterManual = useCallback(
    async (orderId: string, porterOrderId: string, trackingUrl?: string) => {
      if (!canWriteDispatch) {
        denyDispatchWrite();
        throw new Error('Your role cannot manage courier dispatch.');
      }
      const pid = porterOrderId.trim();
      if (!pid) {
        toast.error('Porter order id is required.');
        return;
      }
      setPastingOrderIds((prev) => ({ ...prev, [orderId]: true }));
      try {
        const res = await partnerFunctionsApi.savePorterManualBooking({
          orderId,
          porterOrderId: pid,
          trackingUrl: trackingUrl?.trim() || undefined,
          staffName,
        });
        setManualLanes((prev) => {
          const next = { ...prev };
          delete next[orderId];
          return next;
        });
        // No client-side out_for_delivery write: the server-pasted booking
        // binds rider fields itself and is NOT pickup proof. Same rule as
        // /dispatch/book — handover claims live in the order lifecycle.
        toast.success(`Porter booking saved: ${res.porterOrderId}`, {
          description: `Order #${orderId.slice(-6).toUpperCase()} now tracked via Porter${
            res.reused ? ' · already saved' : ''
          }`,
        });
      } catch (err) {
        toast.error('Failed to save Porter booking', {
          description: err instanceof Error ? err.message : 'Could not reach the dispatcher.',
        });
        // Rethrow so the paste lane stays open for a retry — the server never
        // confirmed the booking, so a silent close would read as saved.
        throw err;
      } finally {
        setPastingOrderIds((prev) => {
          const next = { ...prev };
          delete next[orderId];
          return next;
        });
      }
    },
    [staffName, canWriteDispatch, denyDispatchWrite],
  );

  // Assign In-House Rider. Persists rider identity server-side via
  // POST /orders/manualDispatch (rider/dispatched fields) instead of a bare
  // status flip that loses who is carrying the order. Guarded against
  // double-assignment over a live courier booking.
  //
  // ASSIGNMENT IS NOT PICKUP PROOF: the server owns the rider/dispatched
  // fields (deliveryStatus 'dispatched', dispatchType 'manual_branch_terminal');
  // this hook does NOT write out_for_delivery from a saved rider name. The
  // in-house rider moves to out-for-delivery only through the existing order
  // lifecycle (actual handover). NOTE: backend atomic assignment hardening
  // (a UI check cannot atomically stop a concurrent courier booking) is a
  // separate Main-owned packet — reported honestly here.
  const assignInHouseRider = useCallback(async (orderId: string, rider: InHouseRiderInfo) => {
    if (!canWriteDispatch) {
      denyDispatchWrite();
      throw new Error('Your role cannot assign riders.');
    }
    const existing = orders.find((o) => o.id === orderId) as any;
    const deliveryStatus = existing?.deliveryStatus as string | undefined;
    // A riderName left on the doc by a CANCELLED courier (rider_cancelled /
    // no_riders_available / needs_review) is a stale name, not a live
    // assignment — switching to in-house must work there, or the card's own
    // "Switch to In-House Delivery" fallback can never succeed.
    const staleRider =
      existing?.needsRebook === true ||
      deliveryStatus === 'rider_cancelled' ||
      deliveryStatus === 'no_riders_available' ||
      deliveryStatus === 'needs_review';
    if (
      (existing?.riderName && !staleRider) ||
      deliveryStatus === 'dispatched' ||
      deliveryStatus === 'driver_allocated' ||
      deliveryStatus === 'in_transit'
    ) {
      toast.error('A courier is already assigned — refresh before re-assigning.');
      throw new Error('A courier is already assigned — refresh before re-assigning.');
    }
    try {
      await manualBranchDispatch({
        orderId,
        riderName: rider.name,
        riderPhone: rider.phone,
        staffName,
      });
      toast.success(`Assigned in-house rider ${rider.name} to order #${orderId.slice(-6).toUpperCase()}`);
    } catch (err) {
      logger.warn('dispatch.inhouse_failed', {
        orderId,
        message: err instanceof Error ? err.message : String(err),
      });
      toast.error('Failed to assign in-house rider');
      // Rethrow so the assignment modal can stay open, retain the typed
      // rider details and expose the real failure — a false close would read
      // as a confirmed rider who does not exist on the order.
      throw err;
    }
  }, [orders, staffName, canWriteDispatch, denyDispatchWrite]);

  // Cancel the active dispatch (POST /dispatch/cancel): Porter bookings go
  // through the Porter cancel flow, Borzo/Shadowfax release locally with a
  // dashboard-cancel reminder. Status flips only after the server confirms.
  //
  // The remote cancellation and the local 'ready' reset are TWO outcomes.
  // Once dispatchCancel resolves the courier booking is gone; a rejected
  // status reset (409 stale, offline, rules…) must never be reported as a
  // failed cancellation, which would hide a real cancellation and leave the
  // board showing a dispatched order with no live courier.
  const cancelPorter = useCallback(
    async (orderId: string): Promise<void> => {
      if (!canWriteDispatch) {
        denyDispatchWrite();
        return;
      }
      // Ref guard is synchronous; state alone still reads stale during a
      // double-tap or during the synchronous start of rebookPorter/rebookOverdue.
      if (
        cancellingRef.current.has(orderId) ||
        rebookingRef.current[orderId] ||
        rebookingOrderIds[orderId]
      ) {
        return;
      }
      const scopeGeneration = cancelScopeGenerationRef.current;
      cancellingRef.current.add(orderId);
      setCancellingOrderIds((prev) => ({ ...prev, [orderId]: true }));

      try {
        let res: DispatchCancelResult | undefined;
        try {
          res = await partnerFunctionsApi.dispatchCancel({ orderId, staffName });
        } catch (err) {
          if (isAlreadyCancelledDispatchError(err)) {
            // Another tab/staff member (or the first tap's request) already
            // cancelled it. Do NOT reset status to Ready (it may be a cancelled
            // or delivered order); just refresh the board's stale projection.
            try {
              await refetchOrders();
            } catch (refreshErr) {
              logger.warn('dispatch.cancel_already_cancelled_refresh_failed', refreshErr);
            }
            return;
          }
          // No cancellation was confirmed: the booking may still be live, so
          // this is the only path that may report a cancellation failure.
          toast.error('Failed to cancel courier booking', {
            description: err instanceof Error ? err.message : 'Could not reach the dispatcher.',
          });
          return;
        }
        if (!res) return;

        // The server confirmed the cancellation. Everything below is separate:
        // the booking is already released even if the status reset fails.
        setManualLanes((prev) => {
          const next = { ...prev };
          delete next[orderId];
          return next;
        });

        if (updateOrderStatus && typeof updateOrderStatus.mutateAsync === 'function') {
          try {
            const expectedStatus = currentStatusOf(orderId);
            await updateOrderStatus.mutateAsync({
              orderId,
              status: 'ready',
              ...(expectedStatus ? { expectedStatus } : {}),
            });
          } catch (err) {
            // Booking cancelled, status reset rejected. Say exactly that and
            // refresh the board so the stale dispatched card is replaced by the
            // server's real status instead of being acted on again.
            const detail =
              err instanceof Error && err.message
                ? err.message
                : 'Could not reset the order status.';
            logger.warn('dispatch.cancel_status_reset_failed', err);
            toast.warning('Courier booking cancelled, but the order status was not reset to Ready', {
              description: `${detail} The order may still show as dispatched — refresh the board before retrying.`,
            });
            try {
              await refetchOrders();
            } catch (refreshErr) {
              logger.warn('dispatch.cancel_status_refresh_failed', refreshErr);
            }
            if (res.staffActionRequired) {
              toast.warning('Confirm the cancellation with the courier', {
                description: res.staffActionRequired,
              });
            }
            return;
          }
        }

        toast.success(
          `${providerLabel(res.provider)} booking cancelled for order #${orderId.slice(-6).toUpperCase()}`,
          { description: res.message }
        );
        // P1-D: a provider without a cancel API only released the booking
        // locally. Say so, and point at the confirm step — the queue's own
        // card is what releases the block.
        if (res.staffActionRequired) {
          toast.warning('Confirm the cancellation with the courier', {
            description: res.staffActionRequired,
          });
        }
      } finally {
        // On scope change cleanup already cleared both ref and state; a late
        // completion from that old scope must not clear a new scope's entry.
        if (cancelScopeGenerationRef.current === scopeGeneration) {
          cancellingRef.current.delete(orderId);
          if (mountedRef.current) {
            setCancellingOrderIds((prev) => {
              if (!prev[orderId]) return prev;
              const next = { ...prev };
              delete next[orderId];
              return next;
            });
          }
        }
      }
    },
    [
      updateOrderStatus,
      staffName,
      currentStatusOf,
      refetchOrders,
      canWriteDispatch,
      denyDispatchWrite,
      rebookingOrderIds,
    ],
  );

  // P1-D: staff confirm the dashboard cancellation, releasing the block on a
  // replacement dispatch. POST /dispatch/cancel/confirm records who/when (and
  // the optional dashboard reference) on the order.
  const confirmDashboardCancel = useCallback(
    async (order: Order, note?: string) => {
      if (!canWriteDispatch) {
        denyDispatchWrite();
        throw new Error('Your role cannot confirm dispatch cancellations.');
      }
      try {
        const res = await partnerFunctionsApi.dispatchConfirmCancel({
          orderId: order.id,
          staffName,
          ...(note ? { note } : {}),
        });
        toast.success('Dashboard cancellation confirmed', {
          description: res.reused
            ? 'This cancellation was already confirmed — recorded details unchanged.'
            : 'A replacement rider can be booked now.',
        });
      } catch (err) {
        toast.error('Could not confirm the cancellation', {
          description:
            err instanceof Error ? err.message : 'Could not reach the dispatcher.',
        });
        // Rethrow so the card's confirm step can stay open on a real failure.
        throw err;
      }
    },
    [staffName, canWriteDispatch, denyDispatchWrite],
  );

  // Rebook (delivery_porter.md §4) — POST /dispatch/rebook re-enters the
  // cheapest-wins walk for an order whose previous driver cancelled or was
  // never found. Stale taps surface the server's NOT_REBOOKABLE refusal
  // instead of faking a booking. Same result routing as dispatchPorter
  // (booking / fare confirm / manual lane).
  const rebookPorter = useCallback(
    async (order: Order) => {
      if (!canWriteDispatch) {
        denyDispatchWrite();
        return;
      }
      rebookingRef.current[order.id] = true;
      setRebookingOrderIds((prev) => ({ ...prev, [order.id]: true }));
      try {
        const res = await partnerFunctionsApi.dispatchRebook({
          orderId: order.id,
          staffName,
        });
        await applyDispatchResult(order.id, res);
      } catch (err) {
        const refusal = dispatchRefusalCopy(err);
        toast.error(refusal.title, { description: refusal.description });
      } finally {
        delete rebookingRef.current[order.id];
        setRebookingOrderIds((prev) => {
          const next = { ...prev };
          delete next[order.id];
          return next;
        });
      }
    },
    [staffName, applyDispatchResult, canWriteDispatch, denyDispatchWrite],
  );

  // 8-minute no-acceptance: cancel the overdue booking, then rebook with the
  // staff-chosen provider (Porter) or the normal cheapest-wins walk. A provider
  // that only releases locally (staffActionRequired) stops here — booking a
  // second courier while the first may still be live is the failure this path
  // must never cause.
  const rebookOverdue = useCallback(
    async (order: Order, preferredProvider?: DispatchProviderId) => {
      if (!canWriteDispatch) {
        denyDispatchWrite();
        return;
      }
      rebookingRef.current[order.id] = true;
      setRebookingOrderIds((prev) => ({ ...prev, [order.id]: true }));
      try {
        const cancel = await partnerFunctionsApi.dispatchCancel({
          orderId: order.id,
          staffName,
        });
        if (cancel.staffActionRequired) {
          toast.warning('Cancel the booking in the courier dashboard first', {
            description: cancel.staffActionRequired,
          });
          return;
        }
        const res = await partnerFunctionsApi.dispatchRebook({
          orderId: order.id,
          staffName,
          ...(preferredProvider ? { preferredProvider } : {}),
        });
        await applyDispatchResult(order.id, res, preferredProvider);
      } catch (err) {
        const refusal = dispatchRefusalCopy(err);
        toast.error(refusal.title, { description: refusal.description });
      } finally {
        delete rebookingRef.current[order.id];
        setRebookingOrderIds((prev) => {
          const next = { ...prev };
          delete next[order.id];
          return next;
        });
      }
    },
    [staffName, applyDispatchResult, canWriteDispatch, denyDispatchWrite],
  );

  return {
    canWriteDispatch,
    deliveryOrders: activeDeliveryOrders,
    isLoading,
    error: ordersError,
    refetch: refetchOrders,
    accessibleBranchIds,
    branchDirectoryKey,
    quotes,
    loadingQuotes,
    dispatchingOrderIds,
    rebookingOrderIds,
    cancellingOrderIds,
    fareConfirms,
    manualLanes,
    pastingOrderIds,
    fetchOrderQuote,
    dispatchPorter,
    confirmFareDispatch,
    dismissFareConfirm,
    savePorterManual,
    assignInHouseRider,
    cancelPorter,
    rebookPorter,
    rebookOverdue,
    confirmDashboardCancel,
  };
}

export default usePorterLogistics;
