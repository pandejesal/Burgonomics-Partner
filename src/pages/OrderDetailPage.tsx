import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useOrder } from '@/hooks/useOrder';
import { useBranches } from '@/hooks/useBranches';
import {
  KOTPrintPreview,
  OrderStatusStepper,
  OrderCancelRefundModal,
  OrderStatusBadge,
  PetpoojaTestRunnerModal,
  DeliveryFeeUnverifiedWarning,
  CustomerContactActions,
} from '@/features/orders';
import {
  ArrowLeft,
  Printer,
  Bike,
  MapPin,
  ExternalLink,
  AlertTriangle,
  Copy,
  Check,
  RefreshCw,
  XCircle,
  Clock,
  FlaskConical,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '@/stores/authStore';
import {
  canCancelOrder,
  canReleaseOrderRefund,
  canWriteOrderStatus,
} from '@/features/orders/orderCancelRoles';
import { canRunPetpoojaTestRunner } from '@/features/orders/services/petpoojaTestRunnerService';
import { canReadBranchSecrets, readBranchSecrets } from '@/utils/branchSecrets';
import type { OrderStatus } from '@/types';
import { ConfirmDialog } from '../admin/components/Utilities';
import { DeliveryOtpModal } from '@/components/DeliveryOtpModal';
import { useQueryClient } from '@tanstack/react-query';
import { db } from '@/config/firebase';
import { doc, getDoc } from 'firebase/firestore';
import { partnerFunctionsApi, dispatchProviderLabel } from '@/services/partnerFunctionsApi';
import { formatDispatchFailureMessage } from '@/features/delivery/utils/formatDispatchFailure';
import { buildCancelRefundRequest, getRemainingRefundablePaise } from '@/utils/refundRequestIdentity';
import type { DispatchQuoteResult } from '@/services/partnerFunctionsApi';
import {
  PETPOOJA_KOT_FAILED_LABEL,
  PETPOOJA_KOT_UNCONFIRMED_LABEL,
  describePetpoojaSyncOutcome,
  gstDisplayFor,
  petpoojaKotFailed,
  petpoojaKotNeedsResolution,
} from '@/utils/orderContract';
import { PetpoojaKotResolver } from '@/features/orders/components/PetpoojaKotResolver';
import { RiderTrackingCard } from '@/features/delivery/components/RiderTrackingCard';
import {
  hasAssignedRider,
  hasBlockingRiderForCancel,
} from '@/features/delivery/riderEvidence';
import { isDispatchQuoteExpired } from '@/features/delivery/utils/dispatchability';
import { resolveOrderTrackingUrl } from '@/utils/orderContract';
import { isSafeTrackingUrl } from '@/utils/urlSafety';
import { navigateBackOrReplace } from '@/utils/backNavigation';

/**
 * The server reports a possibly-money-moved refund failure with code
 * REFUND_RECONCILIATION_REQUIRED (claim retained — see classifyRefundFailure
 * in functions razorpay.service.ts). Never call such a failure
 * "no money moved".
 */
export function isUncertainRefundError(err: unknown): boolean {
  const text =
    typeof err === 'string'
      ? err
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : '';
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  return (
    code === 'REFUND_RECONCILIATION_REQUIRED' ||
    /REFUND_RECONCILIATION_REQUIRED|outcome (is )?uncertain|reconcile before issuing another refund/i.test(
      text,
    )
  );
}

/** Case-insensitive terminal-cancelled check (`cancelled` or `CANCELLED`). */
function isCancelledOrderStatus(status: unknown): boolean {
  return typeof status === 'string' && status.toLowerCase() === 'cancelled';
}

export function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();

  const {
    order,
    isLoading,
    error: orderError,
    updateStatus,
    pushToPetpooja,
  } = useOrder(id || '');

  const [copiedId, setCopiedId] = useState(false);
  const [showKOTModal, setShowKOTModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showTestRunner, setShowTestRunner] = useState(false);
  // Loop 12/120: delivery handover requires the customer OTP — the stepper
  // must not flip delivery orders straight to DELIVERED (the OTP proof system
  // with lockout is otherwise bypassable by any staffer).
  const [showOtpModal, setShowOtpModal] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [isSyncingPetpooja, setIsSyncingPetpooja] = useState(false);
  /**
   * Order id this handler already CANCELLED. A retry (after a failed refund
   * leg) must skip the now-terminal cancel bump and go straight to the refund.
   */
  const cancelCompletedRef = useRef<string | null>(null);
  /** Synchronous re-entry guard for the Petpooja push (state alone is too slow). */
  const petpoojaSyncInFlightRef = useRef(false);

  // Server quote state: the authoritative dispatch quote replaces the old
  // client-side rate card, which fabricated a fare (₹40 base + ₹10/km) and
  // presented it as a live Porter quote.
  const [porterQuote, setPorterQuote] = useState<DispatchQuoteResult | null>(null);
  const [pendingFareConfirm, setPendingFareConfirm] = useState<{
    fare: number;
    provider?: DispatchQuoteResult['winner'];
  } | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);
  // Bumped by the explicit "Refresh quote" action; part of the quote effect's
  // dependencies so a failed or expired fetch can be retried on demand.
  const [quoteRefreshNonce, setQuoteRefreshNonce] = useState(0);
  const quoteExpired = isDispatchQuoteExpired(porterQuote);
  const { branches } = useBranches();
  const [isDispatchingPorter, setIsDispatchingPorter] = useState(false);
  // Loop: dispatch books a real paid courier — confirm first (same as the
  // PorterDispatchCard confirm; fare shown before commit).
  const [confirmPorterDispatch, setConfirmPorterDispatch] = useState(false);

  // Quote inputs as stable scalars — dep on the whole `order` object
  // refetched on every snapshot churn. Only a new order id, a changed
  // drop point, or resolved branch pickup justifies a fresh quote.
  const orderIdForQuote = order?.id;
  const dropLat = order?.deliveryAddress?.lat;
  const dropLng = order?.deliveryAddress?.lng;
  const pickupBranch = branches.find((b) => b.id === (order as any)?.branchId);
  const pickupLat = pickupBranch?.coordinates?.lat;
  const pickupLng = pickupBranch?.coordinates?.lng;
  // Test-runner outlet code: the server resolves the relay through the
  // outlet's Petpooja store code / restID, not the Firestore branch id.
  // Best-effort exact resolution, in order: a legacy code on the branch
  // doc, then brand-readable branch_secrets, then the staff store
  // directory's server-projected restId for this partnerBranchId. Falls
  // back to the order's branchId (the modal/server then refuses honestly
  // if it does not resolve) — never an invented code.
  const mayRunTestRunner = canRunPetpoojaTestRunner(user?.role);
  /**
   * POST /petpooja/pushOrder admits brand_owner/developer/branch_owner/
   * branch_staff only. The SAME list gates order-status writes, so reuse it:
   * the old unconditional button guaranteed a 403 for support/regional_manager.
   */
  const mayPushPetpooja = canWriteOrderStatus(user?.role);
  const [testOutletCode, setTestOutletCode] = useState<string | undefined>(undefined);
  const orderBranchIdForTest = (order as { branchId?: string } | undefined)?.branchId;
  useEffect(() => {
    if (!mayRunTestRunner || !orderBranchIdForTest) return undefined;
    const legacyCode = pickupBranch?.petpoojaStoreId?.trim();
    if (legacyCode) {
      setTestOutletCode(legacyCode);
      return undefined;
    }
    let active = true;
    void (async () => {
      try {
        if (canReadBranchSecrets(user?.role)) {
          const secrets = await readBranchSecrets(orderBranchIdForTest);
          const code = secrets?.petpoojaStoreId?.trim() || secrets?.restIDs?.[0]?.trim();
          if (active && code) {
            setTestOutletCode(code);
            return;
          }
        }
        const directory = await partnerFunctionsApi.listAdminStores();
        const match = (directory.stores ?? []).find(
          (entry) => entry.partnerBranchId === orderBranchIdForTest,
        );
        const restIdRaw = (match as unknown as { restId?: unknown } | undefined)?.restId;
        const code =
          (typeof match?.petpoojaRestId === 'string' && match.petpoojaRestId.trim()) ||
          (typeof restIdRaw === 'string' && restIdRaw.trim()) ||
          undefined;
        if (active && code) setTestOutletCode(code);
      } catch {
        // Unresolved stays unresolved — the fallback branchId is used and
        // the server's refusal (if any) surfaces per scenario.
      }
    })();
    return () => {
      active = false;
    };
    // pickupBranch identity churns with the branches query; the code only
    // depends on the outlet + role.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mayRunTestRunner, orderBranchIdForTest, user?.role]);
  const isDeliveryOrder =
    order?.orderType === 'delivery' || (order as any)?.fulfillment === 'delivery';

  useEffect(() => {
    if (!order || !isDeliveryOrder || !orderIdForQuote) return;
    setLoadingQuote(true);
    // Server-authoritative quote (multi-provider): pickup from the branch
    // record's real coordinates, drop from the order — missing pins fail
    // closed client-side before a request is sent, never a number without
    // server backing. A failure or serviceable:false renders honestly below;
    // the fabricated client rate card has been removed.
    if (![pickupLat, pickupLng, dropLat, dropLng].every((c) => typeof c === 'number' && Number.isFinite(c))) {
      setPorterQuote(null);
    setPendingFareConfirm(null);
      setLoadingQuote(false);
      return;
    }
    let stale = false;
    partnerFunctionsApi
      .dispatchQuote({
        pickupLat: pickupLat as number,
        pickupLng: pickupLng as number,
        dropLat: dropLat as number,
        dropLng: dropLng as number,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        orderId: orderIdForQuote,
      })
      .then((q) => {
        if (stale) return;
        setPorterQuote(q);
        setPendingFareConfirm(null);
        setLoadingQuote(false);
      })
      .catch((err) => {
        if (stale) return;
        setPorterQuote(null);
    setPendingFareConfirm(null);
        setLoadingQuote(false);
        // Never swallow: a missing quote looks identical to "free delivery".
        toast.error('Delivery quote failed', {
          description: err instanceof Error ? err.message : 'Could not reach the dispatcher.',
        });
      });
    // Out-of-order guard: a refetch (new drop pin / branch coordinates) must
    // not let the older request's response overwrite the newer one.
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderIdForQuote, dropLat, dropLng, pickupLat, pickupLng, isDeliveryOrder, quoteRefreshNonce]);

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-neutral-400">
        <Clock className="w-10 h-10 animate-spin mb-3 text-[#0E4825]" />
        <p className="text-sm font-bold">Loading order details...</p>
      </div>
    );
  }

  if (!order) {
    // Typed read failures are not "not found": permission-denied means the
    // order is outside the caller's scope, unavailable/network means the
    // backend could not answer, and only a doc that genuinely does not exist
    // (or a refusal with no typed code) claims it is gone. No raw internals
    // are exposed.
    const readCode = (orderError as { code?: string } | null)?.code;
    const retryable = readCode === 'unavailable' || readCode === 'network-request-failed';
    const denied = readCode === 'permission-denied';
    const heading = denied
      ? 'Order Outside Your Branch'
      : retryable
      ? 'Order Details Unreachable'
      : 'Order Not Found';
    const detail = denied
      ? 'This order belongs to a branch outside your assigned scope, or its outlet is unlinked.'
      : retryable
      ? 'Could not read this order right now. Check the connection and retry.'
      : 'The requested order ID may have been archived or deleted.';
    return (
      <div className="text-center py-20 bg-neutral-900/60 rounded-3xl border border-neutral-800 max-w-xl mx-auto my-12 p-8">
        <AlertTriangle className="w-12 h-12 text-amber-500 mx-auto mb-3" />
        <h2 className="text-lg font-black text-white">{heading}</h2>
        <p className="text-xs text-neutral-400 mt-1">{detail}</p>
        <div className="mt-5 inline-flex flex-wrap items-center justify-center gap-3">
          <Link
            to="/orders"
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#0E4825] text-emerald-300 font-bold text-xs rounded-xl shadow-sm"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Live Orders</span>
          </Link>
          {(retryable || denied) && (
            <button
              type="button"
              onClick={() => queryClient.invalidateQueries({ queryKey: ['order', id] })}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-neutral-800 border border-neutral-700 text-white font-bold text-xs rounded-xl"
            >
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  const shortCode =
    (order as any).shortCode ||
    (order as any).orderNumber ||
    order.id.slice(-6).toUpperCase();

  // Remaining refundable balance (captured − already refunded, via the shared
  // refundValidation math). After a partial refund the server refuses a
  // full-total refund, so cancel-and-refund must request only what is left —
  // and request nothing at all when the order is already fully refunded.
  const remainingRefundablePaise = getRemainingRefundablePaise(order);
  const refundFullyUsed = remainingRefundablePaise !== null && remainingRefundablePaise <= 0;
  const modalOrder =
    remainingRefundablePaise !== null &&
    remainingRefundablePaise !== Math.round((Number(order.total) || 0) * 100)
      ? { ...order, total: remainingRefundablePaise / 100 }
      : order;

  const handleCopyId = () => {
    // Clipboard API throws on insecure origins — toast a fallback instead
    // of an unhandled rejection.
    try {
      const done = navigator.clipboard.writeText(order.id);
      if (done && typeof (done as Promise<void>).then === 'function') {
        (done as Promise<void>)
          .then(() => {
            setCopiedId(true);
            setTimeout(() => setCopiedId(false), 2000);
          })
          .catch(() => {
            toast.error('Copy failed — long-press the order ID to copy it manually.');
          });
        return;
      }
    } catch {
      toast.error('Copy failed — long-press the order ID to copy it manually.');
      return;
    }
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 2000);
  };

  const handleStatusChange = async (nextStatus: OrderStatus) => {
    // Delivery handover needs customer-possession proof: route through the
    // OTP modal (server verifies + flips to DELIVERED). Takeaway/dine-in
    // complete in person, so the stepper path stays.
    if (
      nextStatus === 'delivered' &&
      order &&
      (order.orderType === 'delivery' || (order as any).fulfillment === 'delivery')
    ) {
      setShowOtpModal(true);
      return;
    }
    setIsUpdatingStatus(true);
    try {
      if (updateStatus && typeof updateStatus.mutateAsync === 'function') {
        await updateStatus.mutateAsync({
          status: nextStatus,
          // Precondition: what this screen is showing — sent as the
          // expectedStatus precondition for the backend lane; the client
          // only carries the value.
          ...(order ? { expectedStatus: order.status } : {}),
        });
      }
      toast.success(`Order status advanced to ${nextStatus.toUpperCase()}`);
    } catch {
      // useOrder's updateStatus onError already emits the single error toast
      // (and refreshes stale 409 conflicts); never double-toast here.
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleCancelAndRefund = async (reason: string, notes: string, shouldRefund: boolean) => {
    // Fail closed: without a usable mutation there is no cancellation -
    // never fall through to the success toast or the refund release below.
    if (!updateStatus || typeof updateStatus.mutateAsync !== 'function') {
      const err = new Error('Order status update is unavailable - cancellation was not attempted.');
      toast.error('Failed to cancel order - no changes were made.', { description: err.message });
      throw err;
    }
    // Retry-after-refund-failure: the first attempt CANCELLED the order and
    // only the refund leg failed. Re-running the cancel bump now answers 409
    // (the order is terminal), and the old copy ("no changes were made") was
    // false AND returned before the refund, so the refund could never be
    // retried from this screen. Once this handler has cancelled THIS order —
    // or the order already reads cancelled on the server — a retry goes
    // straight to the refund leg.
    const cancelKey = order?.id ?? '';
    const alreadyCancelled =
      cancelCompletedRef.current === cancelKey || isCancelledOrderStatus(order?.status);
    let orderCancelledBeforeRefund = alreadyCancelled;
    if (!alreadyCancelled) {
      try {
        await updateStatus.mutateAsync({
          status: 'cancelled',
          cancellationReason: notes ? `${reason}: ${notes}` : reason,
          // Precondition: the status this screen is showing.
          ...(order ? { expectedStatus: order.status } : {}),
        });
        cancelCompletedRef.current = cancelKey;
      } catch (err) {
        // Timeout-after-commit: the cancel POST can commit server-side even
        // though the response timed out (a blind retry then 409s). Verify the
        // authoritative Firestore doc before declaring cancellation failed —
        // never strand the refund leg when the server already cancelled it.
        let confirmedCancelled = false;
        try {
          const freshSnap = await getDoc(doc(db, 'orders', order.id));
          confirmedCancelled =
            freshSnap.exists() &&
            isCancelledOrderStatus((freshSnap.data() as Record<string, unknown>)?.status);
        } catch {
          confirmedCancelled = false;
        }
        if (!confirmedCancelled) {
          toast.error('Failed to cancel order - cancellation was not confirmed.');
          throw err;
        }
        cancelCompletedRef.current = cancelKey;
        orderCancelledBeforeRefund = true;
      }
    }

    // Refund is a SEPARATE server round-trip (POST /payments/refund,
    // requireRole brand/developer/support) — cancelling never moves money.
    // Failure here is loud and specific: the order IS cancelled, the refund
    // is NOT.
    if (!shouldRefund) {
      toast.success(`Order cancelled (${reason}).`);
      return;
    }

    // Refund disabled at zero remaining balance: the cancellation has already
    // succeeded above, so never send a refund the server would refuse.
    if (refundFullyUsed) {
      toast.error('Order cancelled, but NO refund was issued.', {
        description:
          'This order is already fully refunded — there is no remaining balance to refund.',
      });
      return;
    }

    const request = buildCancelRefundRequest(
      order,
      reason,
      remainingRefundablePaise !== null ? { remainingPaise: remainingRefundablePaise } : undefined,
    );
    if (!request) {
      toast.error('Order cancelled, but NO refund was issued.', {
        description:
          'No Razorpay payment id is recorded on this order — a brand admin must locate the capture and release the refund manually.',
      });
      return;
    }

    try {
      const res = await partnerFunctionsApi.releaseRefund(request);
      if (orderCancelledBeforeRefund) {
        toast.info('Order was already cancelled — refund is now being processed.');
      }
      toast.success(
        `${orderCancelledBeforeRefund ? 'Refund released via Razorpay (order was already cancelled)' : 'Order cancelled and refund released via Razorpay'}${
          (res as any)?.reused ? ' (already processed — idempotent replay)' : ''
        }.`,
        { description: `Refund ID: ${(res as any)?.id ?? 'confirmed'}` }
      );
      queryClient.invalidateQueries({ queryKey: ['order', order.id] });
    } catch (err) {
      toast.error(
        isUncertainRefundError(err)
          ? 'Order cancelled — refund outcome uncertain — reconcile before retrying.'
          : 'Order cancelled, but the refund FAILED — no money moved.', {
        description:
          err instanceof Error
            ? err.message
            : 'Retry from Payments, or ask a brand admin to release it.',
      });
      throw err;
    }
  };

  const handlePetpoojaSync = async () => {
    if (petpoojaSyncInFlightRef.current) return;
    petpoojaSyncInFlightRef.current = true;
    setIsSyncingPetpooja(true);
    try {
      let result: { success?: boolean } | null = null;
      if (pushToPetpooja && typeof pushToPetpooja.mutateAsync === 'function') {
        result = (await pushToPetpooja.mutateAsync()) as { success?: boolean } | null;
      }
      // `{ success: true }` is not print proof: the server also returns true for
      // a deduped push and for an id-less acceptance parked as
      // accepted_unconfirmed. Report what actually happened.
      const outcome = describePetpoojaSyncOutcome(order, result);
      if (outcome.tone === 'success') {
        toast.success(outcome.title, { description: outcome.description });
      } else if (outcome.tone === 'info') {
        toast.info(outcome.title, { description: outcome.description });
      } else if (outcome.tone === 'warning') {
        toast.warning(outcome.title, { description: outcome.description });
      } else {
        toast.error(outcome.title, { description: outcome.description });
      }
    } catch (err) {
      toast.error('Petpooja sync failed', {
        description:
          err instanceof Error && err.message
            ? err.message
            : 'Nothing is proven about this ticket — check the Petpooja printer.',
      });
    } finally {
      petpoojaSyncInFlightRef.current = false;
      setIsSyncingPetpooja(false);
    }
  };

  const handleDispatchCourier = async () => {
    if (isDispatchingPorter) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      toast.error("You're offline — booking not attempted. Reconnect and retry.");
      return;
    }
    // One live booking per order. The old button re-ran the legacy Porter
    // booking on every tap with a fresh idempotency key, spending money twice.
    if (
      order.porterOrderId ||
      order.borzoOrderId ||
      order.shadowfaxOrderId ||
      order.dispatchOrderId ||
      order.hasLiveCourierBooking === true ||
      order.deliveryStatus === 'dispatched' ||
      order.deliveryStatus === 'in_transit'
    ) {
      toast.error('A courier is already booked for this order. Cancel it before re-booking.');
      return;
    }
    if (
      !porterQuote ||
      porterQuote.serviceable !== true ||
      typeof porterQuote.estimatedFare !== 'number'
    ) {
      toast.error('No live courier quote. Refresh the quote or dispatch from the Delivery Queue.');
      return;
    }
    // The quote is a timed offer: the button is disabled at render, but the
    // clock can cross expiresAt before the confirm lands.
    if (isDispatchQuoteExpired(porterQuote)) {
      toast.error('The courier quote has expired. Refresh it before dispatching.');
      return;
    }
    // The confirmation dialog shows the multi-provider quote; book that same
    // quote (cheapest serviceable provider), not the legacy Porter-only rail.
    setIsDispatchingPorter(true);
    const matchesPendingConfirm =
      pendingFareConfirm !== null &&
      pendingFareConfirm.fare === porterQuote.estimatedFare &&
      (pendingFareConfirm.provider ?? undefined) === (porterQuote.winner ?? undefined);
    if (matchesPendingConfirm) {
      setPendingFareConfirm(null);
    }
    try {
      const result = await partnerFunctionsApi.dispatchBook({
        orderId: order.id,
        staffName: user?.name || user?.email || 'Branch Staff',
        quotedFare: porterQuote.estimatedFare,
        ...(matchesPendingConfirm ? { confirmFare: true } : {}),
        ...(porterQuote.winner ? { preferredProvider: porterQuote.winner } : {}),
      });
      if (result.needsFareConfirm) {
        // The fare moved since the quote. Show the new number on the card and
        // make staff tap again: the retry sends it as quotedFare with
        // confirmFare: true (and the gate provider as preferredProvider via
        // porterQuote.winner), so the confirmation is against the fare and
        // provider actually displayed.
        if (typeof result.newFare === 'number') {
          const gateProvider =
            result.provider ??
            (result as { winner?: DispatchQuoteResult['winner'] }).winner;
          const resolvedProvider = gateProvider ?? porterQuote.winner;
          setPorterQuote((prev) =>
            prev
              ? {
                  ...prev,
                  estimatedFare: result.newFare as number,
                  ...(gateProvider ? { winner: gateProvider } : {}),
                }
              : prev,
          );
          setPendingFareConfirm({
            fare: result.newFare,
            ...(resolvedProvider ? { provider: resolvedProvider } : {}),
          });
        }
        toast.warning(
          `Fare changed to ₹${result.newFare ?? '—'} (was ₹${result.quotedFare ?? porterQuote.estimatedFare}). Review the new fare and tap Dispatch again.`,
        );
        return;
      }
      if (result.manual_action_required) {
        toast.info(result.message || result.instructions || 'Book this courier manually, then paste the booking id.');
        return;
      }
      if (result.error) {
        toast.info(result.error);
        return;
      }
      const resolvedProvider = result.provider ?? porterQuote.winner;
      const providerLabel = resolvedProvider ? dispatchProviderLabel(resolvedProvider) : 'Courier';
      toast.success(`${providerLabel} rider ${result.riderName || 'assigned'}`, {
        description: result.trackingUrl
          ? 'Rider details and tracking were recorded on the order.'
          : undefined,
      });
      void queryClient.invalidateQueries({ queryKey: ['order', order.id] });
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
    } catch (err) {
      toast.error(formatDispatchFailureMessage(err, 'Courier dispatch failed — no rider was booked.'));
    } finally {
      setIsDispatchingPorter(false);
    }
  };

  const isDelivery = order.orderType === 'delivery';
  const isTakeaway = order.orderType === 'takeaway';
  const isDineIn = order.orderType === 'dinein';
  // Cancelling while a rider is booked leaves a live paid booking and flips the
  // customer tracker to cancelled mid-delivery. Staff must cancel the courier
  // booking first (Delivery Queue), then cancel the order.
  // A parked/dead dispatch keeps its old provider ids for reconciliation;
  // those stale ids must not disable cancellation of an order with no rider,
  // but an explicit in-house rider still blocks even if a park flag lingers.
  const courierInFlight = hasBlockingRiderForCancel(
    order as unknown as Record<string, unknown>,
  );
  const cancelDisabledReason = courierInFlight
    ? 'Cancel the live courier booking in the Delivery Queue before cancelling this order.'
    : null;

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
    'Store Pickup';

  // MT-23: explicit route origin — a desktop/POS terminal has no GPS fix, so
  // `maps/dir/?api=1&destination=…` alone opens with no starting point. When
  // the order carries branch/store coords we plot the kitchen→customer route.
  // Absent/malformed coords fall back to Google's own origin prompt.
  const rawOrder = order as any;
  const branchLat = rawOrder.branchCoordinates?.lat ?? rawOrder.store?.lat ?? pickupLat;
  const branchLng = rawOrder.branchCoordinates?.lng ?? rawOrder.store?.lng ?? pickupLng;
  const hasBranchOrigin =
    typeof branchLat === 'number' &&
    typeof branchLng === 'number' &&
    Number.isFinite(branchLat) &&
    Number.isFinite(branchLng);
  const mapsOriginParam = hasBranchOrigin ? `&origin=${branchLat},${branchLng}` : '';

  // Rider truth for the tracking section: a stale riderName is not a rider,
  // and an unsafe tracking URL is never rendered as a link.
  const riderAssigned = hasAssignedRider(order);
  const orderTrackingUrl = resolveOrderTrackingUrl(order);
  const safeOrderTrackingUrl =
    orderTrackingUrl && isSafeTrackingUrl(orderTrackingUrl) ? orderTrackingUrl : null;

  // GST truth for this order (owner decision 2026-12-16). New orders ADD 5% GST
  // at checkout on food + packaging; legacy orders include it in the price.
  // Printing "included" for an added tax understated what the customer paid.
  const gstDisplay = gstDisplayFor(order);

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-16">
      {/* Top Header & Breadcrumbs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 sm:p-5 rounded-2xl bg-neutral-900 border border-neutral-800 shadow-md">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigateBackOrReplace(navigate, '/orders')}
            className="p-2.5 rounded-xl bg-neutral-950 border border-neutral-700 text-neutral-400 hover:text-white transition-colors cursor-pointer"
            title="Back to Orders Stream"
            aria-label="Back to Orders Stream"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                Order #{shortCode}
              </h1>
              <button
                type="button"
                onClick={handleCopyId}
                className="grid h-11 w-11 place-items-center rounded text-neutral-400 hover:text-white cursor-pointer"
                title="Copy Full Order ID"
                aria-label={copiedId ? 'Order ID copied to clipboard' : 'Copy full order ID'}
              >
                {copiedId ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
            <p className="text-xs text-neutral-400 flex items-center gap-2 mt-0.5">
              <span>{order.branchName || 'Burgonomics Store'}</span>
              <span>•</span>
              <span className="capitalize">{order.orderType}</span>
            </p>
          </div>
        </div>

        {/* Top Action Buttons */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Thermal KOT Print */}
          <button
            type="button"
            onClick={() => setShowKOTModal(true)}
            className="flex items-center gap-1.5 min-h-11 px-3.5 py-2 rounded-xl bg-neutral-950 border border-neutral-700 hover:bg-neutral-800 text-white font-bold text-xs shadow-xs transition-colors cursor-pointer"
          >
            <Printer className="w-4 h-4 text-[#FF6600]" />
            <span>Print KOT</span>
          </button>

          {/* Petpooja Sync Button — only for the roles the server admits. */}
          {mayPushPetpooja ? (
            <button
              type="button"
              disabled={isSyncingPetpooja}
              onClick={handlePetpoojaSync}
              className="flex items-center gap-1.5 min-h-11 px-3.5 py-2 rounded-xl bg-neutral-950 border border-neutral-700 hover:bg-neutral-800 text-neutral-300 hover:text-white font-bold text-xs transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncingPetpooja ? 'animate-spin' : ''}`} />
              <span>{order.petpoojaOrderId ? 'Re-sync POS' : 'Sync Petpooja'}</span>
            </button>
          ) : (
            <span className="flex items-center gap-1.5 px-3 py-2 text-[11px] font-bold text-neutral-500">
              Your role cannot push to the POS (read-only).
            </span>
          )}

          {/* Ambiguous KOT: never a plain "pending" badge. A paid order whose
              ticket may never have printed has to be visible on this screen. */}
          {petpoojaKotNeedsResolution(order) && (
            <span className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-950/60 border border-amber-700/60 text-amber-300 font-bold text-[11px]">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>
                {petpoojaKotFailed(order) ? PETPOOJA_KOT_FAILED_LABEL : PETPOOJA_KOT_UNCONFIRMED_LABEL}
              </span>
            </span>
          )}

          {/* Petpooja Test Runner — the relay creates synthetic orders/KOTs in
              the live integration, so it is a development tool only. Never
              ship it to a production bundle. Role-gated to the SAME roles
              the server admits (branch_staff deliberately excluded). */}
          {import.meta.env.DEV && mayRunTestRunner && (
            <button
              type="button"
              onClick={() => setShowTestRunner(true)}
              className="flex items-center gap-1.5 min-h-11 px-3.5 py-2 rounded-xl bg-neutral-950 border border-neutral-700 hover:bg-neutral-800 text-neutral-300 hover:text-white font-bold text-xs transition-colors cursor-pointer"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>Petpooja Test Lab</span>
            </button>
          )}

          {/* Cancel Order — gated by the SAME shared role matrix the modal
              enforces: support/regional_manager can open /orders but the
              server refuses their cancel, so offering the button only led to
              a dead-end authorization wall. Unauthorized roles see a truthful
              read-only view with no destructive option.
              Exception: an ALREADY-cancelled order with a remaining refundable
              gateway balance stays reachable so a cancelled order whose refund
              failed (or timed out) can retry the refund leg — only for roles
              the modal and server both admit to cancel/refund. */}
          {((!isCancelledOrderStatus(order.status) && order.status !== 'delivered') ||
            (isCancelledOrderStatus(order.status) &&
              remainingRefundablePaise !== null &&
              remainingRefundablePaise > 0 &&
              !refundFullyUsed &&
              canReleaseOrderRefund(user?.role))) &&
            canCancelOrder(user?.role) && (
              <>
                <button
                  type="button"
                  onClick={() => setShowCancelModal(true)}
                  disabled={courierInFlight}
                  aria-describedby={
                    cancelDisabledReason ? 'cancel-order-disabled-reason' : undefined
                  }
                  className="flex items-center gap-1.5 min-h-11 px-3.5 py-2 rounded-xl bg-rose-950/60 hover:bg-rose-900 border border-rose-800/60 text-rose-300 font-bold text-xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <XCircle className="w-4 h-4" />
                  <span>Cancel / Refund</span>
                </button>
                {cancelDisabledReason && (
                  <p
                    id="cancel-order-disabled-reason"
                    className="basis-full text-[11px] font-semibold text-rose-300"
                  >
                    {cancelDisabledReason}
                  </p>
                )}
              </>
            )}
        </div>
      </div>

      {/* P1-K: an ambiguous KOT can only be settled by a human looking at the
          outlet's printer. Offered only for those states, and only to roles the
          server accepts on POST /petpooja/resolveKot. */}
      {petpoojaKotNeedsResolution(order) && (
        <PetpoojaKotResolver
          failed={petpoojaKotFailed(order)}
          orderId={order.id}
          role={user?.role}
          theme="app"
          onResolve={(params) => partnerFunctionsApi.resolvePetpoojaKot(params)}
          onResolved={() => {
            queryClient.invalidateQueries({ queryKey: ['order', id] });
            queryClient.invalidateQueries({ queryKey: ['orders'] });
          }}
        />
      )}

      {/* Order Status Stepper */}
      <OrderStatusStepper
        currentStatus={order.status}
        orderType={order.orderType}
        onUpdateStatus={handleStatusChange}
        isSubmitting={isUpdatingStatus}
        order={order}
        readOnly={!canWriteOrderStatus(user?.role)}
      />

      {/* Main Grid: Order Details & Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 Columns: Items & Bill Calculation */}
        <div className="lg:col-span-2 space-y-6">
          {/* Items Summary Table */}
          <div className="p-5 rounded-2xl bg-neutral-900 border border-neutral-800 space-y-4">
            <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
              <h2 className="text-sm font-black uppercase tracking-wider text-white">
                Ordered Items ({order.items?.length || 0})
              </h2>
              <OrderStatusBadge status={order.status} />
            </div>

            <div className="divide-y divide-neutral-850">
              {(order.items || []).map((item, idx) => {
                const itemTotal = item.quantity * item.price;
                const modifiers = (item as any).modifiers || (item as any).addons || [];

                return (
                  <div key={idx} className="py-3 flex items-start justify-between gap-3">
                    <div>
                      <p className="font-bold text-white text-sm">
                        <span className="font-mono text-[#FF6600] mr-2">x{item.quantity}</span>
                        {item.name}
                      </p>
                      {modifiers.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {modifiers.map((mod: string, mIdx: number) => (
                            <span
                              key={mIdx}
                              className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-orange-950/60 border border-orange-800/40 text-orange-300"
                            >
                              + {mod}
                            </span>
                          ))}
                        </div>
                      )}
                      {(item as any).specialInstructions && (
                        <p className="text-[11px] text-red-400 font-bold mt-1">
                          * Note: {(item as any).specialInstructions}
                        </p>
                      )}
                    </div>

                    <div className="text-right font-mono">
                      <p className="font-black text-white text-sm">₹{itemTotal}</p>
                      <p className="text-[11px] text-neutral-500">₹{item.price} each</p>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Special Instructions */}
            {order.specialInstructions && (
              <div className="p-3 rounded-xl bg-neutral-950 border border-neutral-800 text-xs text-neutral-300">
                <span className="font-bold text-amber-400 block mb-0.5">Chef Instructions:</span>
                <p>{order.specialInstructions}</p>
              </div>
            )}

            {/* Cash fee warning: the courier quote could not be verified. */}
            <DeliveryFeeUnverifiedWarning order={order} />

            {/* Pricing Math Summary */}
            <div className="p-4 rounded-xl bg-neutral-950 border border-neutral-800 space-y-2 text-xs text-neutral-400">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="font-mono text-white">
                  {typeof order.subtotal === 'number' && Number.isFinite(order.subtotal)
                    ? `₹${order.subtotal}`
                    : '—'}
                </span>
              </div>
              {order.packagingFee ? (
                <div className="flex justify-between">
                  <span>Packaging Fee</span>
                  <span className="font-mono text-white">₹{order.packagingFee}</span>
                </div>
              ) : null}
              {order.discount ? (
                <div className="flex justify-between text-emerald-400">
                  <span>Discount</span>
                  <span className="font-mono">-₹{order.discount}</span>
                </div>
              ) : null}
              <div className="flex justify-between">
                <span>{gstDisplay.label}</span>
                <span className="font-mono text-white">₹{gstDisplay.amount}</span>
              </div>
              {order.deliveryFee ? (
                <div className="flex justify-between">
                  <span>Delivery Fee</span>
                  <span className="font-mono text-white">₹{order.deliveryFee}</span>
                </div>
              ) : null}
              <div className="flex justify-between pt-2 border-t border-neutral-800 text-base font-black text-white">
                <span>Grand Total</span>
                <span className="font-mono text-[#FF6600]">₹{order.total}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right 1 Column: Customer, Delivery, & Logistics */}
        <div className="space-y-6">
          {/* Customer Profile Card */}
          <div className="p-5 rounded-2xl bg-neutral-900 border border-neutral-800 space-y-4">
            <h3 className="text-xs font-black uppercase tracking-wider text-neutral-400">
              Customer Information
            </h3>

            <div>
              <p className="font-bold text-white text-sm">{order.customerName}</p>
              <p className="font-mono text-xs text-neutral-400 mt-0.5">
                {order.customerPhone?.trim() || 'No customer number yet'}
              </p>
            </div>

            {/* 1-Tap Quick Contact — only real numbers, and wa.me gets the
                country prefix a bare 10-digit Indian number needs. */}
            <CustomerContactActions phone={order.customerPhone} />
          </div>

          {/* Fulfillment & Delivery Card */}
          <div className="p-5 rounded-2xl bg-neutral-900 border border-neutral-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-black uppercase tracking-wider text-neutral-400">
                Fulfillment Type
              </h3>
              {isDelivery && (
                <span className="px-2 py-0.5 rounded bg-orange-950 text-orange-400 font-bold text-[10px] uppercase">
                  Delivery
                </span>
              )}
              {isTakeaway && (
                <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold text-[10px] uppercase">
                  Takeaway
                </span>
              )}
              {isDineIn && (
                <span className="px-2 py-0.5 rounded bg-cyan-950 text-cyan-400 font-bold text-[10px] uppercase">
                  Dine-In (T-{order.tableNumber || '01'})
                </span>
              )}
            </div>

            {isDelivery && order.deliveryAddress && (
              <div className="space-y-2 text-xs">
                <div className="flex items-start gap-2 text-neutral-300">
                  <MapPin className="w-4 h-4 text-orange-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-medium">{addressText}</p>
                  </div>
                </div>

                {order.deliveryAddress?.lat && order.deliveryAddress?.lng && (
                  <a
                    href={`https://www.google.com/maps/dir/?api=1${mapsOriginParam}&destination=${order.deliveryAddress.lat},${order.deliveryAddress.lng}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center gap-1 text-[11px] font-bold text-[#FF6600] hover:underline"
                  >
                    <span>Open in Google Maps</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            )}

            {/* Porter Delivery Dispatch Section - only roles the server admits
                to /dispatch/quote|book may spend money on a rider. */}
            {isDelivery && canWriteOrderStatus(user?.role) && (
              <div className="pt-3 border-t border-neutral-800 space-y-2">
                {/* Courier Quote: server-authoritative multi-provider quote.
                    The client-side Porter rate card (fabricated ₹40 + ₹10/km)
                    has been removed — anything that is not a server-backed
                    number renders as unavailable, never "Available". */}
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-neutral-400">Courier Quote:</span>
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-emerald-400 font-bold text-right">
                      {loadingQuote
                        ? 'Fetching quote...'
                        : quoteExpired
                          ? `Quote expired${
                              typeof porterQuote?.estimatedFare === 'number'
                                ? ` (was ₹${porterQuote.estimatedFare})`
                                : ''
                            }`
                          : porterQuote?.serviceable === true &&
                              typeof porterQuote.estimatedFare === 'number'
                            ? [
                                `₹${porterQuote.estimatedFare} via ${dispatchProviderLabel(porterQuote.winner)}`,
                                typeof porterQuote.estimatedPickupMinutes === 'number'
                                  ? `(${porterQuote.estimatedPickupMinutes}m)`
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' ')
                            : porterQuote?.serviceable === false
                              ? porterQuote.message || porterQuote.reason || 'Out of dispatch zone'
                              : 'Quote unavailable'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setQuoteRefreshNonce((n) => n + 1)}
                      disabled={loadingQuote}
                      className="shrink-0 inline-flex min-h-8 items-center gap-1 px-2 rounded-lg border border-neutral-700 text-[10px] font-bold text-neutral-300 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingQuote ? 'animate-spin' : ''}`} />
                      <span>Refresh quote</span>
                    </button>
                  </div>
                </div>

                {quoteExpired && (
                  <p className="text-[11px] font-semibold text-amber-300">
                    This quote has expired. Refresh it before dispatching so the fare you confirm
                    is the fare that is charged.
                  </p>
                )}

                <button
                  type="button"
                  disabled={
                    isDispatchingPorter ||
                    order.status === 'delivered' ||
                    order.status === 'cancelled' ||
                    order.hasLiveCourierBooking === true ||
                    Boolean(
                      order.porterOrderId ||
                        order.borzoOrderId ||
                        order.shadowfaxOrderId ||
                        order.dispatchOrderId,
                    ) ||
                    porterQuote?.serviceable !== true ||
                    quoteExpired
                  }
                  onClick={() => setConfirmPorterDispatch(true)}
                  className="w-full py-2.5 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-md transition-all cursor-pointer disabled:opacity-50 min-h-[44px]"
                >
                  <Bike className="w-4 h-4" />
                  <span>
                    {isDispatchingPorter
                      ? 'Dispatching...'
                      : order.hasLiveCourierBooking ||
                          order.porterOrderId ||
                          order.borzoOrderId ||
                          order.shadowfaxOrderId ||
                          order.dispatchOrderId
                        ? 'Courier already booked'
                        : quoteExpired
                          ? 'Quote expired — refresh'
                          : porterQuote?.serviceable === true
                            ? porterQuote.winner
                              ? `Dispatch via ${dispatchProviderLabel(porterQuote.winner)}`
                              : 'Dispatch via Courier'
                            : 'Courier quote unavailable'}
                  </span>
                </button>
                {confirmPorterDispatch && (
                  <ConfirmDialog
                    isOpen={true}
                    onClose={() => setConfirmPorterDispatch(false)}
                    onConfirm={() => {
                      setConfirmPorterDispatch(false);
                      void handleDispatchCourier();
                    }}
                    title="Dispatch courier rider?"
                    description={`This books a real paid courier${porterQuote?.serviceable === true && typeof porterQuote.estimatedFare === 'number' ? ` at an estimated fare of ₹${porterQuote.estimatedFare} via ${dispatchProviderLabel(porterQuote.winner)}${typeof porterQuote.estimatedPickupMinutes === 'number' ? ` (ETA ${porterQuote.estimatedPickupMinutes}m)` : ''}` : ''}. This action spends money.`}
                    confirmLabel="Dispatch Rider"
                  />
                )}
              </div>
            )}
          </div>

          {/* Rider & Tracking: the tracking promise in the dispatch toast has
              to land somewhere. The link only renders when the URL passes the
              courier-host allowlist, and it is independent of the phone. */}
          {isDelivery && (riderAssigned || safeOrderTrackingUrl) && (
            <div className="p-5 rounded-2xl bg-neutral-900 border border-neutral-800 space-y-3">
              <h3 className="text-xs font-black uppercase tracking-wider text-neutral-400">
                Rider &amp; Tracking
              </h3>
              <RiderTrackingCard order={order} riderAssigned={riderAssigned} />
            </div>
          )}
        </div>
      </div>

      {/* KOT Print Preview Modal */}
      <KOTPrintPreview
        order={order}
        isOpen={showKOTModal}
        onClose={() => setShowKOTModal(false)}
      />

      {/* Cancellation & Refund Modal. Keyed by order id: the dialog stays
          mounted between routes, and a stale refund choice from the previous
          order must never carry over (the modal also resets internally). */}
      <OrderCancelRefundModal
        key={modalOrder.id}
        order={modalOrder}
        isOpen={showCancelModal}
        onClose={() => setShowCancelModal(false)}
        onConfirmCancel={handleCancelAndRefund}
      />

      {/* Petpooja onboarding test runner (development only, server roles) */}
      {import.meta.env.DEV && mayRunTestRunner && (
        <PetpoojaTestRunnerModal
          isOpen={showTestRunner}
          onClose={() => setShowTestRunner(false)}
          branchId={testOutletCode ?? orderBranchIdForTest}
        />
      )}

      {/* Handover OTP — the only path to DELIVERED for delivery orders */}
      {showOtpModal && (
        <DeliveryOtpModal
          orderId={order.id}
          customerName={order.customerName}
          onVerified={() => {
            setShowOtpModal(false);
            toast.success('Handover verified — order delivered.');
          }}
          onClose={() => setShowOtpModal(false)}
        />
      )}
    </div>
  );
}

export default OrderDetailPage;
