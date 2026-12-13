import type { RefundDetails, RefundStatus, RefundWithdrawReason } from "./paymentsData";
import { checkRefundReleaseReadiness } from "../services/adminRefundContract";

export type RefundTab = "ALL" | RefundStatus;

/**
 * Ledger search + tab projection.
 *
 * Every field is read defensively: a refund document with missing/blank
 * strings must never throw, and an UNKNOWN (quarantined) row is reachable only
 * through the ALL tab — it is never counted as pending.
 */
export function filterRefunds(
  refunds: readonly RefundDetails[],
  filters: { activeTab: RefundTab; searchQuery: string },
): RefundDetails[] {
  const query = filters.searchQuery.toLowerCase();
  return refunds.filter((r) => {
    if (filters.activeTab !== "ALL" && r.status !== filters.activeTab) return false;

    if (query) {
      return (
        (r.id || "").toLowerCase().includes(query) ||
        (r.paymentId || "").toLowerCase().includes(query) ||
        (r.orderId || "").toLowerCase().includes(query) ||
        (r.customerName || "").toLowerCase().includes(query) ||
        (r.reason || "").toLowerCase().includes(query)
      );
    }

    return true;
  });
}

/** Counter-UPI returns have no gateway to release money through. */
export const COUNTER_UPI_MANUAL_INSTRUCTION =
  "Return the UPI at the counter, then mark this review complete. No Razorpay payout is available for this order.";

const COUNTER_UPI_MARKER = /counter[\s_-]*upi|upi[\s_-]*counter/i;

function hasCounterUpiMarker(refund: RefundDetails): boolean {
  return [
    refund.channel,
    refund.settlementMethod,
    refund.source,
    refund.reason,
    refund.detail,
    refund.gatewayStatus,
  ].some((value) => typeof value === "string" && COUNTER_UPI_MARKER.test(value));
}

/**
 * A till return is still open when the server says money remains outstanding:
 * either a PENDING counter-UPI review, or a COMPLETED row carrying a partial
 * `counterReturn` (`fullyReturned === false`). The server stores the row
 * COMPLETED after every segment, so a partial return must not hide the form
 * for the remainder. UNKNOWN stays quarantined; a fully returned row is closed.
 */
export function isOpenCounterReturn(refund: RefundDetails): boolean {
  const counterReturn = refund.counterReturn;
  if (counterReturn?.fullyReturned === false) {
    if (refund.status === "PENDING") return true;
    if (refund.status === "COMPLETED") return counterReturn.outstandingPaise > 0;
    return false;
  }
  if (counterReturn?.fullyReturned === true) return false;
  // Channel is authoritative: a till-UPI return has no gateway even when a
  // malformed document carries a stray payment id. Only an explicit PENDING
  // review gets a disposition control; UNKNOWN stays in the quarantine state.
  return refund.status === "PENDING" && hasCounterUpiMarker(refund);
}

/**
 * Presentation-only classification. A refund with no gateway id can never be
 * released; when its own record names the counter-UPI channel we show the
 * manual till-return instruction instead of a gateway payout control.
 */
export function isManualCounterUpiRefund(refund: RefundDetails): boolean {
  // A fully returned PENDING row stays manual (never a gateway release);
  // a COMPLETED row is manual only while its counter return is partial.
  return (
    isOpenCounterReturn(refund) ||
    (refund.status === "PENDING" && hasCounterUpiMarker(refund))
  );
}

/** Format paise for a rupees amount input (e.g. 35000 -> "350.00"). */
export function paiseToRupeesInputValue(paise: number | null | undefined): string {
  return paise == null || !Number.isFinite(paise) ? "" : (paise / 100).toFixed(2);
}

/**
 * Convert a rupees input value to integer paise exactly once, without float
 * drift: "500" -> 50000, "500.5" -> 50050. Returns null for anything that is
 * not a positive amount with at most two decimal places.
 */
export function rupeesInputToPaise(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [rupeesPart, paisePart = ""] = trimmed.split(".");
  const paise = Number(rupeesPart) * 100 + Number(paisePart.padEnd(2, "0"));
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}

export interface RefundRowActions {
  /** Quarantined: raw status was missing/unrecognized, so no money action exists. */
  isQuarantined: boolean;
  /** Inactive review: machine-owned review closed as withdrawn, no money action exists. */
  isWithdrawn: boolean;
  /** Manual till return: no gateway id, so no gateway release control is offered. */
  isManualCounterUpi: boolean;
  /** Till return still open (PENDING, or COMPLETED with a partial return). */
  isOpenCounterReturn: boolean;
  manualInstruction?: string;
  canApprove: boolean;
  canReject: boolean;
  canRetry: boolean;
  /** Present whenever the release/retry control must render disabled. */
  releaseDisabledReason?: string;
  releaseDisabledLabel?: string;
}

/**
 * Single source of truth for the money controls on one refund row.
 *
 * PENDING exposes Approve/Reject; FAILED exposes Retry. Both release paths are
 * gated by the SAME readiness assessment, so a FAILED row missing a gateway ID
 * or amount renders disabled with the actionable reason instead of an enabled
 * button. UNKNOWN rows — and any other status — expose no money action at all.
 */
