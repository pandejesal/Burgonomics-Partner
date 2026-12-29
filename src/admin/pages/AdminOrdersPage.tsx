import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  ShoppingBag,
  Check,
  X,
  Clock,
  Play,
  Volume2,
  VolumeX,
  List,
  Kanban,
  Eye,
  RefreshCw,
  Printer,
  FileText,
  ArrowRight,
  User,
  MapPin,
  Phone,
  Mail,
  Award,
  CreditCard,
  ShieldAlert,
  Sliders,
  Bell,
  CheckCircle2,
  PlayCircle,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { StatCard } from "../components/Cards";
import { ResponsiveTable, TableColumn } from "../components/TableSystem";
import { StatusBadge } from "../components/Badges";
import { AdminButton } from "../components/Buttons";
import { ConfirmDialog } from "../components/Utilities";
import { motion, AnimatePresence } from "motion/react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import { RichOrder, getThermalReceiptText, receiptTxnReference } from "./ordersData";
import { adminOrdersService } from "../services/adminOrdersService";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import { buildOpsRefundRequest, boardRefundConfirmDescription, opsRefundAllowance } from "@/utils/refundRequestIdentity";
import { canTriggerBoardRefund } from "./refundRoles";
import { printSlipDocument, slipPrintFailureMessage, SLIP_COLUMNS } from "@/utils/printDocument";
import { getStoredPrinterConfig } from "@/utils/printerConfig";
import { PetpoojaKotResolver } from "@/features/orders/components/PetpoojaKotResolver";
import {
  PETPOOJA_KOT_UNCONFIRMED_LABEL,
  PETPOOJA_KOT_FAILED_LABEL,
  canReadAliasedStoreOrders,
  describePetpoojaSyncOutcome,
  gstDisplayFor,
} from "@/utils/orderContract";
import { useAdmin } from "@/admin/hooks/useAdmin";
import { useDialogFocusTrap } from "@/components/ui/useDialogFocusTrap";
import { useStores } from "@/admin/dashboard/hooks/useDashboardData";
import { logger } from "@/core/logging/logger";
import {
  chunkPlanCoversScope,
  isGlobalRole,
  resolveBoardStoreFilter,
  resolveStoreRestId,
  scopeTruncationNotice,
} from "@/utils/branchScope";
import { isStaleOrderConflict } from "@/utils/orderConflict";
import { orderStatusWriteErrorMessage } from "@/utils/orderErrors";
import {
  canAdvanceToDispatched,
  hasBlockingRiderForCancel,
  NO_RIDER_DISPATCH_COPY,
} from "@/features/delivery/riderEvidence";
import { isDispatchCancelBlocking } from "@/features/delivery/dispatchPendingCancel";
import { ORDER_SCOPE_DENIED_MESSAGE } from "../services/adminOrdersService";
import { canWriteOrderStatus } from "@/features/orders/orderCancelRoles";
import { DeliveryOtpModal } from "@/components/DeliveryOtpModal";
import { historyWindowTruncationNotice, orderWindowTruncationNotice } from "@/utils/orderWindow";
import { istDateTimeLabel } from "@/utils/istDay";
import { outletSelectionMatchesStore, outletSelectionIds, deliveryStoreIdsForBranches } from "@/utils/storeBranchRegistry";
import {
  PAYMENT_METHOD_FILTER_OPTIONS,
  paymentMethodMatchesFilter,
} from "@/utils/paymentMethodFilter";
import type { UserRole } from "@/types";

/** Rows the history tab loads per outlet window; the table discloses the cut. */
const HISTORY_PAGE_LIMIT = 50;

/**
 * The order facts the accept-confirm label reads. `RichOrder` carries all of
 * them; the shape stays open so a unit test can state each condition alone.
 */
export type AcceptConfirmOrderShape = Pick<RichOrder, 'payment'> & {
  customerId?: string;
  userId?: string;
  walkInActorUid?: string;
  paymentStatus?: string;
  paymentMethod?: string;
};

/**
 * Mirror of the server's `isPaidCounterUpiWalkIn` (functions
 * payments/posSyncQueue.ts): a walk-in whose counter tender is already
 * collected, with a real walk-in actor. Counter UPI never reaches the Razorpay
 * capture webhook, so this order gets its KOT on staff acceptance exactly like
 * cash. A bare `method: "upi"` label is NOT enough (an online prepaid UPI order
 * also says upi, and its ticket comes from the capture).
 */
export function isPaidCounterUpiWalkInForAccept(
  order: AcceptConfirmOrderShape | null | undefined,
): boolean {
  if (!order) return false;
  if (order.customerId !== 'cust_walkin') return false;
  const status = String(order.paymentStatus ?? order.payment?.status ?? '')
    .trim()
    .toLowerCase();
  if (status !== 'completed' && status !== 'paid' && status !== 'captured') return false;
  const tender = String(order.paymentMethod ?? order.payment?.method ?? '')
    .trim()
    .toLowerCase();
  if (!['upi', 'card', 'razorpay'].includes(tender)) return false;
  const actor = String(
    order.walkInActorUid ||
      (order.userId && order.userId !== 'cust_walkin' ? order.userId : ''),
  ).trim();
  return actor !== '';
}

/**
 * Accept-confirmation label. Accepting moves the order into the kitchen queue,
 * but a KOT is queued on accept only for cash / pay-at-store orders AND paid
 * counter-UPI walk-ins (the server's cash-KOT lane: orderStatus.ts accept
 * transaction + posSyncQueue.isPaidCounterUpiWalkIn). An online prepaid order
 * gets its ticket from the payment capture, so the button must not promise a
 * print it will not perform.
 */
export function acceptConfirmLabel(
  order: AcceptConfirmOrderShape | null | undefined,
): "Print & Accept" | "Accept Order" {
  const method = String(order?.payment?.method ?? order?.paymentMethod ?? '').toLowerCase();
  const cashLane = method === 'cod' || method === 'cash';
  return cashLane || isPaidCounterUpiWalkInForAccept(order)
    ? "Print & Accept"
    : "Accept Order";
}

/**
 * The server reports a possibly-money-moved refund failure with code
 * REFUND_RECONCILIATION_REQUIRED (claim retained — see classifyRefundFailure
 * in functions razorpay.service.ts). Never call such a failure
 * "no money moved".
 */
export function isUncertainRefundError(err: unknown): boolean {
  const text =
    typeof err === "string"
      ? err
      : err && typeof err === "object" && "message" in err
        ? String((err as { message?: unknown }).message ?? "")
        : "";
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  return (
    code === "REFUND_RECONCILIATION_REQUIRED" ||
    /REFUND_RECONCILIATION_REQUIRED|outcome (is )?uncertain|reconcile before issuing another refund/i.test(
      text,
    )
  );
}

interface AdminOrdersPageProps {
  defaultTab?: "live" | "history";
  defaultOrderId?: string;
}

export interface StoreFilterOption {
  id: string;
  name: string;
}

/**
 * Server-owned Petpooja link read for the open drawer. `loading` and `error`
 * are DISTINCT from a resolved "not linked" (404): collapsing them made a
 * failed check look like an unlinked outlet, and an empty store id look like
 * "checking…" forever. `error` is retryable; `resolved` with a null restId is
 * the server saying the outlet has no Petpooja restaurant id.
 */
type StoreRestIdState =
  | { storeId: string; attempt: number; status: "resolved"; restId: string | null }
  | { storeId: string; attempt: number; status: "error" };

/**
 * M4: store filter options must come from the authorized store directory, not
 * a hardcoded outlet list. The old fixed ids meant a newly created/live outlet
 * could never be selected, while picking an unrelated bundled id produced an
 * empty view (filtering compares against the real `o.store.id`).
 * Live-order stores are merged in as a fallback so a directory read that is
 * still loading (or empty) cannot hide an outlet that has orders.
 */
export function buildStoreOptions(
  directory: Array<{ id?: string; name?: string }>,
  orders: Array<{ store?: { id?: string; name?: string } }>,
): StoreFilterOption[] {
  const byId = new Map<string, StoreFilterOption>();
  const add = (id?: string, name?: string) => {
    if (!id || byId.has(id)) return;
    byId.set(id, { id, name: name || id });
  };
  directory.forEach((store) => add(store?.id, store?.name));
  orders.forEach((order) => add(order?.store?.id, order?.store?.name));
  return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * M5: `navigator.clipboard.writeText` is async and can reject (denied
 * permission, insecure context, absent API). Await it and only announce
 * success once it resolves; otherwise report an honest failure instead of
 * logging a copy that never happened.
 */
export async function copyTextWithFeedback(
  text: string,
  write: (value: string) => Promise<void> = (value) => navigator.clipboard.writeText(value),
): Promise<boolean> {
  try {
    await write(text);
    toast.success("Ticket text copied to clipboard.");
    return true;
  } catch {
    toast.error("Could not copy ticket text — copy it manually.");
    return false;
  }
}

/**
 * F1: the bulk action only cancels. It never calls the refund API, so the copy
 * must never imply money moves. Paid orders in the selection get an explicit
 * "no refund" warning and a pointer to the per-order refund control.
 */
export const BULK_CANCEL_LABEL = "Cancel selected — no refund";

/**
 * Why the OMS must refuse to cancel this order right now, or null when the
 * cancel may proceed. Mirrors the order-detail guard (OrderDetailPage):
 *
 * - a live courier booking means a rider is already driving this order;
 *   cancelling here would leave them on a cancelled delivery (and the
 *   customer tracker flips to cancelled mid-journey);
 * - an unconfirmed remote cancellation (`dispatchPendingCancel`
 *   pending/manual_required/dead_lettered) means the booking may STILL be
 *   live, so the order is not free either.
 *
 * Both are settled in the Delivery Queue, never by voiding the order first.
 * Board rows carry the dispatch evidence at runtime
 * (adminOrdersService.toRichOrder); a row without it simply has no booking.
 */
export function courierCancelBlockReason(
  order: RichOrder | Record<string, any> | null | undefined,
): string | null {
  if (!order) return null;
  const o = order as Record<string, any>;
  if (isDispatchCancelBlocking(o)) {
    return (
      "The courier cancellation for this order is not confirmed yet. " +
      "Settle it in the Delivery Queue before cancelling the order."
    );
  }
  // A parked/dead dispatch (rider cancelled, review hold, failed/manual lane)
  // keeps its old provider ids for reconciliation; those stale ids must not
  // make the OMS refuse to cancel a live order that no longer has a rider.
  // An explicit in-house rider still blocks even if a park flag lingers.
  if (hasBlockingRiderForCancel(o)) {
    return (
      "A live courier booking is attached. Cancel the booking in the Delivery " +
      "Queue before cancelling this order."
    );
  }
  return null;
}

/** Orders the bulk cancel may actually touch (terminal states and live courier
 * bookings are skipped). */
export function selectBulkCancellable<
  T extends { orderStatus: string; paymentStatus: string },
>(selected: T[]): T[] {
  return selected.filter(
    (o) =>
      o.orderStatus !== "Completed" &&
      o.orderStatus !== "Cancelled" &&
      o.orderStatus !== "Refunded" &&
      o.orderStatus !== "Needs Review" &&
      courierCancelBlockReason(o as Record<string, any>) === null,
  );
}

/**
 * Semantic tone of a status chip. Chips carry meaning: a settled/neutral state
 * must not borrow the error colour just because it is not the happy path.
 */
export type OrderChipTone = "success" | "warning" | "danger" | "neutral" | "info";

/**
 * Tone of the OMS Petpooja sync chip. `Bypassed` is a deliberate, recorded
 * skip of the POS — not a failure; only `Failed` is an error.
 */
export function petpoojaStatusTone(status: RichOrder["petpoojaStatus"]): OrderChipTone {
  switch (status) {
    case "Synced":
      return "success";
    case "Pending":
    case "Unconfirmed":
      return "warning";
    case "Bypassed":
      return "neutral";
    case "Failed":
    default:
      return "danger";
  }
}

/**
 * Tone of the payment-status chip. `Refunded` is a settled money state
 * (informational), never the warning/error colour reserved for money still
 * owed or a failed capture.
 */
export function paymentStatusTone(status: RichOrder["paymentStatus"]): OrderChipTone {
  switch (status) {
    case "Paid":
      return "success";
    case "Pending":
      return "warning";
    case "Refunded":
      return "info";
    case "Failed":
    default:
      return "danger";
  }
}

const CHIP_TEXT_TONE: Record<OrderChipTone, string> = {
  success: "text-emerald-500",
  warning: "text-amber-500",
  danger: "text-red-500",
  neutral: "text-gray-500 dark:text-gray-400",
  info: "text-blue-600 dark:text-blue-400",
};

const PAYMENT_CHIP_TONE: Record<OrderChipTone, string> = {
  success: "bg-emerald-50 text-emerald-600 border-emerald-200/50",
  warning: "bg-amber-50 text-amber-600 border-amber-200/50",
  danger: "bg-red-50 text-red-600 border-red-200/50",
  neutral: "bg-gray-50 text-gray-500 border-gray-200/50",
  info: "bg-blue-50 text-blue-600 border-blue-200/50",
};

const PAYMENT_BADGE_TONE: Record<OrderChipTone, string> = {
  success: "bg-emerald-50 text-emerald-600",
  warning: "bg-amber-50 text-amber-600",
  danger: "bg-red-50 text-red-600",
  neutral: "bg-gray-50 text-gray-500",
  info: "bg-blue-50 text-blue-600",
};

/** Confirmation copy for a bulk cancel; states plainly that money stays put. */
export function bulkCancelDescription(
  selected: Array<{ paymentStatus: string }>,
): string {
  const paidCount = selected.filter((o) => o.paymentStatus === "Paid").length;
  const base =
    `This cancels ${selected.length} selected order${selected.length === 1 ? "" : "s"} ` +
    "and stops their kitchen queue. No refund is issued by this action.";
  if (paidCount === 0) return base;
  return (
    `${base} ${paidCount} of them ${paidCount === 1 ? "is" : "are"} already PAID — ` +
    "money is NOT moved and the customer is NOT refunded. Use the per-order " +
    '"Trigger Gateway Refund" action to return funds.'
  );
}

/**
 * The element that opened the order drawer, for the deferred focus restore.
 * The history table's row callback has no event to read a trigger from, so it
 * captures whatever is focused at click time. Null outside a DOM (the
 * node-render test harness): there is no focus to preserve or restore.
 */
function captureOrderOpener(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  return active instanceof HTMLElement ? active : null;
}

// Sound Synthesizer Engine using Web Audio API to bypass asset file dependencies.
// Singleton context: the old code created (and never closed) a new
// AudioContext per chime — a rush-hour tab leaked dozens of contexts.
// The shared context is suspended after each chime.
let sharedAudioCtx: AudioContext | null = null;
const playIncomingChime = () => {
  try {
    const AudioContextCtor =
      window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextCtor) return;
    if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
      sharedAudioCtx = new AudioContextCtor();
    }
    const ctx = sharedAudioCtx;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    const now = ctx.currentTime;

    // Play beautiful soft dual bell tone
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gainNode = ctx.createGain();

    osc1.type = "sine";
    osc1.frequency.setValueAtTime(587.33, now); // D5
    osc1.frequency.exponentialRampToValueAtTime(880.0, now + 0.15); // A5

    osc2.type = "triangle";
    osc2.frequency.setValueAtTime(293.66, now); // D4
    osc2.frequency.exponentialRampToValueAtTime(440.0, now + 0.15); // A4

    gainNode.gain.setValueAtTime(0.12, now);
    gainNode.gain.exponentialRampToValueAtTime(0.01, now + 0.6);

    osc1.connect(gainNode);
    osc2.connect(gainNode);
    gainNode.connect(ctx.destination);

    osc1.start(now);
    osc1.stop(now + 0.6);
    osc2.start(now);
    osc2.stop(now + 0.6);
    // Release the hardware voice shortly after the chime ends.
    window.setTimeout(() => {
      try {
        if (sharedAudioCtx && sharedAudioCtx.state === "running") {
          void sharedAudioCtx.suspend()?.catch?.(() => undefined);
        }
      } catch {
        /* audio teardown is best-effort */
      }
    }, 800);
  } catch (e) {
    console.warn("Audio Context playback failed", e);
  }
};