export function getRefundRowActions(refund: RefundDetails): RefundRowActions {
  const readiness = checkRefundReleaseReadiness(refund);
  const isPending = refund.status === "PENDING";
  const isFailed = refund.status === "FAILED";
  const isQuarantined = refund.status === "UNKNOWN";
  const isWithdrawn = refund.status === "WITHDRAWN";
  const isManualCounterUpi = isManualCounterUpiRefund(refund);
  const openCounterReturn = isOpenCounterReturn(refund);

  const disabledLabel = !refund.paymentId ? "No Gateway ID" : "Amount Unspecified";

  return {
    isQuarantined,
    isWithdrawn,
    isManualCounterUpi,
    isOpenCounterReturn: openCounterReturn,
    manualInstruction: isManualCounterUpi ? COUNTER_UPI_MANUAL_INSTRUCTION : undefined,
    // Hard suppression: even if a malformed row passes readiness, a
    // counter-UPI return must never reach the gateway release path.
    canApprove: isPending && readiness.canRelease && !isManualCounterUpi,
    canReject: isPending,
    canRetry: isFailed && readiness.canRelease && !isManualCounterUpi,
    releaseDisabledReason: readiness.canRelease ? undefined : readiness.disabledReason,
    // Only meaningful while a release/retry control is rendered at all.
    releaseDisabledLabel: (isPending || isFailed) && !readiness.canRelease ? disabledLabel : undefined,
  };
}

/** Rows whose status was unreadable, listed for the quarantine summary. */
export function countQuarantinedRefunds(refunds: readonly RefundDetails[]): number {
  return refunds.filter((r) => r.status === "UNKNOWN").length;
}

/** Rows whose review was closed as withdrawn. */
export function countWithdrawnRefunds(refunds: readonly RefundDetails[]): number {
  return refunds.filter((r) => r.status === "WITHDRAWN").length;
}

/**
 * Bounded explanations for WITHDRAWN status reasons.
 *
 * Safe-contract rules:
 * - Accurately describes the known reason without claiming the bank/gateway completed a refund.
 * - Unknown or missing reason falls back to a neutral generic explanation.
 * - Freeform HTML is strictly prevented (returns plain text only).
 */
export function getWithdrawReasonExplanation(
  reason: RefundWithdrawReason | string | null | undefined,
  supersededBy?: string | null,
): string {
  switch (reason) {
    case "fully_refunded":
      return "Order balance was already fully refunded in prior processing; this automated review was closed without initiating another refund.";
    case "superseded_by_decision":
      return supersededBy
        ? `This review was superseded by an operator decision on request ${supersededBy}.`
        : "This review was superseded by an existing operator decision for this order.";
    case "superseded_by_existing_request":
      return supersededBy
        ? `This review was superseded by an active refund request (${supersededBy}).`
        : "This review was superseded by an existing active refund request for this order.";
    case "refund_history_ambiguous":
      return "Refund history for this order contains multiple or conflicting records; automated review was closed for manual audit.";
    default:
      return "This review has been withdrawn and is inactive; no further payout action is available.";
  }
}

export interface RefundMetrics {
  totalCount: number;
  totalVolume: number;
  pendingCount: number;
  pendingVolume: number;
  completedCount: number;
  completedVolume: number;
  failedCount: number;
  failedVolume: number;
  rejectedCount: number;
  rejectedVolume: number;
  withdrawnCount: number;
  unknownCount: number;
}

/**
 * Aggregate metrics over a refund list.
 *
 * Money-safety contract:
 * - Excludes BOTH UNKNOWN (quarantined) and WITHDRAWN (inactive review) amounts from
 *   Total, Pending, and Completed volume calculations.
 * - Preserves coverage and audit count: totalCount includes every row.
 */
export function calculateRefundMetrics(refunds: readonly RefundDetails[]): RefundMetrics {
  const totalCount = refunds.length;

  // Exclude BOTH UNKNOWN and WITHDRAWN amounts from money calculations
  const countableMoneyRows = refunds.filter(
    (r) => r.status !== "UNKNOWN" && r.status !== "WITHDRAWN",
  );
  const totalVolume =
    countableMoneyRows.reduce((sum, r) => sum + (r.amountPaise ?? 0), 0) / 100;

  const pendingList = refunds.filter((r) => r.status === "PENDING");
  const pendingCount = pendingList.length;
  const pendingVolume =
    pendingList.reduce((sum, r) => sum + (r.amountPaise ?? 0), 0) / 100;

  const completedList = refunds.filter((r) => r.status === "COMPLETED");
  const completedCount = completedList.length;
  const completedVolume =
    completedList.reduce((sum, r) => sum + (r.amountPaise ?? 0), 0) / 100;

  const failedList = refunds.filter((r) => r.status === "FAILED");
  const failedCount = failedList.length;
  const failedVolume =
    failedList.reduce((sum, r) => sum + (r.amountPaise ?? 0), 0) / 100;

  const rejectedList = refunds.filter((r) => r.status === "REJECTED");
  const rejectedCount = rejectedList.length;
  const rejectedVolume =
    rejectedList.reduce((sum, r) => sum + (r.amountPaise ?? 0), 0) / 100;

  const withdrawnCount = countWithdrawnRefunds(refunds);
  const unknownCount = countQuarantinedRefunds(refunds);

  return {
    totalCount,
    totalVolume,
    pendingCount,
    pendingVolume,
    completedCount,
    completedVolume,
    failedCount,
    failedVolume,
    rejectedCount,
    rejectedVolume,
    withdrawnCount,
    unknownCount,
  };
}