export const AdminOrdersPage: React.FC<AdminOrdersPageProps> = ({
  defaultTab = "live",
  defaultOrderId,
}) => {
  // Single sign-in: role comes from the unified partner session.
  const { admin, assignedStoreIds = [] } = useAdmin();
  const selectedRole = admin?.role?.name ?? "";

  // M4: real authorized store directory (brand-readable admin_stores), never a
  // hardcoded outlet list.
  const { data: storeDirectory = [] } = useStores();

  // Main states
  const [orders, setOrders] = useState<RichOrder[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  // Bumping this resubscribes the live listener after a lost-update conflict.
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [isSimulatorEnabled, setIsSimulatorEnabled] = useState(false);
  const [viewMode, setViewMode] = useState<"live" | "history">(defaultTab);
  const [selectedOrder, setSelectedOrder] = useState<RichOrder | null>(null);
  // The Petpooja Restaurant ID is server-owned per store (`GET /stores/:id/link`),
  // resolved asynchronously like every other server-link read. The old drawer
  // printed a hardcoded "PP-RES-CP07" for every outlet.
  const [storeRestId, setStoreRestId] = useState<StoreRestIdState | null>(null);
  // Bumping this retries a failed link read for the same store.
  const [restIdAttempt, setRestIdAttempt] = useState(0);
  // A11Y-08: the slide-over is a modal. It carries dialog semantics, traps Tab,
  // closes on Escape, and returns focus to the row/card that opened it (a
  // mouse click on the card leaves the card unfocused, so the trigger element
  // is captured explicitly rather than relying on document.activeElement).
  const lastOrderTriggerRef = useRef<HTMLElement | null>(null);

  // Audio & Simulation controllers
  const [isSoundEnabled, setIsSoundEnabled] = useState<boolean>(true);
  const [newOrderAlert, setNewOrderAlert] = useState<boolean>(false);

  // Filters
  const [filterStore, setFilterStore] = useState<string>("all");
  const [filterFulfillment, setFilterFulfillment] = useState<string>("all");
  const [filterPayment, setFilterPayment] = useState<string>("all");

  // M4: options are built from the real store directory (plus any outlet
  // already present in loaded orders) — never the old hardcoded id list.
  // Scoped operators only get outlets they are assigned: the dropdown used to
  // offer every store from the brand-readable directory, but choosing an
  // unassigned one made the KPI read the whole assignment while the table
  // filtered to a store it may not read. Every selectable option must make
  // both agree.
  const storeOptions = useMemo(() => {
    const options = buildStoreOptions(storeDirectory, orders);
    const role = (selectedRole || undefined) as UserRole | undefined;
    if (isGlobalRole(role)) return options;
    const seen = new Set<string>();
    return assignedStoreIds
      .filter((id) => {
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((id) => {
        const match =
          options.find((option) => option.id === id) ??
          options.find((option) => outletSelectionMatchesStore(option.id, id));
        return { id, name: match?.name ?? id };
      });
  }, [storeDirectory, orders, selectedRole, assignedStoreIds]);

  // A persisted filter outside the selectable set (localStorage is
  // user-writable, and a role can change between sessions) must not narrow the
  // table to nothing while the KPI reads the whole assignment. Global roles may
  // keep any outlet id (a store can legitimately have no live rows right now,
  // so the option list is not proof the id is invalid).
  const effectiveStoreFilter = useMemo(() => {
    if (filterStore === "all") return "all";
    const role = (selectedRole || undefined) as UserRole | undefined;
    if (isGlobalRole(role)) return filterStore;
    return assignedStoreIds.includes(filterStore) ? filterStore : "all";
  }, [filterStore, selectedRole, assignedStoreIds]);

  // F8: scoped roles read the FULL assigned scope; the outlet filter narrows
  // within it. The old clamp to branchIds[0] made the filter inert — a
  // branch_owner with two outlets could never see the second one.
  const boardStoreFilter = useMemo(
    () =>
      resolveBoardStoreFilter(
        (selectedRole || undefined) as UserRole | undefined,
        assignedStoreIds,
        effectiveStoreFilter,
      ),
    [selectedRole, assignedStoreIds, effectiveStoreFilter],
  );

  // F6/W27-R3: the Firestore `in` cap no longer truncates this board's branch
  // reads — the orders service fans every branch predicate out in <=10-id
  // chunks (live, history and the today KPI). Gate the notice on that read-plan
  // fact (the same one the KDS stream reports as `readsCompleteScope`), not on
  // the role: a branch owner and a regional are equally complete, and only a
  // genuinely partial plan may claim truncation. The bounded PAGE window is a
  // different fact and keeps its own notice (`windowNotice`).
  const scopeReadsComplete = chunkPlanCoversScope(assignedStoreIds);
  const scopeNotice = scopeReadsComplete ? null : scopeTruncationNotice(assignedStoreIds);

  // A7 #2: a capped order window (the feed returned a full page) is disclosed
  // here too — the live board must never look like it lists every open ticket.
  const [windowTruncated, setWindowTruncated] = useState(false);
  const windowNotice = orderWindowTruncationNotice(windowTruncated);
  // The Delivery alias read rides the direct snapshots as an ADDITIONAL feed.
  // Its failure keeps the direct rows live, so it is a disclosure with a retry
  // (re-subscribe), never a stream disconnect.
  const [aliasDegraded, setAliasDegraded] = useState(false);
  // History is its own bounded window (newest page per outlet, filtered to
  // terminal statuses, then capped at HISTORY_PAGE_LIMIT): disclose it
  // separately so the live listener's cap can never stand in for it.
  const [historyTruncated, setHistoryTruncated] = useState(false);
  // A history read is a request, not a stream: while it is in flight the table
  // owns no rows, and a failed read is an error state with a retry - never an
  // empty result the table would render as "No matching records found".
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  // The loaded row count travels with the truncation flag: a capped feed can
  // yield far fewer terminal rows than the limit, and the notice must not
  // claim the limit was shown.
  const historyNotice = historyWindowTruncationNotice(
    historyTruncated,
    HISTORY_PAGE_LIMIT,
    orders.length,
  );

  // Confirm actions
  const [confirmAction, setConfirmAction] = useState<{
    type:
      | "accept"
      | "reject"
      | "prepare"
      | "ready"
      | "dispatch"
      | "complete"
      | "cancel"
      | "refund"
      | "petpooja";
    orderId: string;
  } | null>(null);

  // F1: bulk cancel is destructive and moves NO money. It is staged here so a
  // confirmation dialog — with explicit paid-order copy — gates the writes.
  const [bulkCancelSelection, setBulkCancelSelection] = useState<RichOrder[] | null>(null);

  // Delivery completion is a handover, not a bump: the drawer routes delivery
  // orders through the OTP modal (the server refuses Completed without it).
  const [otpOrder, setOtpOrder] = useState<RichOrder | null>(null);

  // The regional registry (or the caller's assignment) resolved to NO readable
  // outlet. That is a denied/unreadable state, not a quiet shift: the board
  // renders a notice with Retry instead of empty rows.
  const [scopeDenied, setScopeDenied] = useState(false);

  // Printing Receipt Modal state
  const [printReceiptData, setPrintReceiptData] = useState<{
    order: RichOrder;
    type: "KOT" | "INVOICE" | "TAX_RECEIPT";
  } | null>(null);
  // Only a server-owned GSTIN makes the slip a tax invoice. Absent, it is a
  // payment receipt and the preview tabs must not call it a tax document.
  const printReceiptGstin =
    typeof printReceiptData?.order?.store?.gstin === "string"
      ? printReceiptData.order.store.gstin.trim()
      : "";

  // A11Y-08: the slide-over is a modal (dialog semantics + Tab trap + Escape +
  // focus restore). A nested overlay owns Escape while it is open: closing the
  // drawer underneath would throw away the operator's confirmation/preview.
  const orderDrawerRef = useDialogFocusTrap<HTMLDivElement>({
    active: selectedOrder !== null,
    onEscape: () => {
      if (confirmAction || bulkCancelSelection || printReceiptData || otpOrder) return;
      setSelectedOrder(null);
    },
  });
  // F07: the thermal ticket preview is a modal too, not a bare div overlay.
  const printReceiptRef = useDialogFocusTrap<HTMLDivElement>({
    active: printReceiptData !== null,
    onEscape: () => setPrintReceiptData(null),
  });

  // W4-R3-F2: today's completed count + paid revenue come from a dedicated
  // IST-day query, NOT from the live board (`orders` holds open tickets only).
  // Declared before `resetOwnedView`, which clears them on an operator switch.
  // `filter` travels WITH the figure: after an outlet filter change the previous
  // outlet's totals must not sit under the new label while the new read lands.
  const [todayStats, setTodayStats] = useState<{
    completedCount: number;
    paidRevenue: number;
    truncated: boolean;
    deliveryAliasExcluded?: boolean;
    scopeDenied?: boolean;
    filter: string | null;
  } | null>(null);
  // Tagged with the outlet filter it was read under: after a filter change the
  // previous outlet's failure must not be attributed to the new one.
  const [todayStatsError, setTodayStatsError] = useState<{
    message: string;
    filter: string | null;
  } | null>(null);
  // Retry counter for the day read: bumping it re-runs the listener effect
  // with the SAME outlet filter instead of waiting for a filter change or a
  // reload after a failed read.
  const [kpiEpoch, setKpiEpoch] = useState(0);

  // Everything on this board belongs to one operator and one read scope: the
  // rows, the open drawer and any staged confirmation, bulk cancel or receipt.
  const ownerKey = JSON.stringify([admin?.id ?? null, selectedRole, [...assignedStoreIds].sort()]);
  const hasAdmin = !!admin;
  const resetOwnedView = useCallback(() => {
    setOrders([]);
    setSelectedOrder(null);
    setConfirmAction(null);
    setBulkCancelSelection(null);
    setOtpOrder(null);
    setScopeDenied(false);
    setPrintReceiptData(null);
    setStoreRestId(null);
    setRestIdAttempt(0);
    setHistoryTruncated(false);
    setHistoryLoading(false);
    setHistoryError(null);
    setAliasDegraded(false);
    setTodayStats(null);
    setTodayStatsError(null);
  }, []);
  const [viewOwner, setViewOwner] = useState(ownerKey);
  if (viewOwner !== ownerKey) {
    // Adjusted during render, not in an effect, so no frame paints the
    // previous operator's orders under the new session.
    setViewOwner(ownerKey);
    resetOwnedView();
    setStreamError(null);
  }

  // A11Y-08: return focus to the card that opened the drawer once it closes.
  // A nested overlay (confirm, bulk cancel, thermal preview) may still be open:
  // the drawer can be force-closed when its row leaves the feed, and restoring
  // focus to the card behind that modal would steal it from the operator. Keep
  // the target pending until every nested overlay is gone; the row may also
  // have left the board meanwhile, so fall back to the board heading instead of
  // dropping focus on <body>.
  const orderDrawerWasOpenRef = useRef(false);
  const pendingOrderFocusRestoreRef = useRef(false);
  useEffect(() => {
    if (orderDrawerWasOpenRef.current && selectedOrder === null) {
      pendingOrderFocusRestoreRef.current = true;
    }
    orderDrawerWasOpenRef.current = selectedOrder !== null;
  }, [selectedOrder]);
  useEffect(() => {
    if (!pendingOrderFocusRestoreRef.current) return;
    if (selectedOrder !== null || confirmAction || bulkCancelSelection || printReceiptData || otpOrder) return;
    pendingOrderFocusRestoreRef.current = false;
    const target = lastOrderTriggerRef.current;
    lastOrderTriggerRef.current = null;
    // The node-render test harness has no DOM: nothing to restore there.
    if (typeof document === "undefined") return;
    // A real element wins. <body> is what a plain row click leaves focused and
    // what a trap restores to when its saved element unmounted: focusing it is
    // a no-op that strands the operator at the top of the document, so it
    // takes the same fallback as a detached target.
    if (target?.isConnected && target !== document.body) target.focus?.();
    // No opener at all (auto-opened from defaultOrderId, "View First New" before
    // it captured one) is the same dead end as a detached one: always land on
    // the board heading instead of leaving focus on <body>.
    else document.getElementById("admin-orders-heading")?.focus?.();
  }, [selectedOrder, confirmAction, bulkCancelSelection, printReceiptData, otpOrder]);

  // Resolve the selected order's outlet restaurant id from the server link.
  // A stale answer for a previously selected order is discarded by keying the
  // state on the store id. Three outcomes are kept apart: a resolved link, a
  // 404/unlinked store (resolved with null), and a FAILED check (error, can be
  // retried) — the old catch turned a failure into "not linked".
  const selectedStoreId = selectedOrder?.store?.id ?? "";
  useEffect(() => {
    if (!selectedStoreId) return;
    let active = true;
    resolveStoreRestId(selectedStoreId)
      .then((restId) => {
        if (active) setStoreRestId({ storeId: selectedStoreId, attempt: restIdAttempt, status: "resolved", restId });
      })
      .catch(() => {
        if (active) setStoreRestId({ storeId: selectedStoreId, attempt: restIdAttempt, status: "error" });
      });
    return () => {
      active = false;
    };
  }, [selectedStoreId, restIdAttempt]);
  const selectedRestIdState =
    selectedStoreId &&
    storeRestId &&
    storeRestId.storeId === selectedStoreId &&
    storeRestId.attempt === restIdAttempt
      ? storeRestId
      : null;
  const selectedRestIdText = !selectedStoreId
    ? "not recorded"
    : !selectedRestIdState
      ? "checking…"
      : selectedRestIdState.status === "error"
        ? "could not check"
        : selectedRestIdState.restId || "not linked";

  // Fetch Live Orders. The service retires its own listeners on a session
  // change; the owner key restarts them for the new operator.
  useEffect(() => {
    if (viewMode !== "live" || !hasAdmin) return;

    const unsubscribe = adminOrdersService.listenLiveOrders(
      boardStoreFilter,
      (liveOrders, window) => {
        setStreamError(null);
        setScopeDenied(window?.scopeDenied === true);
        setOrders(liveOrders);
        setWindowTruncated(!!window?.truncated);
        setAliasDegraded(window?.aliasDegraded === true);
      },
      // A stalled stream looks exactly like a quiet kitchen — banner it.
      (err) => {
        setAliasDegraded(false);
        setStreamError(err?.message || "Live order stream disconnected — reload the page.");
      },
    );

    return () => unsubscribe();
  }, [viewMode, boardStoreFilter, streamEpoch, ownerKey, hasAdmin]);

  // Fetch Historical Orders. Each request is fenced to the effect run (owner,
  // filter, retry) that issued it: a late answer for a retired owner or scope
  // is discarded instead of repainting the board.
  useEffect(() => {
    if (viewMode !== "history" || !hasAdmin) return;
    let active = true;
    let request = 0;
    const load = () => {
      const issued = ++request;
      // A new request owns the table: the previous outlet's rows and their
      // truncation notice must not sit under the new filter while it loads,
      // and an earlier failure must not outlive its retry.
      setHistoryError(null);
      setOrders([]);
      setHistoryTruncated(false);
      setHistoryLoading(true);
      adminOrdersService
        .getHistory(boardStoreFilter, HISTORY_PAGE_LIMIT)
        .then((page) => {
          if (active && issued === request) {
            setOrders(page.rows);
            setHistoryTruncated(page.truncated);
            setHistoryLoading(false);
            // A denied/unreadable scope is not an empty history: say so and
            // offer the retry instead of a silent "No matching records".
            if (page.scopeDenied) setHistoryError(ORDER_SCOPE_DENIED_MESSAGE);
          }
        })
        .catch((err) => {
          if (active && issued === request) {
            // The failed read owns nothing: drop any rows and say it failed.
            setOrders([]);
            setHistoryTruncated(false);
            setHistoryLoading(false);
            setHistoryError(err?.message || "Order history failed to load — retry.");
          }
        });
    };
    if (selectedRole !== "regional_manager") {
      load();
      return () => {
        active = false;
      };
    }
    // A regional scope is the server registry, which can be revoked with no UI
    // event. Clear, then reload, on every authoritative change; an unreadable
    // registry leaves nothing on screen.
    const stopWatching = adminOrdersService.watchOrderReadScope(
      boardStoreFilter,
      () => {
        if (!active) return;
        resetOwnedView();
        load();
      },
      (err) => {
        if (!active) return;
        request += 1;
        resetOwnedView();
        setHistoryError(err?.message || "Order access could not be verified — retry.");
      },
    );
    return () => {
      active = false;
      stopWatching();
    };
  }, [viewMode, boardStoreFilter, streamEpoch, ownerKey, hasAdmin, selectedRole, resetOwnedView]);

  // W29: auto-open a specific order at most ONCE per distinct id. `orders` is a
  // live stream (and a history read), so re-running this on every snapshot
  // reopened a drawer the operator had just closed. The ref remembers the id
  // already consumed; a NEW id (route/param change) is still honored. An id
  // absent from the loaded page stays unconsumed so a late-arriving row can
  // still satisfy the deep link, and it renders no drawer and no error.
  const consumedDefaultOrderIdRef = useRef<string | null>(null);
  /**
   * Synchronous double-tap guard for the drawer's "Print Ticket": two taps
   * opened two slip windows (a duplicate KOT/receipt). The KOT preview and the
   * Settings test print already use this pattern; state alone is too slow.
   */
  const printReceiptInFlightRef = useRef(false);
  // Per-order in-flight status lock: two taps on Prepare / Ready for the same
  // order must not send two concurrent bumps with the same expectedStatus
  // (the loser 409s and toasts "Another terminal already moved this order").
  // Keyed by order id so two DIFFERENT orders can still update independently.
  const [pendingStatusIds, setPendingStatusIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const pendingStatusIdsRef = useRef<Set<string>>(new Set<string>());
  useEffect(() => {
    const pendingIds = pendingStatusIdsRef.current;
    return () => {
      pendingIds.clear();
    };
  }, []);
  useEffect(() => {
    if (!defaultOrderId) return;
    if (consumedDefaultOrderIdRef.current === defaultOrderId) return;
    const found = orders.find((o) => o.id === defaultOrderId);
    if (!found) return;
    consumedDefaultOrderIdRef.current = defaultOrderId;
    setSelectedOrder(found);
  }, [defaultOrderId, orders]);

  // A7 #8: the open drawer must act on the CURRENT status, not the snapshot it
  // was opened with. Two terminals (or one slow operator) could otherwise use
  // the drawer's stale buttons: B taps "Mark Ready" on a ticket A already sent
  // to the kitchen, regressing it, or "Void Order" on an order A dispatched.
  // Re-synced from the live list whenever the row changes, and closed outright
  // once the row leaves the list (it is no longer actionable).
  //
  // A history read is a REQUEST, not a stream: it clears the table while it
  // reloads, so an empty `orders` during the in-flight read does not prove the
  // drawer's row is gone. Only a SETTLED history answer (rows, empty or error)
  // closes it. The live feed can also publish a transient empty page while a
  // listener is replaced, so there it still takes a non-empty board.
  useEffect(() => {
    if (!selectedOrder) return;
    const current = orders.find((o) => o.id === selectedOrder.id);
    if (!current) {
      if (viewMode === "history") {
        if (!historyLoading) setSelectedOrder(null);
      } else if (orders.length > 0) {
        setSelectedOrder(null);
      }
      return;
    }
    if (current === selectedOrder) return;
    setSelectedOrder(current);
  }, [orders, selectedOrder, viewMode, historyLoading]);

  // Alert trigger whenever a "New" status order exists and sound is on
  const hasNewOrders = useMemo(() => orders.some((o) => o.orderStatus === "New"), [orders]);
  useEffect(() => {
    if (hasNewOrders) {
      setNewOrderAlert(true);
      if (isSoundEnabled) {
        playIncomingChime();
        const interval = setInterval(() => {
          playIncomingChime();
        }, 12000);
        return () => clearInterval(interval);
      }
    } else {
      setNewOrderAlert(false);
    }
  }, [hasNewOrders, isSoundEnabled]);

  // Active kitchen queue count stats. These two ARE board facts (they describe
  // the rows on screen), so they stay derived from the live feed.
  const stats = useMemo(() => {
    const fresh = orders.filter((o) => o.orderStatus === "New").length;
    const preps = orders.filter(
      (o) => o.orderStatus === "Preparing" || o.orderStatus === "Accepted",
    ).length;

    return { fresh, preps };
  }, [orders]);

  // W4-R3-F2: "Completed today" / "today's revenue" are NOT board facts — the
  // live feed holds open tickets only (`LIVE_STATUSES`), so computing them from
  // `orders` made both cards structurally 0/₹0. They come from a dedicated
  // IST-day query that also covers the history tab and updates in real time.
  useEffect(() => {
    if (!hasAdmin) return;
    const unsubscribe = adminOrdersService.listenTodayCompletedOrders(
      boardStoreFilter,
      (next) => {
        setTodayStatsError(null);
        setTodayStats({ ...next, filter: boardStoreFilter });
      },
      () => {
        setTodayStats(null);
        setTodayStatsError({
          message: "Today's completed orders and revenue could not be read.",
          filter: boardStoreFilter,
        });
      },
    );
    return () => unsubscribe();
  }, [boardStoreFilter, ownerKey, hasAdmin, kpiEpoch]);

  // The signed-in operator is the audit actor for every action this board takes
  // (never a hardcoded name, never a made-up team label).
  const operatorLabel = admin?.fullName && selectedRole
    ? `${admin.fullName} (${selectedRole})`
    : selectedRole || "Staff";

  // Same server role matrix as the bump route: regional managers and support
  // may READ this board, but their status writes are refused. Offering the
  // button only opened a guaranteed 403 wall, so the actions are hidden and the
  // drawer says the access is read-only.
  const canWriteOrders = canWriteOrderStatus(selectedRole);

  // Dispatch evidence for the open drawer. The row carries it at runtime
  // (adminOrdersService.toRichOrder); absent fields mean no rider booked.
  const selectedCanDispatch = selectedOrder
    ? canAdvanceToDispatched(selectedOrder as unknown as Record<string, any>)
    : false;
  const selectedVoidBlockReason = courierCancelBlockReason(selectedOrder);

  // W4-R3-F2: before the first snapshot (and after a failed read) there is no
  // figure. "—" is honest; a confident 0 was the bug. A figure read under a
  // different outlet filter is hidden for the same reason.
  const visibleTodayStats =
    todayStats && todayStats.filter === boardStoreFilter ? todayStats : null;
  // One truncation sentence shared by BOTH KPI cards: a capped day page cuts the
  // revenue total exactly like it cuts the completed count, so the money card
  // must disclose it too instead of carrying a fixed subtext.
  const todayWindowNotice = visibleTodayStats?.truncated
    ? " — page filled, some tickets may be missing"
    : "";
  // A denied/unreadable scope has NO figure. Rendering its zeroes would claim a
  // quiet day the board cannot actually see.
  const todayStatsDenied = visibleTodayStats?.scopeDenied === true;
  const todayCompletedValue: string | number = visibleTodayStats && !todayStatsDenied
    ? visibleTodayStats.completedCount
    : "—";
  const todayRevenueValue: string | number = visibleTodayStats && !todayStatsDenied
    ? `₹${visibleTodayStats.paidRevenue.toLocaleString("en-IN")}`
    : "—";
  // An error tagged to another outlet filter is hidden exactly like a figure
  // read under it: the caption must not attribute A's failure to B.
  const visibleTodayStatsError =
    todayStatsError && todayStatsError.filter === boardStoreFilter
      ? todayStatsError.message
      : null;
  // A scoped role cannot prove brand-wide access, so the store-selected
  // Delivery alias read is refused for it (rules are not filters). When a
  // verified Delivery↔Partner link exists in what it is reading, say those
  // orders are outside this figure instead of presenting it as brand-complete.
  // A selection narrows the read, so it also narrows what is excluded; with no
  // selection a brand-wide read already covers every Delivery doc.
  const deliveryAliasScopeIds =
    effectiveStoreFilter !== "all" ? outletSelectionIds(effectiveStoreFilter) : assignedStoreIds;
  // A regional scope is resolved from the live `admins/{uid}` registry by the
  // day listener; session claims (assignedStoreIds) can lag a revocation or a
  // grant. Once the listener has answered, its exclusion fact is the only
  // authority. Before that, only a non-regional role may fall back to the
  // session-derived hint.
  const sessionDeliveryAliasExcluded =
    selectedRole !== "regional_manager" &&
    !canReadAliasedStoreOrders(selectedRole) &&
    deliveryStoreIdsForBranches(deliveryAliasScopeIds).length > 0;
  const deliveryAliasExcluded = visibleTodayStats
    ? visibleTodayStats.deliveryAliasExcluded === true
    : sessionDeliveryAliasExcluded;
  const deliveryAliasNotice = deliveryAliasExcluded
    ? " · Delivery-linked orders are not counted for this role"
    : "";
  const todayStatsCaption = visibleTodayStatsError
    ? visibleTodayStatsError
    : todayStatsDenied
      ? "Order access could not be verified for this account"
      : `Placed & completed since 12:00 am IST${todayWindowNotice}${deliveryAliasNotice}`;
  const todayRevenueCaption = visibleTodayStatsError
    ? "Revenue could not be read"
    : todayStatsDenied
      ? "Order access could not be verified for this account"
      : `Completed & paid, placed since 12:00 am IST${todayWindowNotice}${deliveryAliasNotice}`;

  // Asynchronous state updating function + audit logging write
  const handleUpdateStatus = async (
    orderId: string,
    nextStatus: RichOrder["orderStatus"],
    actor: string = operatorLabel,
    descOverride?: string,
  ): Promise<boolean> => {
    if (pendingStatusIdsRef.current.has(orderId)) return false;
    pendingStatusIdsRef.current.add(orderId);
    setPendingStatusIds(new Set(pendingStatusIdsRef.current));
    try {
      // A7 #8: the status the acting button was rendered from is the
      // precondition. Without it two terminals could reverse each other's
      // moves (Ready back to Preparing, or void after dispatch). Taken from
      // the live board row, falling back to the open drawer's copy.
      const boardRow = orders.find((o) => o.id === orderId);
      const expectedStatus: RichOrder["orderStatus"] | undefined =
        boardRow?.orderStatus ??
        (selectedOrder && selectedOrder.id === orderId ? selectedOrder.orderStatus : undefined);
      await adminOrdersService.updateOrderStatus(
        orderId,
        nextStatus,
        {
          title: `Order status: ${nextStatus}`,
          actor,
          description: descOverride || `Transitioned status to ${nextStatus}`,
        },
        expectedStatus,
      );

      // The local state (orders array) will automatically update via the onSnapshot listener if we are in "live" mode.
      // If we are in "history" mode, we might need a manual refresh, but history mode shouldn't typically be used for real-time status transitions.

      // Update selected order view only if this same order is still open.
      // Re-check inside the updater: the drawer can switch while the write
      // is in flight, and patching the NEW selection with the old order's
      // status was a stale-async cross-order corruption.
      setSelectedOrder((prev) =>
        prev && prev.id === orderId ? { ...prev, orderStatus: nextStatus } : prev,
      );

      // Audit trail via central logger with a redacted id (full ids link
      // logs to customer PII) — never console.log order identifiers.
      logger.info("adminOrders.status_changed", {
        actor,
        orderIdSuffix: orderId.slice(-6),
        nextStatus,
      });
      return true;
    } catch (error) {
      // Loud failure: the old code only console.error'd, so operators
      // believed the bump worked while the server write failed.
      const message = error instanceof Error ? error.message : "Status update failed.";
      logger.warn("adminOrders.status_change_failed", {
        orderIdSuffix: orderId.slice(-6),
        message,
      });
      if (isStaleOrderConflict(error)) {
        // F11: the order DID change — another terminal won the race. Refresh
        // the board instead of claiming it is unchanged.
        toast.error("Another terminal already moved this order — refreshing", {
          description: "Your update was not applied. Loading the latest status.",
        });
        setStreamEpoch((epoch) => epoch + 1);
      } else {
        // A real refusal (no rider, OTP required, unpaid, unconfirmed cancel,
        // …) is NOT a race: surface what the server actually asked for.
        toast.error("Status update failed — order unchanged", {
          description: orderStatusWriteErrorMessage(error) || message,
        });
      }
      return false;
    } finally {
      pendingStatusIdsRef.current.delete(orderId);
      setPendingStatusIds(new Set(pendingStatusIdsRef.current));
    }
  };

  // Filter implementation
  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      // The selected outlet is matched by its full identity (storefront id,
      // mapped branch, linked delivery ids), not the raw id: a verified
      // Delivery↔Partner link is one outlet under either filter value.
      if (!outletSelectionMatchesStore(o.store.id, effectiveStoreFilter)) return false;
      if (filterFulfillment !== "all" && o.fulfillment !== filterFulfillment) return false;
      if (!paymentMethodMatchesFilter(o.payment.method, filterPayment)) return false;
      return true;
    });
  }, [orders, effectiveStoreFilter, filterFulfillment, filterPayment]);

  // Kanban Columns configuration
  const KANBAN_COLUMNS: Array<{
    status: RichOrder["orderStatus"];
    title: string;
    bgHeader: string;
    textHeader: string;
  }> = [
    {
      status: "New",
      title: "New Awaiting",
      bgHeader: "bg-red-50 dark:bg-red-950/10 border-red-200 dark:border-red-900/30",
      textHeader: "text-red-600 dark:text-red-400",
    },
    {
      status: "Accepted",
      title: "Accepted / POS",
      bgHeader: "bg-orange-50 dark:bg-orange-950/10 border-orange-200 dark:border-orange-900/30",
      textHeader: "text-accent dark:text-accent-light",
    },
    {
      status: "Preparing",
      title: "Preparing",
      bgHeader: "bg-amber-50 dark:bg-amber-950/10 border-amber-200 dark:border-amber-900/30",
      textHeader: "text-[#F59E0B]",
    },
    {
      status: "Ready",
      title: "Ready / Dispatch",
      bgHeader:
        "bg-primary/5 dark:bg-primary/10 border-emerald-200/50 dark:border-emerald-900/30",
      textHeader: "text-primary dark:text-emerald-400",
    },
    {
      status: "Out for Delivery",
      title: "Out for Delivery",
      bgHeader: "bg-blue-50 dark:bg-blue-950/10 border-blue-200 dark:border-blue-900/30",
      textHeader: "text-blue-600 dark:text-blue-400",
    },
    {
      status: "Completed",
      title: "Completed",
      bgHeader:
        "bg-emerald-50 dark:bg-emerald-950/10 border-emerald-200/50 dark:border-emerald-900/30",
      textHeader: "text-emerald-600 dark:text-emerald-400",
    },
    {
      status: "Cancelled",
      title: "Cancelled",
      bgHeader: "bg-gray-50 dark:bg-gray-900/20 border-gray-200 dark:border-gray-800",
      textHeader: "text-gray-500",
    },
    {
      status: "Refunded",
      title: "Refunded",
      bgHeader: "bg-purple-50 dark:bg-purple-950/10 border-purple-200 dark:border-purple-900/30",
      textHeader: "text-purple-600 dark:text-purple-400",
    },
  ];

  // Table Columns mapping
  const tableColumns: TableColumn<RichOrder>[] = [
    {
      header: "Order ID",
      accessorKey: "id",
      cell: (row) => (
        <span className="font-mono font-bold text-primary dark:text-emerald-400">{row.id}</span>
      ),
    },
    {
      header: "Customer Info",
      accessorKey: "address.contactName",
      cell: (row) => (
        <div>
          <span className="block font-bold text-gray-900 dark:text-white">
            {row.address?.contactName || row.id}
          </span>
          <span className="block text-xs font-mono text-gray-400">
            {row.address?.contactPhone || "Not recorded"}
          </span>
        </div>
      ),
    },
    {
      header: "Fulfillment",
      accessorKey: "fulfillment",
      cell: (row) => (
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold uppercase ${
            row.fulfillment === "delivery"
              ? "bg-blue-50 dark:bg-blue-950/20 text-blue-600 dark:text-blue-400"
              : row.fulfillment === "takeaway"
                ? "bg-orange-50 dark:bg-orange-950/20 text-accent dark:text-accent-light"
                : "bg-primary/5 dark:bg-primary/10 text-primary dark:text-emerald-400"
          }`}
        >
          {row.fulfillment}
        </span>
      ),
    },
    {
      header: "Store Outlet",
      accessorKey: "store.name",
    },
    {
      header: "Grand Total",
      accessorKey: "totals.grandTotal",
      cell: (row) => (
        <span className="font-mono font-black text-gray-900 dark:text-white">
          ₹{row.totals.grandTotal.toFixed(2)}
        </span>
      ),
    },
    {
      header: "Order Status",
      accessorKey: "orderStatus",
      cell: (row) => <StatusBadge status={row.orderStatus} label={row.orderStatus} />,
    },
    {
      header: "Payment Status",
      accessorKey: "paymentStatus",
      cell: (row) => (
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold uppercase border ${
            PAYMENT_CHIP_TONE[paymentStatusTone(row.paymentStatus)]
          }`}
        >
          {row.paymentStatus}
        </span>
      ),
    },
    {
      header: "Petpooja API",
      accessorKey: "petpoojaStatus",
      cell: (row) => (
        <span
          className={`inline-flex items-center gap-1.5 text-xs font-bold font-mono ${
            CHIP_TEXT_TONE[petpoojaStatusTone(row.petpoojaStatus)]
          }`}
          title={
            row.petpoojaStatus === "Unconfirmed"
              ? "POS unconfirmed: check the printer — the ticket may or may not have printed"
              : row.petpoojaStatus === "Bypassed"
                ? "POS skipped deliberately; the server recorded the bypass"
                : undefined
          }
        >
          <Sliders size={12} />
          {row.petpoojaStatus}
        </span>
      ),
    },
    {
      header: "Operations",
      accessorKey: "operations",
      sortable: false,
      cell: (row) => (
        <AdminButton
          size="sm"
          variant="ghost"
          className="flex items-center gap-1.5 border border-gray-100 dark:border-gray-800 hover:bg-gray-50 text-xs font-bold"
          onClick={(e) => {
            e.stopPropagation();
            // Same opener contract as the kanban card: the deferred focus
            // restore needs the element that was actually used to open the
            // drawer, not just the paths that remembered to set it.
            lastOrderTriggerRef.current = e.currentTarget;
            setSelectedOrder(row);
          }}
        >
          <Eye size={12} />
          <span>Monitor</span>
        </AdminButton>
      ),
    },
  ];

  return (
    <div className="space-y-6 font-sans">
      <PageHeader
        title="Order Management System (OMS)"
        titleId="admin-orders-heading"
        titleTabIndex={-1}
        description="The live operational heart of the kitchens. Confirm, prepare, route, and audit orders in real time."
        breadcrumbs={[{ label: "Operations Control" }, { label: "OMS Core" }]}
      />

      {/* F6: never silently hide outlets beyond the Firestore `in` cap. */}
      {scopeNotice && (
        <div
          role="note"
          className="rounded-2xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/20 px-4 py-3 text-xs font-bold text-amber-800 dark:text-amber-200"
        >
          {scopeNotice}
        </div>
      )}

      {/* A7 #2: a capped live feed says so — this board never claims to list
          every open ticket when the page bound was reached. */}
      {viewMode === "live" && windowNotice && (
        <div
          role="note"
          className="rounded-2xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/20 px-4 py-3 text-xs font-bold text-amber-800 dark:text-amber-200"
        >
          {windowNotice}
        </div>
      )}

      {/* History is a bounded window too: the table and its CSV export are
          partial when older terminal orders sit outside the loaded page. */}
      {viewMode === "history" && historyNotice && (
        <div
          role="note"
          className="rounded-2xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/20 px-4 py-3 text-xs font-bold text-amber-800 dark:text-amber-200"
        >
          {historyNotice}
        </div>
      )}

      {/* Stats Display Grid */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <StatCard
          title="New Incoming Alerts"
          value={stats.fresh}
          icon={Bell}
          subtext={
            stats.fresh > 0
              ? "Requires attention now"
              : "No new orders awaiting action"
          }
          accent={stats.fresh > 0}
          className={stats.fresh > 0 ? "ring-2 ring-red-500 animate-pulse" : ""}
        />
        <StatCard
          title="Active in Kitchens"
          value={stats.preps}
          icon={PlayCircle}
          subtext="Cooking / preparing"
        />
        <StatCard
          title="Completed Orders (Placed Today)"
          value={todayCompletedValue}
          icon={CheckCircle2}
          subtext={todayStatsCaption}
        />
        <StatCard
          title="Paid Revenue (Placed Today)"
          value={todayRevenueValue}
          icon={ShoppingBag}
          subtext={todayRevenueCaption}
        />
      </div>

      {/* A failed day read is retryable in place: without this the error
          caption stayed until the outlet filter changed or the page reloaded. */}
      {visibleTodayStatsError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/20 px-4 py-3 text-xs font-bold text-amber-800 dark:text-amber-200"
        >
          <span>{visibleTodayStatsError}</span>
          <button
            type="button"
            onClick={() => {
              setTodayStatsError(null);
              setKpiEpoch((epoch) => epoch + 1);
            }}
            className="shrink-0 rounded-xl border border-amber-500/40 px-3 py-1.5 font-black uppercase tracking-wider hover:bg-amber-100 dark:hover:bg-amber-900/30"
          >
            Retry
          </button>
        </div>
      )}

      {/* Live Alarm / Flashing alert bar */}
      <AnimatePresence>
        {newOrderAlert && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="bg-red-500 text-white p-4 rounded-3xl flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xl border border-red-600 animate-pulse"
          >
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-2xl bg-white/25 flex items-center justify-center animate-bounce">
                <ShieldAlert size={20} className="text-white" />
              </div>
              <div>
                <span className="block font-black tracking-tight text-sm uppercase">
                  NEW INCOMING ORDERS AWAITING ACTION
                </span>
                <span className="block text-xs text-white/90 font-bold">
                  Kitchen routing queue is blocking. Please accept or reject live receipts
                  immediately.
                </span>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={(event) => {
                  // Same opener contract as the kanban card: the deferred focus
                  // restore needs the element that opened the drawer.
                  lastOrderTriggerRef.current = event.currentTarget;
                  const firstNew = orders.find((o) => o.orderStatus === "New");
                  if (firstNew) setSelectedOrder(firstNew);
                }}
                className="px-4 py-2 bg-white text-red-600 font-bold text-xs rounded-xl hover:bg-red-50 transition-all flex items-center gap-1"
              >
                <span>View First New</span>
                <ArrowRight size={13} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Control Strip */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-5 rounded-[20px] bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800 shadow-sm">
        {/* View mode toggle */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setViewMode("live")}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs font-bold uppercase transition-all ${
              viewMode === "live"
                ? "bg-primary text-white"
                : "bg-gray-50 dark:bg-gray-900 text-gray-500 hover:text-gray-900"
            }`}
          >
            <Kanban size={14} />
            <span>Live Kanban Board</span>
          </button>
          <button
            onClick={() => setViewMode("history")}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs font-bold uppercase transition-all ${
              viewMode === "history"
                ? "bg-primary text-white"
                : "bg-gray-50 dark:bg-gray-900 text-gray-500 hover:text-gray-900"
            }`}
          >
            <List size={14} />
            <span>All Orders / Search</span>
          </button>
        </div>

        {/* Simulator & Audio control switches */}
        <div className="flex flex-wrap items-center gap-4">
          {/* Sound toggle */}
          <button
            onClick={() => setIsSoundEnabled(!isSoundEnabled)}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl border border-gray-100 dark:border-gray-800 text-xs font-bold transition-all ${
              isSoundEnabled
                ? "bg-emerald-50 dark:bg-emerald-950/20 text-[#16A34A] border-emerald-100"
                : "bg-gray-50 dark:bg-gray-900 text-gray-400"
            }`}
          >
            {isSoundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
            <span>{isSoundEnabled ? "Audio Chime ON" : "Audio Chime MUTED"}</span>
          </button>

          {/* Simulator toggle — Loop 31/120: dead switch (flips a label,
              generates nothing). Demo tooling, DEV-only in prod builds. */}
          {import.meta.env.DEV && (
          <button
            onClick={() => {
              setIsSimulatorEnabled(!isSimulatorEnabled);
              console.log(`[SIMULATOR] Order Generator changed to: ${!isSimulatorEnabled}`);
            }}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl border text-xs font-bold transition-all ${
              isSimulatorEnabled
                ? "bg-amber-50 dark:bg-amber-950/20 text-accent dark:text-accent-light border-amber-200"
                : "bg-gray-50 dark:bg-gray-900 text-gray-400 border-gray-100 dark:border-gray-800"
            }`}
          >
            <RefreshCw size={14} className={isSimulatorEnabled ? "animate-spin" : ""} />
            <span>{isSimulatorEnabled ? "Order Generator: ACTIVE" : "Simulator: INACTIVE"}</span>
          </button>
          )}
        </div>
      </div>

      {/* Filters bar */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Store outlet filter */}
        <div className="relative">
          <select
            value={effectiveStoreFilter}
            onChange={(e) => setFilterStore(e.target.value)}
            className="w-full px-4 py-3 text-xs font-bold rounded-2xl border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] text-gray-700 dark:text-gray-300 focus:outline-none"
          >
            <option value="all">ALL STORES OUTLETS</option>
            {storeOptions.map((store) => (
              <option key={store.id} value={store.id}>
                {store.name}
              </option>
            ))}
          </select>
        </div>

        {/* Fulfillment filter */}
        <div className="relative">
          <select
            value={filterFulfillment}
            onChange={(e) => setFilterFulfillment(e.target.value)}
            className="w-full px-4 py-3 text-xs font-bold rounded-2xl border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] text-gray-700 dark:text-gray-300 focus:outline-none"
          >
            <option value="all">ALL FULFILLMENT TYPES</option>
            <option value="delivery">DELIVERY</option>
            <option value="takeaway">TAKEAWAY</option>
            <option value="dinein">DINE-IN</option>
          </select>
        </div>

        {/* Payment filter */}
        <div className="relative">
          <select
            value={filterPayment}
            onChange={(e) => setFilterPayment(e.target.value)}
            className="w-full px-4 py-3 text-xs font-bold rounded-2xl border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] text-gray-700 dark:text-gray-300 focus:outline-none"
          >
            <option value="all">ALL PAYMENT METHODS</option>
            {PAYMENT_METHOD_FILTER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Stream failure banner — a dead listener is not an empty kitchen.
          Retryable in place for every role: re-subscribe with the same scope
          instead of forcing a page reload. */}
      {streamError && viewMode === "live" && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-2xl border border-rose-500/50 bg-rose-950/60 p-3 text-xs font-bold text-rose-200 sm:flex-row sm:items-center sm:justify-between"
        >
          <span>{streamError}</span>
          <button
            type="button"
            onClick={() => {
              setStreamError(null);
              setStreamEpoch((epoch) => epoch + 1);
            }}
            className="self-start rounded-xl border border-rose-300/40 px-3 py-1.5 text-[11px] font-black uppercase tracking-wide hover:bg-rose-900/40 sm:self-auto"
          >
            Retry
          </button>
        </div>
      )}

      {/* An authorised scope that resolves to NO readable outlet (missing or
          revoked regional registry, empty assignment) is a denied/unreadable
          state, never a quiet shift: say it and offer the retry. */}
      {scopeDenied && !streamError && viewMode === "live" && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-2xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/20 px-4 py-3 text-xs font-bold text-amber-800 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between"
        >
          <span>{ORDER_SCOPE_DENIED_MESSAGE}</span>
          <button
            type="button"
            onClick={() => setStreamEpoch((epoch) => epoch + 1)}
            className="self-start rounded-xl border border-amber-500/40 px-3 py-1.5 font-black uppercase tracking-wider hover:bg-amber-100 dark:hover:bg-amber-900/30 sm:self-auto"
          >
            Retry
          </button>
        </div>
      )}

      {/* The Delivery alias read failed but the direct board is still live:
          non-blocking notice with a retry that re-subscribes (a successful
          snapshot clears the flag). */}
      {aliasDegraded && !streamError && viewMode === "live" && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/20 px-4 py-3 text-xs font-bold text-amber-800 dark:text-amber-200"
        >
          <span>
            Delivery-linked orders could not be loaded — direct orders are still live.
          </span>
          <button
            type="button"
            onClick={() => setStreamEpoch((epoch) => epoch + 1)}
            className="shrink-0 rounded-xl border border-amber-500/40 px-3 py-1.5 font-black uppercase tracking-wider hover:bg-amber-100 dark:hover:bg-amber-900/30"
          >
            Retry
          </button>
        </div>
      )}

      {/* Main Workspace content depends on View Mode */}
      {viewMode === "live" ? (
        /* Kanban Live Board View */
        <div className="overflow-x-auto pb-4 no-scrollbar">
          <div className="flex gap-5 min-w-[1600px] h-[680px]">
            {KANBAN_COLUMNS.map((col) => {
              const colOrders = filteredOrders.filter((o) => o.orderStatus === col.status);

              return (
                <div
                  key={col.status}
                  className="flex flex-col w-[300px] shrink-0 bg-white dark:bg-[#181818]/60 rounded-3xl border border-gray-100 dark:border-gray-800/80 p-4 shadow-[0_4px_16px_rgba(0,0,0,0.01)]"
                >
                  {/* Column Header */}
                  <div
                    className={`p-3 rounded-2xl border ${col.bgHeader} mb-4 flex items-center justify-between`}
                  >
                    <span
                      className={`text-xs font-black uppercase tracking-wider ${col.textHeader}`}
                    >
                      {col.title}
                    </span>
                    <span className="h-5 w-5 rounded-md bg-black/5 dark:bg-white/5 text-[10px] font-black flex items-center justify-center font-mono text-gray-600 dark:text-gray-400">
                      {colOrders.length}
                    </span>
                  </div>

                  {/* Column Cards Container */}
                  <div className="flex-1 overflow-y-auto space-y-3 pr-1 no-scrollbar">
                    {colOrders.length === 0 ? (
                      <div className="h-full flex flex-col items-center justify-center text-center p-6 border-2 border-dashed border-gray-100 dark:border-gray-800/40 rounded-2xl">
                        <ShoppingBag size={24} className="text-gray-300 mb-2" />
                        <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                          Queue Empty
                        </span>
                      </div>
                    ) : (
                      colOrders.map((order) => {
                        const placedAtMs = order.placedAt
                          ? new Date(order.placedAt).getTime()
                          : Number.NaN;
                        // An undated order has no elapsed time: never render
                        // "NaNm"/"0m ago" from a fabricated epoch, and never
                        // mark it late off a guess. A future placedAt (clock
                        // skew) clamps to 0 instead of a negative age.
                        const elapsedMins = Number.isFinite(placedAtMs)
                          ? Math.max(0, Math.round((Date.now() - placedAtMs) / 60000))
                          : null;
                        const isLate =
                          elapsedMins !== null &&
                          elapsedMins > 25 &&
                          order.orderStatus !== "Completed" &&
                          order.orderStatus !== "Cancelled";

                        return (
                          <motion.div
                            key={order.id}
                            layoutId={order.id}
                            role="button"
                            tabIndex={0}
                            aria-label={`Open order ${order.id} details`}
                            onClick={(event) => {
                              lastOrderTriggerRef.current = event.currentTarget;
                              setSelectedOrder(order);
                            }}
                            onKeyDown={(event) => {
                              // The card is the only way into the drawer for
                              // Ready / Out-for-Delivery tickets: a mouse-only
                              // div left keyboard and screen-reader operators
                              // with no path at all. Ignore keys from the
                              // nested action buttons (Accept/Prepare/Ready):
                              // they own their own activation.
                              if (event.target !== event.currentTarget) return;
                              if (event.key !== "Enter" && event.key !== " ") return;
                              event.preventDefault();
                              lastOrderTriggerRef.current = event.currentTarget;
                              setSelectedOrder(order);
                            }}
                            className={`p-4 rounded-2xl border bg-white dark:bg-[#1C1C1C] cursor-pointer hover:shadow-md transition-all duration-150 relative group ${
                              isLate
                                ? "border-red-300 dark:border-red-950/40 bg-red-50/10"
                                : "border-gray-100 dark:border-gray-800 hover:border-primary"
                            }`}
                          >
                            {/* Card badge indicators */}
                            <div className="flex items-center justify-between gap-1 mb-2.5">
                              <span
                                className={`text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-lg ${
                                  order.fulfillment === "delivery"
                                    ? "bg-blue-50 dark:bg-blue-950/30 text-blue-600 dark:text-blue-400"
                                    : "bg-orange-50 dark:bg-orange-950/30 text-accent dark:text-accent-light"
                                }`}
                              >
                                {order.fulfillment}
                              </span>

                              <div className="flex items-center gap-1">
                                <Clock size={10} className="text-gray-400" />
                                <span
                                  className={`text-[10px] font-mono font-bold ${isLate ? "text-red-500" : "text-gray-400"}`}
                                >
                                  {elapsedMins === null
                                    ? "not recorded"
                                    : elapsedMins <= 0
                                      ? "just now"
                                      : `${elapsedMins}m ago`}
                                </span>
                              </div>
                            </div>

                            {/* Order short details */}
                            <div className="mb-2.5">
                              <span className="block font-mono font-black text-xs text-primary dark:text-emerald-400 mb-0.5">
                                {order.id}
                              </span>
                              <span className="block font-bold text-xs text-gray-900 dark:text-white truncate">
                                {order.address?.contactName || "Not recorded"}
                              </span>
                            </div>

                            {/* Item overview list */}
                            <div className="border-t border-b border-gray-50 dark:border-gray-800/40 py-2 my-2.5 space-y-1">
                              {order.items.map((it, idx) => (
                                <span
                                  key={idx}
                                  className="block text-xs font-semibold text-gray-600 dark:text-gray-400 line-clamp-1"
                                >
                                  {it.quantity}x {it.name}
                                </span>
                              ))}
                            </div>

                            {/* Invoice total and fast actions */}
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-black font-mono text-gray-900 dark:text-white">
                                ₹{order.totals.grandTotal.toFixed(2)}
                              </span>

                              {/* Action shortcut button */}
                              {canWriteOrders && order.orderStatus === "New" && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmAction({ type: "accept", orderId: order.id });
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-primary hover:bg-[#12582e] text-white text-[10px] font-black uppercase flex items-center gap-1"
                                >
                                  <Check size={11} />
                                  <span>Accept</span>
                                </button>
                              )}
                              {canWriteOrders && order.orderStatus === "Accepted" && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleUpdateStatus(order.id, "Preparing");
                                  }}
                                  disabled={pendingStatusIds.has(order.id)}
                                  className="px-2.5 py-1 rounded-lg bg-accent hover:bg-accent-hover text-white text-[10px] font-black uppercase flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <Play size={11} />
                                  <span>Prepare</span>
                                </button>
                              )}
                              {canWriteOrders && order.orderStatus === "Preparing" && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleUpdateStatus(order.id, "Ready");
                                  }}
                                  disabled={pendingStatusIds.has(order.id)}
                                  className="px-2.5 py-1 rounded-lg bg-[#F59E0B] hover:bg-[#d98b09] text-white text-[10px] font-black uppercase flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <CheckCircle2 size={11} />
                                  <span>Ready</span>
                                </button>
                              )}
                            </div>
                          </motion.div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* History Search & Database Table View */
        <>
          {/* A failed history read is an error, not an empty result: say it
              above the table and offer the retry that reissues the request. */}
          {historyError && (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-2xl border border-rose-500/50 bg-rose-950/60 p-3 text-xs font-bold text-rose-200 sm:flex-row sm:items-center sm:justify-between"
            >
              <span>{historyError}</span>
              <button
                type="button"
                onClick={() => setStreamEpoch((epoch) => epoch + 1)}
                className="self-start rounded-xl border border-rose-300/40 px-3 py-1.5 text-[11px] font-black uppercase tracking-wide hover:bg-rose-900/40 sm:self-auto"
              >
                Retry
              </button>
            </div>
          )}
          <ResponsiveTable
            data={filteredOrders}
            columns={tableColumns}
            searchPlaceholder="Search OMS core database by Customer, ID, Phone, Store..."
            searchFields={["id", "address.contactName", "address.contactPhone", "store.name"]}
            exportFileName="burgonomics-orders-audit"
            windowTruncated={historyTruncated}
            isLoading={historyLoading}
            loadingLabel="Loading order history"
            errorMessage={historyError}
            onRowClick={(row) => {
              // The table row is a drawer entry path too. Remember whatever had
              // focus (the row's details button, a cell control, or <body> for
              // a plain mouse click) so the deferred restore below has a
              // target: a connected one is refocused, and a <body>/detached one
              // resolves to the board heading instead of dropping focus.
              lastOrderTriggerRef.current = captureOrderOpener();
              setSelectedOrder(row);
            }}
          bulkActions={canWriteOrders ? [
            {
              label: "Bulk Accept Incoming",
              // W4-R3-F4: the actor is the signed-in operator (the audit trail
              // must name who accepted), and the fan-out is awaited so one
              // aggregate result is reported instead of N silent promises.
              onClick: async (selected) => {
                const incoming = selected.filter((o) => o.orderStatus === "New");
                if (incoming.length === 0) {
                  toast.info("Nothing to accept — selected orders are already in progress.");
                  return;
                }
                const results = await Promise.all(
                  incoming.map((o) =>
                    handleUpdateStatus(
                      o.id,
                      "Accepted",
                      operatorLabel,
                      `Accepted by ${operatorLabel}`,
                    ),
                  ),
                );
                const accepted = results.filter(Boolean).length;
                const failed = incoming.length - accepted;
                if (accepted > 0) {
                  toast.success(
                    failed === 0
                      ? `${accepted} order${accepted === 1 ? "" : "s"} accepted.`
                      : `${accepted} order${accepted === 1 ? "" : "s"} accepted, ${failed} failed — the board shows what is still New.`,
                  );
                }
              },
            },
            {
              // F1: cancels only — no refund call exists on this path, and the
              // label must not pretend otherwise.
              label: BULK_CANCEL_LABEL,
              variant: "danger",
              onClick: (selected) => {
                const cancellable = selectBulkCancellable(selected);
                const blocked = selected.filter(
                  (o) => courierCancelBlockReason(o as Record<string, any>) !== null,
                );
                if (cancellable.length === 0) {
                  if (blocked.length > 0) {
                    toast.error("Nothing cancelled — those orders have live courier bookings", {
                      description:
                        "Cancel the courier booking in the Delivery Queue first, then cancel the order.",
                    });
                  } else {
                    toast.info("Nothing to cancel — selected orders are already settled.");
                  }
                  return;
                }
                if (blocked.length > 0) {
                  toast.info(
                    `${blocked.length} order${blocked.length === 1 ? "" : "s"} left out of this cancel`,
                    {
                      description:
                        "They have a live (or unconfirmed-cancel) courier booking. Settle it in the Delivery Queue first.",
                    },
                  );
                }
                setBulkCancelSelection(cancellable);
              },
            },
          ] : []}
          />
        </>
      )}

      {/* Slide-Over Split Panel Drawer for Detailed Order View */}
      <AnimatePresence>
        {selectedOrder && (
          <>
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.5 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedOrder(null)}
              className="fixed inset-0 bg-black z-40 backdrop-blur-[2px]"
            />

            {/* Slide over layout container */}
            <motion.div
              ref={orderDrawerRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="order-detail-dialog-title"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", damping: 26, stiffness: 220 }}
              className="fixed inset-y-0 right-0 z-50 w-full max-w-[800px] bg-white dark:bg-[#1A1A1A] border-l border-gray-100 dark:border-gray-800 shadow-2xl flex flex-col overflow-hidden font-sans"
            >
              {/* Drawer Header */}
              <div className="px-6 py-5 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between bg-gray-50/50 dark:bg-gray-900/10">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-2xl bg-primary/5 dark:bg-primary/10 flex items-center justify-center text-primary dark:text-emerald-400">
                    <ShoppingBag size={18} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        id="order-detail-dialog-title"
                        className="font-mono font-black text-base text-primary dark:text-emerald-400"
                      >
                        {selectedOrder.id}
                      </span>
                      <span className="text-[10px] font-black uppercase tracking-wider text-accent dark:text-accent-light bg-orange-50 dark:bg-orange-950/20 px-2 py-0.5 rounded-lg">
                        {selectedOrder.fulfillment}
                      </span>
                    </div>
                    <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                      PLACED AT: {istDateTimeLabel(selectedOrder.placedAt) ?? "not recorded"}
                    </span>
                  </div>
                </div>
                <button
                  type="button" aria-label="Close order details"
                  onClick={() => setSelectedOrder(null)}
                  className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl text-gray-400 hover:text-gray-600 transition-colors"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Drawer Body - Split Layout */}
              <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-12 gap-6 no-scrollbar">
                {/* LEFT COLUMN (45%): Customer, Address, Instruction Notes, Milestone Timeline */}
                <div className="md:col-span-5 space-y-6">
                  {/* Customer Information Card */}
                  <div className="p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-900/10 border border-gray-100 dark:border-gray-800 space-y-4">
                    <span className="block text-[10px] font-black uppercase tracking-widest text-primary dark:text-emerald-400">
                      Customer Profile
                    </span>
                    <div className="flex items-start gap-3">
                      <div className="h-9 w-9 rounded-xl bg-gray-100 dark:bg-gray-800 flex items-center justify-center text-gray-500">
                        <User size={15} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <span className="block font-black text-sm text-gray-900 dark:text-white truncate">
                          {selectedOrder.address?.contactName || "Not recorded"}
                        </span>
                        {selectedOrder.customerCohort && (
                          <div className="flex items-center gap-1 text-xs text-accent dark:text-accent-light font-bold mt-0.5">
                            <Award size={13} />
                            <span>{selectedOrder.customerCohort}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="space-y-2 border-t border-gray-100 dark:border-gray-800/40 pt-3 text-xs">
                      <div className="flex items-center gap-2 text-gray-600 dark:text-gray-400 font-bold">
                        <Phone size={13} className="text-gray-400" />
                        <span>{selectedOrder.address?.contactPhone || "Not recorded"}</span>
                      </div>
                      {selectedOrder.customerEmail && (
                        <div className="flex items-center gap-2 text-gray-600 dark:text-gray-400 font-bold">
                          <Mail size={13} className="text-gray-400" />
                          <span className="truncate">{selectedOrder.customerEmail}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Delivery / Address details */}
                  {selectedOrder.fulfillment === "delivery" && selectedOrder.address && (
                    <div className="p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-900/10 border border-gray-100 dark:border-gray-800 space-y-3">
                      <span className="block text-[10px] font-black uppercase tracking-widest text-blue-600 dark:text-blue-400">
                        Delivery Address
                      </span>
                      <div className="flex gap-2 text-xs">
                        <MapPin size={15} className="text-gray-400 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <span className="font-bold text-gray-900 dark:text-white">
                            {selectedOrder.address.label}
                          </span>
                          <p className="text-gray-500">
                            {selectedOrder.address.line1}, {selectedOrder.address.line2}
                          </p>
                          <p className="text-gray-400 font-bold text-[10px]">
                            Landmark: {selectedOrder.address.landmark}
                          </p>
                        </div>
                      </div>

                      {selectedOrder.fulfillmentInstructions && (
                        <div className="bg-blue-50/50 dark:bg-blue-950/10 border border-blue-100/50 p-2.5 rounded-xl text-[11px] text-blue-700 dark:text-blue-400 font-bold">
                          <span>Note: {selectedOrder.fulfillmentInstructions}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Special Kitchen Notes */}
                  {selectedOrder.notes && (
                    <div className="p-4 rounded-2xl bg-amber-50/40 dark:bg-amber-950/5 border border-amber-100/60 text-xs">
                      <span className="block text-[10px] font-black uppercase tracking-widest text-amber-600 dark:text-amber-400 mb-2">
                        Customer Instructions
                      </span>
                      <p className="text-gray-600 dark:text-gray-300 font-medium italic">
                        "{selectedOrder.notes}"
                      </p>
                    </div>
                  )}

                  {/* Chronological Milestone Timeline */}
                  <div className="space-y-4 pt-2">
                    <span className="block text-[10px] font-black uppercase tracking-widest text-gray-400">
                      Chronological Logs
                    </span>
                    <div className="relative border-l-2 border-gray-100 dark:border-gray-800 pl-4 ml-2.5 space-y-5 text-xs">
                      {selectedOrder.timeline.map((step, idx) => (
                        <div key={idx} className="relative">
                          {/* Pulsing state dot */}
                          <div
                            className={`absolute -left-[23px] top-0 h-3 w-3 rounded-full border bg-white dark:bg-[#1A1A1A] ${
                              idx === selectedOrder.timeline.length - 1
                                ? "border-primary bg-primary dark:border-emerald-400 dark:bg-emerald-400 animate-pulse"
                                : "border-gray-300"
                            }`}
                          />
                          <div>
                            <div className="flex items-center justify-between mb-0.5">
                              <span className="font-bold text-gray-900 dark:text-white">
                                {step.title}
                              </span>
                              <span className="text-[10px] text-gray-400 font-mono font-bold">
                                {istDateTimeLabel(step.timestamp) ?? "not recorded"}
                              </span>
                            </div>
                            <span className="block text-[10px] font-black uppercase text-accent dark:text-accent-light">
                              {step.actor}
                            </span>
                            <p className="text-gray-500 mt-0.5">{step.description}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* RIGHT COLUMN (55%): Invoice Breakdown, Totals, Payment Details, Petpooja Sync */}
                <div className="md:col-span-7 space-y-6 border-t md:border-t-0 md:border-l border-gray-100 dark:border-gray-800/80 pt-6 md:pt-0 md:pl-6">
                  {/* Items Invoice list */}
                  <div className="space-y-3">
                    <span className="block text-[10px] font-black uppercase tracking-widest text-gray-400">
                      Order Invoice Items
                    </span>
                    <div className="divide-y divide-gray-100 dark:divide-gray-800/40">
                      {selectedOrder.items.map((item, idx) => (
                        <div
                          key={idx}
                          className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-4 text-xs"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5">
                              <span className="h-5 w-5 bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-lg flex items-center justify-center font-mono font-bold text-[10px]">
                                {item.quantity}
                              </span>
                              <span className="font-bold text-gray-900 dark:text-white">
                                {item.name}
                              </span>
                            </div>
                            {item.customizations && item.customizations.length > 0 && (
                              <div className="pl-6 space-y-0.5">
                                {item.customizations.map((cust: any, cIdx: number) => (
                                  <span
                                    key={cIdx}
                                    className="block text-[10px] text-gray-400 font-medium"
                                  >
                                    + {cust.name || cust.optionName} (+₹
                                    {cust.price || cust.priceDelta || 0})
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                          <span className="font-mono font-bold text-gray-900 dark:text-white shrink-0">
                            ₹
                            {(
                              ((item.price ?? item.unitPrice ?? 0) as number) * item.quantity
                            ).toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>

                    {/* Financial Summary panel */}
                    <div className="border-t border-gray-100 dark:border-gray-800/60 pt-3 space-y-2 text-xs font-semibold">
                      <div className="flex items-center justify-between text-gray-500">
                        <span>Items Subtotal</span>
                        <span className="font-mono">
                          ₹{selectedOrder.totals.subtotal.toFixed(2)}
                        </span>
                      </div>
                      {(selectedOrder.totals.discount ?? 0) > 0 && (
                        <div className="flex items-center justify-between text-emerald-500">
                          <span>Discounts / Coupon</span>
                          <span className="font-mono">
                            -₹{(selectedOrder.totals.discount ?? 0).toFixed(2)}
                          </span>
                        </div>
                      )}
                      {(selectedOrder.totals.deliveryCharge ??
                        selectedOrder.totals.deliveryFee ??
                        0) > 0 && (
                        <div className="flex items-center justify-between text-gray-500">
                          <span>Delivery Logistics</span>
                          <span className="font-mono">
                            ₹
                            {(
                              selectedOrder.totals.deliveryCharge ??
                              selectedOrder.totals.deliveryFee ??
                              0
                            ).toFixed(2)}
                          </span>
                        </div>
                      )}
                      {(selectedOrder.totals.packagingCharge ??
                        selectedOrder.totals.packingFee ??
                        0) > 0 && (
                        <div className="flex items-center justify-between text-gray-500">
                          <span>Eco Packaging</span>
                          <span className="font-mono">
                            ₹
                            {(
                              selectedOrder.totals.packagingCharge ??
                              selectedOrder.totals.packingFee ??
                              0
                            ).toFixed(2)}
                          </span>
                        </div>
                      )}
                      {(() => {
                        // GST truth (owner decision 2026-12-16): new orders ADD
                        // 5% at checkout on food + packaging, so the row must
                        // say "GST (5%)" and sit inside the additive math that
                        // reaches the grand total. Legacy orders stay inclusive.
                        const gst = gstDisplayFor(selectedOrder.totals);
                        return (
                          <div className="flex items-center justify-between text-gray-500">
                            <span>{gst.label}</span>
                            <span className="font-mono">₹{gst.amount.toFixed(2)}</span>
                          </div>
                        );
                      })()}

                      <div className="flex items-center justify-between border-t border-gray-100 dark:border-gray-800 pt-3 font-mono font-black text-sm text-gray-900 dark:text-white">
                        <span>Grand Total</span>
                        <span>₹{selectedOrder.totals.grandTotal.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Payment Verification Information */}
                  <div className="p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-900/10 border border-gray-100 dark:border-gray-800 space-y-3">
                    <span className="block text-[10px] font-black uppercase tracking-widest text-gray-400">
                      Payment Gateway Details
                    </span>
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 font-bold text-gray-600 dark:text-gray-400">
                        <CreditCard size={14} className="text-gray-400" />
                        <span>{selectedOrder.payment.label}</span>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-black uppercase ${
                          PAYMENT_BADGE_TONE[paymentStatusTone(selectedOrder.paymentStatus)]
                        }`}
                      >
                        {selectedOrder.paymentStatus}
                      </span>
                    </div>

                    <div className="space-y-1.5 border-t border-gray-100 dark:border-gray-800/40 pt-2.5 text-[11px] font-mono font-semibold text-gray-400">
                      <div className="flex justify-between">
                        <span>Payment reference:</span>
                        <span className="text-gray-700 dark:text-gray-300 select-all">
                          {receiptTxnReference(
                            selectedOrder.payment,
                            selectedOrder.paymentStatus,
                          )}
                        </span>
                      </div>
                      {selectedOrder.payment.paidAt && (
                        <div className="flex justify-between">
                          <span>Settled At:</span>
                          <span className="text-gray-600 dark:text-gray-400">
                            {istDateTimeLabel(selectedOrder.payment.paidAt) ?? "not recorded"}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Petpooja POS Integration Panel */}
                  <div className="p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-900/10 border border-gray-100 dark:border-gray-800 space-y-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase tracking-widest text-accent dark:text-accent-light">
                        Petpooja POS API Link
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 text-[10px] font-black uppercase ${
                          CHIP_TEXT_TONE[petpoojaStatusTone(selectedOrder.petpoojaStatus)]
                        }`}
                        title={
                          selectedOrder.petpoojaKotFailed
                            ? PETPOOJA_KOT_FAILED_LABEL
                            : selectedOrder.petpoojaStatus === "Unconfirmed"
                              ? PETPOOJA_KOT_UNCONFIRMED_LABEL
                              : undefined
                        }
                      >
                        <Sliders size={12} />
                        <span>
                          {selectedOrder.petpoojaKotFailed
                            ? PETPOOJA_KOT_FAILED_LABEL
                            : selectedOrder.petpoojaStatus === "Unconfirmed"
                              ? PETPOOJA_KOT_UNCONFIRMED_LABEL
                              : selectedOrder.petpoojaStatus}
                        </span>
                      </span>
                    </div>

                    <div className="space-y-2 text-[11px] font-mono font-semibold text-gray-400">
                      <div className="flex justify-between">
                        <span>Restaurant ID:</span>
                        <span className="text-gray-600 dark:text-gray-300">
                          {selectedRestIdText}
                          {selectedRestIdState?.status === "error" && (
                            <button
                              type="button"
                              onClick={() => setRestIdAttempt((attempt) => attempt + 1)}
                              className="ml-2 underline decoration-dotted text-accent dark:text-accent-light hover:text-accent-hover"
                            >
                              retry
                            </button>
                          )}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>KOT Number:</span>
                        <span className="text-gray-700 dark:text-gray-300">
                          {selectedOrder.petpoojaDetails?.kotId ||
                            (selectedOrder.petpoojaKotFailed
                              ? "Failed — retry or print"
                              : selectedOrder.petpoojaKotUnconfirmed
                                ? "Unconfirmed — check the printer"
                                : "Pending acceptance")}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>POS Ticket ID:</span>
                        <span className="text-gray-700 dark:text-gray-300">
                          {selectedOrder.petpoojaDetails?.posOrderId || "Not synced"}
                        </span>
                      </div>
                    </div>

                    {/* P1-K: the KOT print is ambiguous, so a plain re-Push is
                        deduped by the server and cannot fix it. Only a human
                        looking at the printer can settle it. */}
                    {(selectedOrder.petpoojaKotUnconfirmed || selectedOrder.petpoojaKotFailed) && (
                      <PetpoojaKotResolver
                        failed={selectedOrder.petpoojaKotFailed === true}
                        orderId={selectedOrder.id}
                        role={selectedRole}
                        theme="admin"
                        onResolve={(params) => partnerFunctionsApi.resolvePetpoojaKot(params)}
                        onResolved={() => {
                          const resolvedId = selectedOrder.id;
                          setOrders((prev) =>
                            prev.map((o) =>
                              o.id === resolvedId
                                ? {
                                    ...o,
                                    petpoojaKotUnconfirmed: false,
                                    petpoojaKotFailed: false,
                                    petpoojaStatus:
                                      o.petpoojaStatus === "Unconfirmed" || o.petpoojaStatus === "Failed"
                                        ? "Pending"
                                        : o.petpoojaStatus,
                                  }
                                : o
                            )
                          );
                          setSelectedOrder((prev) =>
                            prev && prev.id === resolvedId
                              ? { ...prev, petpoojaKotUnconfirmed: false, petpoojaKotFailed: false }
                              : prev
                          );
                        }}
                      />
                    )}

                    <div className="flex gap-2 border-t border-gray-100 dark:border-gray-800/40 pt-3">
                      {canWriteOrders ? (
                        <button
                          onClick={() =>
                            setConfirmAction({ type: "petpooja", orderId: selectedOrder.id })
                          }
                          className="flex-1 py-2 text-[10px] font-black uppercase rounded-xl border border-orange-200 text-accent dark:text-accent-light hover:bg-orange-50/30 transition-all"
                        >
                          Push to POS
                        </button>
                      ) : (
                        <p className="text-[10px] font-bold text-gray-400">
                          Your role cannot push to the POS (read-only).
                        </p>
                      )}
                    </div>
                    {/* F2: POS sync state is server-owned. The old local
                        bypass button flipped a React flag to a fabricated
                        "Bypassed" badge that vanished on the next snapshot, so
                        it is gone. This note states the real constraint. */}
                    <p className="text-[10px] font-medium text-gray-400 leading-relaxed">
                      POS sync state is written by the server only. Skipping the POS for this
                      order must be recorded server-side — this screen cannot mark it bypassed.
                    </p>
                  </div>

                  {/* Delivery partner panel (Only if delivery and dispatch state) */}
                  {selectedOrder.fulfillment === "delivery" && (
                    <div className="p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-900/10 border border-gray-100 dark:border-gray-800 space-y-3">
                      <span className="block text-[10px] font-black uppercase tracking-widest text-blue-600 dark:text-blue-400">
                        Delivery Logistics Assignment
                      </span>
                      <div className="flex items-center justify-between text-xs font-bold text-gray-600 dark:text-gray-400">
                        <span>Assigned Rider:</span>
                        <span className="text-gray-900 dark:text-white">
                          {selectedOrder.deliveryPartner?.name || "Awaiting assignment"}
                        </span>
                      </div>
                      {selectedOrder.deliveryPartner?.phone && (
                        <div className="flex items-center justify-between text-xs font-bold text-gray-600 dark:text-gray-400">
                          <span>Rider Contact:</span>
                          <span className="text-gray-900 dark:text-white">
                            {selectedOrder.deliveryPartner.phone}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Thermal receipt Printing Triggers */}
                  <div className="p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-900/10 border border-gray-100 dark:border-gray-800 space-y-3">
                    <span className="block text-[10px] font-black uppercase tracking-widest text-gray-400">
                      Print Physical Thermal Tickets
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => setPrintReceiptData({ order: selectedOrder, type: "KOT" })}
                        className="py-2.5 text-xs font-bold rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-50 flex items-center justify-center gap-1.5 transition-all"
                      >
                        <Printer size={13} />
                        <span>Kitchen KOT</span>
                      </button>
                      <button
                        onClick={() =>
                          setPrintReceiptData({ order: selectedOrder, type: "INVOICE" })
                        }
                        className="py-2.5 text-xs font-bold rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-50 flex items-center justify-center gap-1.5 transition-all"
                      >
                        <FileText size={13} />
                        <span>
                          {typeof selectedOrder.store.gstin === "string" &&
                          selectedOrder.store.gstin.trim()
                            ? "Tax Invoice"
                            : "Customer Receipt"}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Drawer Footer Actions Control panel */}
              <div className="p-6 border-t border-gray-100 dark:border-gray-800 bg-gray-50/40 dark:bg-gray-900/10 flex flex-wrap gap-3">
                {/* Status writes are gated by the server role matrix: a
                    regional/support viewer gets a read-only board, not a wall. */}
                {!canWriteOrders && (
                  <p
                    className="basis-full text-[11px] font-bold text-gray-500 dark:text-gray-400"
                    role="note"
                  >
                    Read-only access: this role can view orders but cannot change their status.
                  </p>
                )}

                {/* 1. New -> Accept/Reject */}
                {canWriteOrders && selectedOrder.orderStatus === "New" && (
                  <>
                    <button
                      onClick={() =>
                        setConfirmAction({ type: "accept", orderId: selectedOrder.id })
                      }
                      className="flex-1 py-3 px-4 bg-primary hover:bg-[#11572c] text-white font-black text-xs uppercase tracking-wider rounded-2xl shadow-md transition-all flex items-center justify-center gap-1.5"
                    >
                      <Check size={14} />
                      <span>Accept Order</span>
                    </button>
                    <button
                      onClick={() =>
                        setConfirmAction({ type: "reject", orderId: selectedOrder.id })
                      }
                      className="py-3 px-4 bg-red-50 hover:bg-red-100 text-[#DC2626] font-black text-xs uppercase tracking-wider rounded-2xl transition-all"
                    >
                      Reject
                    </button>
                  </>
                )}

                {/* 2. Accepted -> Start Preparing */}
                {canWriteOrders && selectedOrder.orderStatus === "Accepted" && (
                  <button
                    onClick={() => handleUpdateStatus(selectedOrder.id, "Preparing")}
                    disabled={pendingStatusIds.has(selectedOrder.id)}
                    className="flex-1 py-3 px-4 bg-accent hover:bg-accent-hover text-white font-black text-xs uppercase tracking-wider rounded-2xl shadow-md transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Play size={14} />
                    <span>Send to Kitchen (Prepare)</span>
                  </button>
                )}

                {/* 3. Preparing -> Mark Ready */}
                {canWriteOrders && selectedOrder.orderStatus === "Preparing" && (
                  <button
                    onClick={() => handleUpdateStatus(selectedOrder.id, "Ready")}
                    disabled={pendingStatusIds.has(selectedOrder.id)}
                    className="flex-1 py-3 px-4 bg-[#F59E0B] hover:bg-[#da8c0a] text-white font-black text-xs uppercase tracking-wider rounded-2xl shadow-md transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <CheckCircle2 size={14} />
                    <span>Mark Ready (Packed)</span>
                  </button>
                )}

                {/* 4. Ready -> Complete or Dispatch */}
                {canWriteOrders && selectedOrder.orderStatus === "Ready" && (
                  <>
                    {selectedOrder.fulfillment === "delivery" ? (
                      <>
                        <button
                          onClick={() => handleUpdateStatus(selectedOrder.id, "Out for Delivery")}
                          // The server refuses this advance with 409
                          // DISPATCH_RIDER_REQUIRED when no rider exists: gate on
                          // the same evidence instead of dialling a guaranteed 409.
                          disabled={!selectedCanDispatch}
                          title={selectedCanDispatch ? undefined : NO_RIDER_DISPATCH_COPY}
                          className="flex-1 py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white font-black text-xs uppercase tracking-wider rounded-2xl shadow-md transition-all flex items-center justify-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <ArrowRight size={14} />
                          {/* Honest label: this advances the status, it does NOT
                              assign or book a rider. */}
                          <span>Mark Out for Delivery</span>
                        </button>
                        {!selectedCanDispatch && (
                          <p
                            className="basis-full text-[11px] font-bold text-amber-700 dark:text-amber-300"
                            role="note"
                          >
                            {NO_RIDER_DISPATCH_COPY}
                          </p>
                        )}
                      </>
                    ) : (
                      <button
                        onClick={() => handleUpdateStatus(selectedOrder.id, "Completed")}
                        className="flex-1 py-3 px-4 bg-primary hover:bg-[#11572c] text-white font-black text-xs uppercase tracking-wider rounded-2xl shadow-md transition-all flex items-center justify-center gap-1.5"
                      >
                        <Check size={14} />
                        <span>Mark Handed Over / Settled</span>
                      </button>
                    )}
                  </>
                )}

                {/* 5. Out for delivery -> Complete. A delivery handover needs the
                    customer's OTP; the server refuses a plain Completed bump. */}
                {canWriteOrders && selectedOrder.orderStatus === "Out for Delivery" && (
                  <button
                    onClick={() => {
                      if (selectedOrder.fulfillment === "delivery") {
                        setOtpOrder(selectedOrder);
                      } else {
                        handleUpdateStatus(selectedOrder.id, "Completed");
                      }
                    }}
                    className="flex-1 py-3 px-4 bg-primary hover:bg-[#11572c] text-white font-black text-xs uppercase tracking-wider rounded-2xl shadow-md transition-all flex items-center justify-center gap-1.5"
                  >
                    <CheckCircle2 size={14} />
                    <span>
                      {selectedOrder.fulfillment === "delivery"
                        ? "Verify Handover OTP & Deliver"
                        : "Mark Completed"}
                    </span>
                  </button>
                )}

                {/* Standard Cancellation safety-valve for non-settled */}
                {canWriteOrders &&
                  selectedOrder.orderStatus !== "Completed" &&
                  selectedOrder.orderStatus !== "Cancelled" &&
                  selectedOrder.orderStatus !== "Refunded" &&
                  selectedOrder.orderStatus !== "Needs Review" && (
                    <>
                      <button
                        onClick={() => {
                          // A live courier booking (or an unconfirmed remote
                          // cancellation) belongs to the Delivery Queue: voiding
                          // the order here would orphan the rider.
                          const reason = courierCancelBlockReason(selectedOrder);
                          if (reason) {
                            toast.error("Order NOT cancelled", { description: reason });
                            return;
                          }
                          setConfirmAction({ type: "cancel", orderId: selectedOrder.id });
                        }}
                        className="py-3 px-4 bg-red-50 text-red-500 hover:bg-red-100 text-xs font-black uppercase rounded-2xl transition-all"
                      >
                        Void Order
                      </button>
                      {selectedVoidBlockReason && (
                        <p
                          className="basis-full text-[11px] font-bold text-rose-600 dark:text-rose-400"
                          role="note"
                        >
                          {selectedVoidBlockReason}
                        </p>
                      )}
                    </>
                  )}

                {/* Refund route for completed orders */}
                {canTriggerBoardRefund(selectedRole, selectedOrder) && (
                  <button
                    onClick={() =>
                      setConfirmAction({ type: "refund", orderId: selectedOrder.id })
                    }
                    className="py-3 px-5 bg-purple-50 text-purple-600 hover:bg-purple-100 text-xs font-black uppercase rounded-2xl transition-all"
                  >
                    Trigger Gateway Refund
                  </button>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* F1: bulk cancel confirmation gate — cancels only, never refunds. */}
      {bulkCancelSelection && (
        <ConfirmDialog
          isOpen={true}
          isDestructive={true}
          onClose={() => setBulkCancelSelection(null)}
          onConfirm={async () => {
            const selection = bulkCancelSelection;
            // The selection was staged from an older snapshot. Resolve each
            // order from the current read (live stream state, or a fresh
            // history read) so a courier booked after staging is honoured.
            let freshRows: RichOrder[];
            try {
              if (viewMode === "live") {
                freshRows = orders;
              } else {
                const page = await adminOrdersService.getHistory(
                  boardStoreFilter,
                  HISTORY_PAGE_LIMIT,
                );
                freshRows = page.rows;
              }
            } catch {
              throw new Error(
                "Could not re-check the selected orders for live courier bookings - nothing was cancelled.",
              );
            }
            const resolvedRows = selection.map(
              (staged) => freshRows.find((row) => row.id === staged.id) ?? null,
            );
            const missing = resolvedRows.filter((row) => row === null).length;
            const currentRows = resolvedRows.filter(
              (row): row is RichOrder => row !== null,
            );
            const blocked = currentRows.filter(
              (o) => courierCancelBlockReason(o as Record<string, any>) !== null,
            );
            const permitted = currentRows.filter(
              (o) => courierCancelBlockReason(o as Record<string, any>) === null,
            );
            if (missing > 0) {
              toast.error(
                `${missing} order${missing === 1 ? "" : "s"} NOT cancelled`,
                {
                  description:
                    "No longer present in the current order read. Refresh the board before retrying.",
                },
              );
            }
            if (blocked.length > 0) {
              toast.error(
                `${blocked.length} order${blocked.length === 1 ? "" : "s"} NOT cancelled`,
                {
                  description:
                    "They have a live (or unconfirmed-cancel) courier booking. Settle it in the Delivery Queue first.",
                },
              );
            }
            if (permitted.length === 0) {
              throw new Error(
                blocked.length > 0
                  ? "No orders were cancelled - every selected order has a live courier booking. Cancel the bookings in the Delivery Queue first."
                  : "No orders were cancelled - the selected orders are no longer present in the current order read.",
              );
            }
            const results = await Promise.all(
              permitted.map((o) =>
                handleUpdateStatus(
                  o.id,
                  "Cancelled",
                  operatorLabel,
                  "Bulk cancellation — no refund issued",
                ),
              ),
            );
            const cancelled = results.filter(Boolean).length;
            if (cancelled === 0 && permitted.length > 0) {
              throw new Error("Bulk cancellation failed — no orders were cancelled.");
            }
            if (cancelled > 0) {
              toast.success(
                `${cancelled} order${cancelled === 1 ? "" : "s"} cancelled — no refund was issued.`,
              );
            }
          }}
          title={`Cancel ${bulkCancelSelection.length} selected order${bulkCancelSelection.length === 1 ? "" : "s"}?`}
          description={bulkCancelDescription(bulkCancelSelection)}
          confirmLabel="Cancel orders — no refund"
        />
      )}

      {/* Confirmation Dialog overlays */}
      {confirmAction && (
        <ConfirmDialog
          isOpen={true}
          isDestructive={
            confirmAction.type === "reject" ||
            confirmAction.type === "cancel" ||
            confirmAction.type === "refund"
          }
          onClose={() => setConfirmAction(null)}
          onConfirm={async () => {
            // Loop 32/120: money/sync actions MUST hit the server (see refund
            // + petpooja branches below) — never local flips with fake logs.
            // Audit actor is the signed-in operator, never a hardcoded name.
            const actorLabel = operatorLabel;

            if (confirmAction.type === "accept") {
              const ok = await handleUpdateStatus(
                confirmAction.orderId,
                "Accepted",
                actorLabel,
                // W4-R3-F3: acceptance alone does NOT print or push to the POS
                // (only cash/walk-in orders queue a KOT on accept; the Petpooja
                // panel reports the real sync state). The audit line says what
                // actually happened, not what the operator hopes happened.
                `Accepted by ${actorLabel}`,
              );
              if (!ok) {
                throw new Error("Failed to accept order.");
              }
            } else if (confirmAction.type === "reject") {
              const ok = await handleUpdateStatus(
                confirmAction.orderId,
                "Cancelled",
                actorLabel,
                "Store manager rejected order due to high operational volume",
              );
              if (!ok) {
                throw new Error("Failed to reject order.");
              }
            } else if (confirmAction.type === "cancel") {
              const target =
                orders.find((o) => o.id === confirmAction.orderId) ??
                (selectedOrder?.id === confirmAction.orderId ? selectedOrder : null);
              // Defence in depth: the stream may have attached a courier
              // between opening the dialog and confirming.
              const reason = courierCancelBlockReason(target);
              if (reason) {
                toast.error("Order NOT cancelled", { description: reason });
                throw new Error(reason);
              }
              const ok = await handleUpdateStatus(
                confirmAction.orderId,
                "Cancelled",
                actorLabel,
                "Voided and cancelled session",
              );
              if (!ok) {
                throw new Error("Failed to cancel order.");
              }
            } else if (confirmAction.type === "refund") {
              const target = orders.find((o) => o.id === confirmAction.orderId);
              if (!target || !canTriggerBoardRefund(selectedRole, target)) {
                toast.error("Refund NOT issued — this account cannot release this refund.", {
                  description:
                    "Refunds are released by brand admins from a Completed, Paid order.",
                });
                throw new Error("This account cannot release this refund from the order board.");
              } else {
                const allowance = opsRefundAllowance(target);
                if (allowance.status !== "refundable") {
                  toast.error(
                    allowance.status === "fully_refunded"
                      ? "Refund NOT issued — this order is already fully refunded."
                      : "Refund NOT issued — the remaining amount cannot be derived here.",
                    {
                      description:
                        allowance.status === "fully_refunded"
                          ? "Nothing is left to return on this capture."
                          : "A partial refund is recorded without a cumulative total. Reconcile the order in Payments before releasing more money.",
                    },
                  );
                  throw new Error("Nothing refundable remains on this order.");
                }
                const request = buildOpsRefundRequest(target);
                if (!request) {
                  toast.error("Refund NOT issued — no Razorpay payment id on this order.", {
                    description:
                      "A brand admin must locate the capture in Payments and release the refund manually.",
                  });
                  throw new Error("No Razorpay payment id on this order.");
                } else {
                  try {
                    const res = await partnerFunctionsApi.releaseRefund(request);
                    toast.success(
                      `Refund of ₹${allowance.remainingRupees.toFixed(2)} released via Razorpay (ID: ${(res as any)?.id ?? "confirmed"}).`,
                      {
                        description:
                          allowance.refundedRupees > 0
                            ? `Remaining balance only — ₹${allowance.refundedRupees.toFixed(2)} had already been refunded.`
                            : undefined,
                      },
                    );
                  } catch (err) {
                    toast.error(
                      isUncertainRefundError(err)
                        ? "Refund outcome uncertain — reconcile before retrying."
                        : "Refund NOT issued — no money moved.",
                      {
                        description: err instanceof Error ? err.message : String(err),
                      },
                    );
                    throw err;
                  }
                }
              }
            } else if (confirmAction.type === "petpooja") {
              // Exactly one toast per failed push. A `{ success: false }`
              // answer is a server refusal already surfaced below with the
              // outcome's own wording, so the catch must not toast it again.
              // A thrown error is a transport, timeout or HTTP failure with no
              // proof of what reached the POS: never claim "nothing was sent".
              let failureSurfaced = false;
              try {
                const res = await partnerFunctionsApi.pushOrderToPetpooja(confirmAction.orderId);
                // `{ success: true }` is not print proof — the server returns it
                // for a deduped push and for an id-less acceptance it parks as
                // accepted_unconfirmed. Never report "Synced" for the latter.
                const subject =
                  orders.find((o) => o.id === confirmAction.orderId) ??
                  (selectedOrder?.id === confirmAction.orderId ? selectedOrder : null);
                // The already-registered POS order id is what tells a deduped
                // `{ success: true }` apart from a fresh push. It lives on the
                // order row (and may ride the response later), so it must be
                // preserved on the subject handed to the describer.
                const responsePosOrderId =
                  res && typeof res === "object" &&
                  typeof (res as unknown as { petpoojaOrderId?: unknown }).petpoojaOrderId === "string"
                    ? (res as unknown as { petpoojaOrderId: string }).petpoojaOrderId
                    : undefined;
                const posOrderId = subject?.petpoojaDetails?.posOrderId ?? responsePosOrderId;
                const outcome = describePetpoojaSyncOutcome(
                  {
                    ...(posOrderId ? { petpoojaOrderId: posOrderId } : {}),
                    petpoojaStatus: subject?.petpoojaKotUnconfirmed ? "accepted_unconfirmed" : undefined,
                    ...(subject?.petpoojaKotUnconfirmed ? { petpoojaAcceptedUnrecorded: true } : {}),
                  },
                  res
                );
                if (!res?.success) {
                  failureSurfaced = true;
                  toast.error(outcome.title, { description: outcome.description });
                  throw new Error(outcome.title);
                }
                if (outcome.tone === "warning") {
                  toast.warning(outcome.title, { description: outcome.description });
                  // Keep the row honest: this order still needs a human.
                  setOrders((prev) =>
                    prev.map((o) =>
                      o.id === confirmAction.orderId
                        ? { ...o, petpoojaKotUnconfirmed: true, petpoojaStatus: "Unconfirmed" }
                        : o
                    )
                  );
                } else if (outcome.tone === "info") {
                  toast.info(outcome.title, { description: outcome.description });
                } else {
                  setOrders((prev) =>
                    prev.map((o) =>
                      o.id === confirmAction.orderId ? { ...o, petpoojaStatus: "Synced" } : o,
                    ),
                  );
                  setSelectedOrder((prev) =>
                    prev && prev.id === confirmAction.orderId
                      ? { ...prev, petpoojaStatus: "Synced" }
                      : prev,
                  );
                  toast.success(outcome.title, { description: outcome.description });
                }
              } catch (err) {
                if (!failureSurfaced) {
                  toast.error(
                    "Petpooja push outcome unknown — check the Petpooja printer before retrying.",
                    {
                      description: err instanceof Error ? err.message : String(err),
                    },
                  );
                }
                throw err;
              }
            }
          }}
          title={
            confirmAction.type === "accept"
              ? "Accept Incoming Order?"
              : confirmAction.type === "reject"
                ? "Reject Order?"
                : confirmAction.type === "cancel"
                  ? "Cancel & Void Order?"
                  : confirmAction.type === "refund"
                    ? "Refund Order Value?"
                    : "Force POS Push?"
          }
          description={
            confirmAction.type === "accept"
              ? // W4-R3-F3: accepting does not itself print or push to the POS.
                // Only cash/walk-in orders queue a KOT on accept; the order's
                // Petpooja panel reports the real print/sync state.
                "This accepts the order and moves it into the kitchen queue. A kitchen ticket is only generated where the POS integration says so — check the order's POS state, not this confirmation."
              : confirmAction.type === "reject"
                ? "Are you sure you want to reject this incoming order? This is permanent."
                : confirmAction.type === "cancel"
                  ? "Warning: Voiding this order will cancel the preparation queue."
                  : confirmAction.type === "refund"
                    ? boardRefundConfirmDescription(
                        orders.find((o) => o.id === confirmAction.orderId),
                      )
                    : "This bypasses the queue and forces a push to the Petpooja POS API."
          }
          confirmLabel={
            confirmAction.type === "accept"
              ? acceptConfirmLabel(
                  orders.find((o) => o.id === confirmAction.orderId) ??
                    (selectedOrder?.id === confirmAction.orderId ? selectedOrder : null),
                )
              : confirmAction.type === "reject"
                ? "Reject Order"
                : confirmAction.type === "cancel"
                  ? "Void Order"
                  : confirmAction.type === "refund"
                    ? "Refund Money"
                    : "Force Push"
          }
        />
      )}

      {/* Handover OTP — the only path to DELIVERED for a delivery order. The
          server verifies the code and flips the status; the board's listener
          then shows the completed row. */}
      {otpOrder && (
        <DeliveryOtpModal
          orderId={otpOrder.id}
          customerName={otpOrder.address?.contactName}
          onVerified={() => {
            setOtpOrder(null);
            toast.success("Handover verified — order delivered.");
          }}
          onClose={() => setOtpOrder(null)}
        />
      )}

      {/* Printable Thermal Receipt Modal overlay */}
      {printReceiptData && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div
            ref={printReceiptRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Thermal ticket preview for order ${printReceiptData.order.id}`}
            className="bg-white dark:bg-[#1A1A1A] w-full max-w-md rounded-3xl overflow-hidden flex flex-col h-[90vh] shadow-2xl"
          >
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
              <span className="text-xs font-black uppercase tracking-wider text-gray-500">
                Thermal Ticket Preview
              </span>
              <button
                type="button" aria-label="Close ticket preview"
                onClick={() => setPrintReceiptData(null)}
                className="p-1 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg text-gray-400"
              >
                <X size={16} />
              </button>
            </div>

            {/* Receipt Tabs */}
            <div className="flex border-b border-gray-100 dark:border-gray-800 p-1 bg-gray-50 dark:bg-gray-900/30">
              {["KOT", "INVOICE", "TAX_RECEIPT"].map((t) => (
                <button
                  key={t}
                  onClick={() => setPrintReceiptData({ ...printReceiptData, type: t as any })}
                  className={`flex-1 py-2 text-[10px] font-black uppercase tracking-wider rounded-xl transition-all ${
                    printReceiptData.type === t
                      ? "bg-white dark:bg-[#1A1A1A] text-primary dark:text-emerald-400 shadow-sm"
                      : "text-gray-400 hover:text-gray-600"
                  }`}
                >
                  {t === "KOT"
                    ? "Kitchen KOT"
                    : t === "INVOICE"
                      ? printReceiptGstin
                        ? "Tax Invoice"
                        : "Customer Receipt"
                      : printReceiptGstin
                        ? "Tax Receipt"
                        : "Payment Receipt"}
                </button>
              ))}
            </div>

            {/* Monospaced Paper Container */}
            <div className="flex-1 overflow-y-auto p-6 bg-gray-100 dark:bg-[#121212] flex justify-center no-scrollbar">
              <div className="bg-white dark:bg-zinc-900 p-6 w-full max-w-[340px] shadow-md border border-gray-200/50 dark:border-zinc-800/60 font-mono text-[11px] leading-relaxed text-black dark:text-zinc-200 select-all overflow-x-hidden">
                <pre className="whitespace-pre-wrap font-mono">
                  {getThermalReceiptText(
                    printReceiptData.order,
                    printReceiptData.type,
                    SLIP_COLUMNS[getStoredPrinterConfig().paperSize],
                  )}
                </pre>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="p-5 border-t border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/10 flex gap-3">
              <button
                aria-label="Print ticket"
                onClick={() => {
                  if (printReceiptInFlightRef.current) return;
                  // A7-CRITICAL: `window.open(..., 'noopener')` returns null by
                  // design, so this button printed nothing while the Settings
                  // test print (a real window) worked. Printing now goes through
                  // one shared slip-document helper: the stored paper width and
                  // copy count are honoured, the text is escaped there, and a
                  // blocked popup is reported instead of silently doing nothing.
                  // r2: the SLIP TEXT is laid out for the same width the print
                  // document is sized for — 58 mm is a 32-column roll, so a
                  // 48-column layout there wraps mid-token at the printer.
                  const config = getStoredPrinterConfig();
                  const columns = SLIP_COLUMNS[config.paperSize];
                  // The print job name is a document title too: never call an
                  // unregistered slip a tax invoice/receipt.
                  const slipTitle =
                    printReceiptData.type === "KOT"
                      ? "KOT"
                      : printReceiptGstin
                        ? printReceiptData.type === "TAX_RECEIPT"
                          ? "Tax Receipt"
                          : "Tax Invoice"
                        : "Payment Receipt";
                  // Latch ONLY once the slip text is in hand: a synchronous
                  // formatting throw must not brick the button for the page's
                  // lifetime.
                  const slipText = getThermalReceiptText(
                    printReceiptData.order,
                    printReceiptData.type,
                    columns,
                  );
                  printReceiptInFlightRef.current = true;
                  const outcome = printSlipDocument({
                    title: `Burgonomics ${slipTitle}`,
                    text: slipText,
                    columns,
                    copies: config.copies,
                  });
                  if (!outcome.started) {
                    // Release immediately: nothing reached the printer, so a
                    // retry tap must work without waiting.
                    printReceiptInFlightRef.current = false;
                    const copy = slipPrintFailureMessage(outcome.reason);
                    toast.error(copy.title, { description: copy.description });
                  } else {
                    // Hold briefly so a double tap while the OS dialog opens
                    // cannot queue a second job.
                    setTimeout(() => {
                      printReceiptInFlightRef.current = false;
                    }, 800);
                  }
                }}
                className="flex-1 py-3 px-4 bg-primary text-white font-black text-xs uppercase tracking-wider rounded-2xl hover:bg-[#12592d] transition-all flex items-center justify-center gap-1.5"
              >
                <Printer size={13} />
                <span>Print Ticket</span>
              </button>
              <button
                onClick={() => {
                  void copyTextWithFeedback(
                    getThermalReceiptText(
                      printReceiptData.order,
                      printReceiptData.type,
                      SLIP_COLUMNS[getStoredPrinterConfig().paperSize],
                    ),
                  );
                }}
                className="py-3 px-4 border border-gray-200 text-gray-500 hover:bg-gray-50 font-black text-xs uppercase rounded-2xl transition-all"
              >
                Copy Text
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * Route adapter for the `/admin/orders/:orderId` deep link. The board itself
 * never reads the URL (unit tests render it directly, outside a Router), so
 * this wrapper is the only consumer of the route param: it feeds the id into
 * the page's `defaultOrderId` entry, which opens that order exactly once.
 */
export function AdminOrderDeepLinkPage() {
  const { orderId } = useParams<{ orderId?: string }>();
  return <AdminOrdersPage defaultOrderId={orderId} />;
}
