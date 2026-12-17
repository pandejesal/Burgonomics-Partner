import { db } from "@/core/config/firebase";
import {
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
} from "firebase/firestore";
import { useAuthStore } from "@/stores/authStore";
import { chunkOrderBranchIds } from "@/utils/branchScope";
import { subscribeOrderReadScope } from "@/utils/liveRegistryScope";
import type { OrderReadScope } from "@/utils/branchScope";
import { TransactionDetails, RefundDetails, DiscrepancyDetails } from "../pages/paymentsData";
import { normalizeDisplayTime, safeNormalizeRefundDoc } from "./adminRefundContract";

const TRANSACTION_STATUSES = [
  "CAPTURED",
  "AUTHORIZED",
  "PENDING",
  "FAILED",
  "CANCELLED",
  "REFUNDED",
  "PARTIALLY_REFUNDED",
  "CHARGEBACK",
  "DISPUTED",
  "EXPIRED",
] as const satisfies readonly TransactionDetails["status"][];

const REFUND_STATUSES = ["PENDING", "COMPLETED", "FAILED", "UNKNOWN"] as const satisfies readonly TransactionDetails["refunds"][number]["status"][];

export type AggregateRefundStatus = (typeof REFUND_STATUSES)[number];

const REFUND_SETTLED_WORDS = new Set([
  "completed",
  "complete",
  "processed",
  "settled",
  "success",
  "succeeded",
  "refunded",
  "fully_refunded",
  "partially_refunded",
  "partial_refund",
]);

const REFUND_PENDING_WORDS = new Set([
  "pending",
  "pending_approval",
  "refund_pending",
  "refunding",
  "in_flight",
  "processing",
  "queued",
]);

const REFUND_FAILED_WORDS = new Set(["failed", "failure", "refund_failed", "rejected"]);

/**
 * W6-R3-F3: the discrepancy listener reads a bounded page, so its consumer
 * needs to know when that page was full. Without this, a 100-row cap was
 * rendered as the exact total.
 */
export const DISCREPANCY_SOURCE = "payment_discrepancies" as const;
export const DISCREPANCY_PAGE_LIMIT = 100;

export interface DiscrepancyPageCoverage {
  source: typeof DISCREPANCY_SOURCE;
  limit: number;
  /** True when the snapshot held the full page limit — older rows may exist. */
  capped: boolean;
}

/**
 * Classifies one raw refund-status word. Money-safety: an unrecognized word is
 * UNKNOWN, never promoted to settled or pending.
 */
export function normalizeRefundEntryStatus(value: unknown): AggregateRefundStatus {
  const word = asPaymentText(value).trim().toLowerCase();
  if (REFUND_SETTLED_WORDS.has(word)) return "COMPLETED";
  if (REFUND_PENDING_WORDS.has(word)) return "PENDING";
  if (REFUND_FAILED_WORDS.has(word)) return "FAILED";
  return "UNKNOWN";
}

/**
 * Derives the settlement status of the aggregate (order-stamped) refund from
 * every status word the writers stamp on the order: `refundStatus` (top-level
 * and nested `payment.*`), refund-request/gateway status fields, and the
 * obligation status. `refunded`/`partially_refunded` are written by the
 * server only for a gateway-processed refund, so they are settled words;
 * `refund_pending`/`pending`/`IN_FLIGHT` mean the gateway accepted (or a
 * request awaits) a refund whose money has NOT returned yet — and those
 * writers also reserve `refundedTotalPaise`, so the amount alone must never
 * be read as settled. Unsettled markers outrank settled ones: a row still
 * carrying a pending/failed marker is never reported as money returned.
 * Exception: `rejected` in these candidates is the human-decided
 * `refundObligation` status (a person refused that obligation), not a
 * gateway failure — once a settled word proves money returned and no
 * genuine failed/pending marker stands, it is ignored rather than
 * outranking the settled refund.
 */
export function deriveAggregateRefundStatus(
  candidates: readonly unknown[],
  hasPendingGatewayMarker = false,
): AggregateRefundStatus {
  // Deterministic precedence over ALL markers, independent of candidate
  // order (callers supply fields in different orders): a failed marker is a
  // terminal gateway outcome, so FAILED outranks PENDING, and both outrank
  // settled words. Previously the first unsettled word encountered won, so
  // the same order could read PENDING from one caller and FAILED from
  // another. Settled money is still never reported while any unsettled
  // marker exists.
  //
  // `rejected` is tracked separately from a genuine gateway failure: it is
  // the human-decided `refundObligation` status. Once a settled word (with
  // its order-stamped refunded total) proves the money returned, a rejected
  // obligation for some other/refused refund attempt must not outrank that
  // settlement — otherwise returned money rendered FAILED and settled
  // outflow was understated. Genuine failed/pending markers still outrank.
  let settled = false;
  let pending = false;
  let failed = false;
  let rejected = false;
  for (const candidate of candidates) {
    const word = asPaymentText(candidate).trim().toLowerCase();
    if (word === "rejected") rejected = true;
    else if (REFUND_FAILED_WORDS.has(word)) failed = true;
    else if (REFUND_PENDING_WORDS.has(word)) pending = true;
    else if (REFUND_SETTLED_WORDS.has(word)) settled = true;
  }
  if (settled && !failed && !pending && !hasPendingGatewayMarker) return "COMPLETED";
  if (failed || rejected) return "FAILED";
  if (pending || hasPendingGatewayMarker) return "PENDING";
  return "UNKNOWN";
}

function asPaymentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return "";
}

function firstPaymentText(...values: unknown[]): string {
  for (const value of values) {
    const text = asPaymentText(value).trim();
    if (text) return text;
  }
  return "";
}

function asPaymentRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function normalizePaymentAmountPaise(value: unknown): number | null {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return Math.round(numeric);
}

function normalizePaymentStatus(value: unknown): TransactionDetails["status"] | null {
  if (typeof value !== "string") return null;
  const status = value.trim().toUpperCase();
  return (TRANSACTION_STATUSES as readonly string[]).includes(status)
    ? (status as TransactionDetails["status"])
    : null;
}

function normalizeVerificationStatus(value: unknown): TransactionDetails["verificationStatus"] {
  const status = asPaymentText(value).trim().toUpperCase();
  if (status === "VERIFIED" || status === "FAILED") return status;
  return "UNVERIFIED";
}

function normalizePaymentRefunds(value: unknown): TransactionDetails["refunds"] {
  if (!Array.isArray(value)) return [];
  const rows: TransactionDetails["refunds"] = [];
  for (const entry of value) {
    const refund = asPaymentRecord(entry);
    const amountPaise = normalizePaymentAmountPaise(refund.amountPaise);
    if (!amountPaise) continue;
    // Keep the entry even when its status word is unrecognized (UNKNOWN):
    // dropping it would silently erase a refund amount from every total.
    const status = normalizeRefundEntryStatus(
      refund.status ?? refund.gatewayStatus ?? refund.refundStatus,
    );
    rows.push({
      id: firstPaymentText(refund.id),
      amountPaise,
      reason: firstPaymentText(refund.reason),
      status,
      createdAt: normalizeDisplayTime(refund.createdAt),
    });
  }
  return rows;
}

/** Sum a `refundLedger` map (refundId -> paise) written onto the order. */
function refundLedgerPaise(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  let sum = 0;
  for (const entry of Object.values(value as Record<string, unknown>)) {
    const paise = normalizePaymentAmountPaise(entry);
    if (paise) sum += paise;
  }
  return sum > 0 ? sum : null;
}

function rupeesAmountToPaise(value: unknown): number | null {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return normalizePaymentAmountPaise(Math.round(numeric * 100));
}

/**
 * Authoritative refunded total (paise) recorded on an ORDER, or null when the
 * order carries no usable total. Orders stamp `refundedTotalPaise` (cumulative,
 * the server's refund accounting) and may also carry a `refundLedger` map or a
 * legacy rupee `refundAmount`; take the max candidate (the scalar can lag a
 * webhook-updated ledger, and summing max-candidates would double-count).
 * A full-refund status (`refunded`) with no usable total still proves the whole
 * capture went back, so the captured amount is the total. A partial status with
 * no total proves nothing about the amount: null (unknown), never 0.
 */
function deriveRefundedPaise(input: {
  refundStatus: string;
  refundedTotalPaise: unknown;
  refundAmount: unknown;
  refundLedger: unknown;
  capturedPaise: number;
}): number | null {
  const candidates = [
    normalizePaymentAmountPaise(input.refundedTotalPaise),
    refundLedgerPaise(input.refundLedger),
    rupeesAmountToPaise(input.refundAmount),
  ].filter((value): value is number => value !== null);
  const total = candidates.length > 0 ? Math.max(...candidates) : null;
  if (
    input.refundStatus === "refunded" &&
    input.capturedPaise > 0
  ) {
    return Math.max(total ?? 0, input.capturedPaise);
  }
  return total;
}

/**
 * One aggregate refund entry carrying the order-stamped cumulative total.
 * Its status is the derived settlement status (COMPLETED/PENDING/FAILED/
 * UNKNOWN) — never assumed COMPLETED from the amount alone, because the
 * writers reserve `refundedTotalPaise` for a gateway-pending refund too.
 */
function aggregateOrderRefund(
  amountPaise: number,
  refundId: string,
  createdAtRaw: unknown,
  status: AggregateRefundStatus = "UNKNOWN",
): TransactionDetails["refunds"] {
  return [
    {
      id: refundId || "",
      amountPaise,
      reason:
        status === "COMPLETED"
          ? "Refund total recorded on order"
          : `Refund total recorded on order — ${status.toLowerCase()} at gateway`,
      status,
      createdAt: normalizeDisplayTime(createdAtRaw),
    },
  ];
}

function normalizeStringRecord(value: unknown): Record<string, string> {
  const source = asPaymentRecord(value);
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(source)) {
    const text = asPaymentText(entry);
    if (text) record[key] = text;
  }
  return record;
}

/**
 * Normalizes one raw `payments` snapshot document.
 *
 * The live ledger previously cast `docSnap.data()` straight to
 * TransactionDetails, so a missing amount/status/customer/store/timestamp
 * reached `.split()`, `.replace()`, and `.reduce()` during render and took
 * down the whole admin route. Amount and status are essential money facts: a
 * row without either is dropped instead of being rendered as ₹0.00 or a
 * fabricated status. Non-essential identity fields get explicit Unknown
 * labels. Throwing documents are isolated to one row.
 */
export function normalizeTransactionSnapshotDoc(docSnap: {
  id: string;
  data: () => unknown;
}): TransactionDetails | null {
  try {
    const raw = asPaymentRecord(docSnap.data());
    const amountPaise = normalizePaymentAmountPaise(raw.amountPaise ?? raw.amount_paise);
    const status = normalizePaymentStatus(raw.status);
    if (!amountPaise || !status) {
      // Only a short suffix stays diagnosable; the full doc id is a customer-
      // linked identifier, and raw money/status values add no drop signal.
      console.warn(
        `[adminPaymentsService] Dropped payment ...${docSnap.id.slice(-6)}: ` +
          `bad_amount=${!amountPaise} bad_status=${!status}`,
      );
      return null;
    }

    const customer = asPaymentRecord(raw.customer);
    const store = asPaymentRecord(raw.store);
    const id = firstPaymentText(docSnap.id, raw.id);

    // Explicit refund entries win; otherwise carry the order/payment-stamped
    // refund total (or a full-refund status) as one aggregate entry so the
    // Refunds Outflow card is not structurally ₹0 on rows with `refunds: []`.
    let refunds = normalizePaymentRefunds(raw.refunds);
    if (refunds.length === 0) {
      const derivedPaise = deriveRefundedPaise({
        refundStatus: firstPaymentText(raw.refundStatus).toLowerCase(),
        refundedTotalPaise: raw.refundedTotalPaise,
        refundAmount: raw.refundAmount,
        refundLedger: raw.refundLedger,
        capturedPaise: amountPaise,
      });
      const refundStatusText = firstPaymentText(raw.refundStatus).toLowerCase();
      const aggregateStatus = deriveAggregateRefundStatus(
        [
          status,
          raw.refundStatus,
          raw.refundRequestStatus,
          raw.gatewayRefundStatus,
          raw.refundGatewayStatus,
          raw.gatewayStatus,
          asPaymentRecord(raw.refundObligation).status,
          asPaymentRecord(raw.metadata).refundStatus,
        ],
        Boolean(firstPaymentText(raw.refundPendingGatewayId)),
      );
      const fullyRefunded =
        aggregateStatus === "COMPLETED" &&
        (status === "REFUNDED" || refundStatusText === "refunded");
      if (derivedPaise || fullyRefunded) {
        refunds = aggregateOrderRefund(
          derivedPaise ?? amountPaise,
          firstPaymentText(raw.refundId) || `order_refund_${id || docSnap.id}`,
          undefined,
          aggregateStatus,
        );
      }
    }

    return {
      id: id || "payment_unknown",
      orderId: firstPaymentText(raw.orderId, raw.order_id, raw.orderNumber) || "Unknown order",
      amountPaise,
      currency: firstPaymentText(raw.currency) || "INR",
      gateway: firstPaymentText(raw.gateway, raw.gatewayName, raw.provider) || "Unknown gateway",
      gatewayPaymentId: firstPaymentText(
        raw.gatewayPaymentId,
        raw.razorpayPaymentId,
        raw.paymentId,
      ),
      status,
      verificationStatus: normalizeVerificationStatus(raw.verificationStatus),
      createdAt: normalizeDisplayTime(raw.createdAt ?? raw.created_at ?? raw.timestamp),
      capturedAt: raw.capturedAt == null ? null : normalizeDisplayTime(raw.capturedAt),
      customer: {
        name:
          firstPaymentText(customer.name, raw.customerName) || "Unknown customer",
        email: firstPaymentText(customer.email, raw.customerEmail),
        phone: firstPaymentText(customer.phone, raw.customerPhone),
      },
      store: {
        id: firstPaymentText(store.id, raw.storeId, raw.branchId, raw.outletId),
        name:
          firstPaymentText(store.name, raw.storeName, raw.branchName, raw.outletName) ||
          "Unknown store",
      },
      timeline: [],
      metadata: normalizeStringRecord(raw.metadata),
      signature: firstPaymentText(raw.signature),
      webhookEvents: [],
      refunds,
      auditLogs: [],
    };
  } catch (err) {
    console.error(`[adminPaymentsService] Undisposable payment document ${docSnap.id}:`, err);
    return null;
  }
}

/**
 * How the ledger gets its rows, and what it cannot see.
 *
 * There is NO `payments` collection in production: the backend never writes one
 * (`functions/src` has zero `.collection("payments")` call sites). Captures live
 * on the ORDER document - as the canonical nested `payment` map and, for older
 * merge-set writes, as the dotted-literal `"payment.x"` keys. Reading `payments`
 * therefore produced a permanently empty ledger while real money was captured.
 *
 * So the ledger is DERIVED from `orders`, and it says so. `bounded` is true
 * because the read is a capped newest-first page: an empty result means "no
 * captured payment in the loaded page", never "no money ever moved".
 */
export const PAYMENT_LEDGER_SOURCE = "orders" as const;
export const PAYMENT_LEDGER_READ_LIMIT = 200;

export interface PaymentLedgerCoverage {
  source: typeof PAYMENT_LEDGER_SOURCE;
  /** True: this is a capped page, not an exhaustive scan. */
  bounded: boolean;
  limit: number;
  /** True when any read (global or branch chunk) returned the cap, or the
   *  merged scoped page was trimmed to the cap, so older orders were not
   *  loaded or not shown and may be missing. */
  capped: boolean;
  /** Operator-facing sentence; never overclaims completeness. */
  statement: string;
}

export function describePaymentLedgerCoverage(
  limit: number = PAYMENT_LEDGER_READ_LIMIT,
  capped: boolean = false,
): PaymentLedgerCoverage {
  const base =
    "Captured payments are read from each order's own payment record, which " +
    "is the server's capture source of truth. This is a bounded page, not a " +
    "full historical ledger: an empty list means no captured payment appears " +
    "in this window.";
  return {
    source: PAYMENT_LEDGER_SOURCE,
    bounded: true,
    limit,
    capped,
    statement: capped
      ? "Read cap reached: a read chunk returned the " + limit +
        "-order cap, so older orders in that chunk were not loaded and " +
        "may be missing here; a merged page trimmed to " + limit +
        " likewise omits older orders. Shown rows are the newest loaded " +
        "orders (merged newest-first), not a complete history. " + base
      : "Derived from up to the " + limit + " most recent orders loaded. " + base,
  };
}

/**
 * Merges per-chunk ledger pages newest-first and trims to `limitCount`.
 *
 * Ordering is by PARSED timestamp, never by raw display string: normalized
 * `createdAt` is ISO for usable timestamps but the literal
 * "Unknown (unparsed timestamp…)" otherwise, and lexicographic descending
 * sort pinned those undated rows FIRST (U > "2"), letting them displace the
 * newest dated captures in the trimmed page. Undated rows sort last;
 * equal/absent timestamps tie-break on id so the merge is deterministic.
 * `truncated` is true when the merged page exceeded the cap even though no
 * single chunk hit it (several scoped chunks each under the cap can still
 * sum past it) — the caller folds it into coverage `capped` so trimmed
 * older rows are never presented as a complete page.
 */
export function mergePaymentLedgerPages(
  pages: Iterable<readonly TransactionDetails[]>,
  limitCount: number,
): { rows: TransactionDetails[]; truncated: boolean } {
  const merged: TransactionDetails[] = [];
  for (const page of pages) merged.push(...page);
  const parsedTime = (row: TransactionDetails): number | null => {
    const ms = Date.parse(row.createdAt ?? "");
    return Number.isFinite(ms) ? ms : null;
  };
  merged.sort((a, b) => {
    const timeA = parsedTime(a);
    const timeB = parsedTime(b);
    if (timeA !== null && timeB !== null && timeA !== timeB) return timeB - timeA;
    if (timeA !== null && timeB === null) return -1;
    if (timeA === null && timeB !== null) return 1;
    return (b.id ?? "").localeCompare(a.id ?? "");
  });
  const effectiveLimit =
    Number.isFinite(limitCount) && limitCount > 0 ? Math.floor(limitCount) : merged.length;
  return {
    rows: merged.slice(0, effectiveLimit),
    truncated: merged.length > effectiveLimit,
  };
}

/** Raw doc count of a snapshot, falling back to the iterated count for fakes. */
function snapshotDocCount(snapshot: unknown, iterated: number): number {
  const size = (snapshot as { size?: unknown } | null)?.size;
  return typeof size === "number" && Number.isFinite(size) ? size : iterated;
}

/** Reads a field from either storage shape an order doc legitimately carries. */
function paymentField(order: Record<string, any>, field: string): unknown {
  const nested =
    order.payment && typeof order.payment === "object" && !Array.isArray(order.payment)
      ? (order.payment as Record<string, unknown>)[field]
      : undefined;
  if (nested !== undefined && nested !== null && nested !== "") return nested;
  const dotted = order["payment." + field];
  return dotted === undefined ? undefined : dotted;
}

/**
 * Captured amount in PAISE.
 *
 * `payment.capturedAmountPaise` is already paise (what the confirm transaction
 * stamps). The priced totals are RUPEES, so they must be converted - passing a
 * rupee figure to a paise validator under-reported a 260 rupee capture as 260
 * paise. A priced total is only a fallback for docs written before the capture
 * stamp existed.
 */
function paidAmountPaise(order: Record<string, any>): number | null {
  const captured = normalizePaymentAmountPaise(paymentField(order, "capturedAmountPaise"));
  if (captured) return captured;

  const rupeesToPaise = (value: unknown): number | null => {
    const numeric = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    return normalizePaymentAmountPaise(Math.round(numeric * 100));
  };

  const priced = rupeesToPaise(order.pricing?.grandTotal);
  if (priced) return priced;
  return rupeesToPaise(order.totals?.grandTotal);
}

/**
 * Derives ONE ledger row from a real `orders` document, or null when the order
 * is not a captured payment.
 *
 * Fail-closed on the money facts: no capture evidence means no row (an unpaid
 * online order is not a payment), and a doc with capture evidence but no usable
 * amount is dropped rather than rendered as zero.
 */
export function normalizeOrderPaymentDoc(docSnap: {
  id: string;
  data: () => unknown;
}): TransactionDetails | null {
  try {
    const order = asPaymentRecord(docSnap.data());
    const paymentStatus = firstPaymentText(
      paymentField(order, "status"),
      order.paymentStatus,
    ).toLowerCase();
    const captured =
      paymentStatus === "completed" || paymentStatus === "captured" || paymentStatus === "paid";
    if (!captured) return null;

    const amountPaise = paidAmountPaise(order);
    if (!amountPaise) {
      console.warn(
        "[adminPaymentsService] Dropped captured order " + docSnap.id + ": no usable amount",
      );
      return null;
    }

    const gatewayPaymentId = firstPaymentText(
      paymentField(order, "razorpayPaymentId"),
      paymentField(order, "transactionId"),
      order.razorpayPaymentId,
    );

    // Refund state is written by the payments backend onto the order itself:
    // `refundStatus` plus the cumulative `refundedTotalPaise` (with legacy
    // `refundAmount`/`refundLedger` fallbacks). Carry that total onto the row
    // as an aggregate refund entry — `refunds: []` here made the page's
    // Refunds Outflow structurally ₹0 for every real order. A partial status
    // with no usable total yields no entry: the page labels it Unknown.
    const refundStatus = firstPaymentText(
      order.refundStatus,
      paymentField(order, "refundStatus"),
    ).toLowerCase();
    const refundedPaise = deriveRefundedPaise({
      refundStatus,
      refundedTotalPaise:
        order.refundedTotalPaise ?? paymentField(order, "refundedTotalPaise"),
      refundAmount: order.refundAmount,
      refundLedger: order.refundLedger,
      capturedPaise: amountPaise,
    });
    // Settlement status of the aggregate refund, from every status word the
    // writers stamp on the order. A gateway-pending refund reserves
    // `refundedTotalPaise` too, so the amount alone proves nothing: only a
    // settled (COMPLETED) aggregate may move the row to REFUNDED /
    // PARTIALLY_REFUNDED or enter Refunds Outflow as money returned.
    const aggregateRefundStatus = deriveAggregateRefundStatus(
      [
        refundStatus,
        paymentField(order, "refundStatus"),
        order.refundRequestStatus,
        paymentField(order, "refundRequestStatus"),
        order.gatewayRefundStatus,
        paymentField(order, "gatewayRefundStatus"),
        order.refundGatewayStatus,
        paymentField(order, "refundGatewayStatus"),
        asPaymentRecord(order.refundObligation).status,
      ],
      Boolean(
        firstPaymentText(
          order.refundPendingGatewayId,
          paymentField(order, "refundPendingGatewayId"),
        ),
      ),
    );
    let status: TransactionDetails["status"] = "CAPTURED";
    if (
      aggregateRefundStatus === "COMPLETED" &&
      (refundStatus === "refunded" ||
        refundStatus === "fully_refunded" ||
        (refundedPaise !== null && refundedPaise >= amountPaise))
    ) {
      status = "REFUNDED";
    } else if (
      aggregateRefundStatus === "COMPLETED" &&
      (refundStatus === "partially_refunded" ||
        refundStatus === "partial_refund" ||
        refundedPaise !== null)
    ) {
      status = "PARTIALLY_REFUNDED";
    }

    let refunds = normalizePaymentRefunds(
      order.refunds ?? paymentField(order, "refunds"),
    );
    if (refunds.length === 0 && refundedPaise) {
      refunds = aggregateOrderRefund(
        refundedPaise,
        firstPaymentText(
          order.refundId,
          paymentField(order, "refundId"),
        ) || `order_refund_${docSnap.id}`,
        order.refundedAt ?? paymentField(order, "refundedAt"),
        aggregateRefundStatus,
      );
    }

    const store = asPaymentRecord(order.store);
    const customer = asPaymentRecord(order.customer);
    const verifiedAtRaw = paymentField(order, "verifiedAt");

    return {
      id: "pay_ord_" + docSnap.id,
      orderId: docSnap.id,
      amountPaise,
      currency: "INR",
      gateway: firstPaymentText(order.paymentChannel, order.paymentMethod) || "razorpay",
      gatewayPaymentId,
      status,
      verificationStatus: verifiedAtRaw || gatewayPaymentId ? "VERIFIED" : "UNVERIFIED",
      createdAt: normalizeDisplayTime(order.createdAt ?? order.placedAt),
      capturedAt: verifiedAtRaw == null ? null : normalizeDisplayTime(verifiedAtRaw),
      customer: {
        name: firstPaymentText(order.customerName, customer.name) || "Unknown customer",
        email: firstPaymentText(order.customerEmail, customer.email),
        phone: firstPaymentText(order.customerPhone, customer.phone),
      },
      store: {
        id: firstPaymentText(store.id, order.branchId),
        name: firstPaymentText(store.name, order.branchName) || "Unknown store",
      },
      timeline: [],
      metadata: {},
      signature: "",
      webhookEvents: [],
      refunds,
      auditLogs: [],
    };
  } catch (err) {
    // One malformed order must never blank the whole ledger.
    console.error("[adminPaymentsService] Undisposable order " + docSnap.id + ":", err);
    return null;
  }
}

/**
 * Presentation-only channel marker carried alongside the normalized row.
 * This does NOT alter status, amount, id, or release readiness — those stay in
 * the safety contract. It only lets the console name a manual counter return.
 */
export function readRefundChannelMarker(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as { channel?: unknown; payment?: { channel?: unknown } | null };
  const candidates = [source.channel, source.payment?.channel];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Normalizes one refund snapshot document without letting a single corrupt
 * record abort the batch. Returns `null` when the document itself cannot be
 * read/normalized; the caller keeps every other refund.
 */
export function normalizeRefundSnapshotDoc(docSnap: {
  id: string;
  data: () => unknown;
}): RefundDetails | null {
  try {
    const raw = (docSnap.data() ?? {}) as any;
    const normalized = safeNormalizeRefundDoc(docSnap.id, raw);
    if (!normalized) return null;
    const channel = readRefundChannelMarker(raw);
    return channel ? { ...normalized, channel } : normalized;
  } catch (err) {
    console.error(`[adminPaymentsService] Undisposable refund document ${docSnap.id}:`, err);
    return null;
  }
}

export const adminPaymentsService = {
  /**
   * Listen for live incoming payment transactions.
   *
   * Scoped readers (regional_manager, branch_owner, branch_staff, unknown
   * roles, signed-out sessions) satisfy the `orders` rules ONLY through a
   * `branchId` predicate (`regionalOrderRead` / `ownsBranch`): the old
   * unfiltered subscription was denied outright for them, rules are not
   * filters. They subscribe once per branch chunk with
   * `orderBy("createdAt", "desc")` BEFORE `limit()` (served by the existing
   * (branchId ASC, createdAt DESC) composite index), merged client-side and
   * still bounded at `limitCount` — so each chunk returns its NEWEST orders
   * and the merged slice is the scope's newest. A scoped session with no
   * branches gets an empty ledger and no listener at all (fail closed).
   *
   * Every `onUpdate` also carries the ledger coverage; `capped` is true when
   * any chunk (or the global read) returned `limitCount` raw orders, or the
   * merged scoped page was trimmed to `limitCount`, meaning older orders
   * were not loaded or not shown.
   */
  listenLiveTransactions(
    onUpdate: (transactions: TransactionDetails[], coverage: PaymentLedgerCoverage) => void,
    onError: (err: Error) => void,
    limitCount = PAYMENT_LEDGER_READ_LIMIT,
  ) {
    const user = useAuthStore.getState().user;
    let tornDown = false;
    let revision = 0;
    let orderUnsubscribers: Array<() => void> = [];
    let unsubscribeRegistry: () => void = () => {};

    // A registry callback from a session that has since changed is stale: it
    // must never open listeners for a branch scope the current user cannot
    // claim. The registry subscription itself is torn down with the caller.
    const isCurrentSession = () => {
      const current = useAuthStore.getState().user;
      return current?.id === user?.id && current?.role === user?.role;
    };

    const clearOrderListeners = () => {
      orderUnsubscribers.forEach((unsubscribe) => unsubscribe());
      orderUnsubscribers = [];
    };

    const startScope = (scope: OrderReadScope) => {
      if (tornDown || !isCurrentSession()) return;
      revision++;
      const currentRevision = revision;
      clearOrderListeners();

      if (!scope.global && scope.branchIds.length === 0) {
        // Cached/pending registry, demotion, or an empty assignment: no
        // `orders` listener, no forged rows.
        onUpdate([], describePaymentLedgerCoverage(limitCount, false));
        return;
      }

      if (scope.global) {
        // Reads the CAPTURE SOURCE OF TRUTH (`orders`), not the unwritten
        // `payments` collection. See describePaymentLedgerCoverage: bounded.
        const q = query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(limitCount));
        orderUnsubscribers.push(
          onSnapshot(
            q,
            (snapshot) => {
              if (tornDown || currentRevision !== revision) return;
              const liveTransactions: TransactionDetails[] = [];
              let rawCount = 0;
              snapshot.forEach((docSnap) => {
                rawCount += 1;
                // Per-document isolation: one malformed order (bad timestamp,
                // missing nested customer, unreadable payload) must not reject
                // the whole snapshot and blank the route.
                const normalized = normalizeOrderPaymentDoc(docSnap as any);
                if (normalized) liveTransactions.push(normalized);
              });
              onUpdate(
                liveTransactions,
                describePaymentLedgerCoverage(
                  limitCount,
                  snapshotDocCount(snapshot, rawCount) >= limitCount,
                ),
              );
            },
            (error) => {
              if (!tornDown && currentRevision === revision) onError(error);
            },
          ),
        );
        return;
      }

      const pages = new Map<string, TransactionDetails[]>();
      const chunkCapped = new Map<string, boolean>();
      const publish = () => {
        if (tornDown || currentRevision !== revision) return;
        // Parsed-time newest-first merge (undated rows last); `truncated`
        // covers the merged page exceeding the cap even when no single
        // chunk hit it, so trimmed older rows still flag coverage capped.
        const { rows, truncated } = mergePaymentLedgerPages(pages.values(), limitCount);
        onUpdate(
          rows,
          describePaymentLedgerCoverage(
            limitCount,
            truncated || [...chunkCapped.values()].some(Boolean),
          ),
        );
      };
      chunkOrderBranchIds(scope.branchIds).forEach((chunk, index) => {
        const key = `branch:${index}`;
        pages.set(key, []);
        chunkCapped.set(key, false);
        orderUnsubscribers.push(
          onSnapshot(
            // orderBy BEFORE limit: without it the cap can return arbitrary
            // older orders and silently drop the newest captured money.
            query(
              collection(db, "orders"),
              where("branchId", "in", chunk),
              orderBy("createdAt", "desc"),
              limit(limitCount),
            ),
            (snapshot) => {
              if (tornDown || currentRevision !== revision) return;
              const liveTransactions: TransactionDetails[] = [];
              let rawCount = 0;
              snapshot.forEach((docSnap) => {
                rawCount += 1;
                const normalized = normalizeOrderPaymentDoc(docSnap as any);
                if (normalized) liveTransactions.push(normalized);
              });
              pages.set(key, liveTransactions);
              chunkCapped.set(key, snapshotDocCount(snapshot, rawCount) >= limitCount);
              publish();
            },
            (error) => {
              if (!tornDown && currentRevision === revision) onError(error);
            },
          ),
        );
      });
      publish();
    };

    // A failed registry read is an honest empty ledger + error, never a
    // continuation of rows from a scope that can no longer be proven.
    const registryFailed = (error: Error) => {
      if (tornDown || !isCurrentSession()) return;
      revision++;
      clearOrderListeners();
      onUpdate([], describePaymentLedgerCoverage(limitCount, false));
      onError(error);
    };

    unsubscribeRegistry = subscribeOrderReadScope(
      user,
      null,
      startScope,
      registryFailed,
      isCurrentSession,
    );

    return () => {
      tornDown = true;
      revision++;
      unsubscribeRegistry();
      clearOrderListeners();
    };
  },

  /**
   * What this ledger can and cannot see. The page renders this instead of
   * implying a complete historical ledger.
   */
  ledgerCoverage(
    limitCount: number = PAYMENT_LEDGER_READ_LIMIT,
    capped: boolean = false,
  ): PaymentLedgerCoverage {
    return describePaymentLedgerCoverage(limitCount, capped);
  },

  // No refund listener here by design: `refunds` admits brand roles only in
  // Firestore rules, so the console reads POST /refunds/list instead. Keeping
  // a direct subscription would reintroduce the permission-denied path for
  // the branch staff who must close their own counter-UPI returns.

  /**
   * Listen for live discrepancies.
   *
   * W6-R3-F3: the query is a bounded page (`limit(limitCount)`), so a snapshot
   * holding exactly `limitCount` rows proves only that the page is full — older
   * unresolved rows may exist. `onCoverage` is an OPTIONAL fourth argument so
   * existing two/three-argument callers keep working; callers that render a
   * total should use it to say "N+ (capped page)" instead of N.
   */
  listenLiveDiscrepancies(
    onUpdate: (discrepancies: DiscrepancyDetails[]) => void,
    onError: (err: Error) => void,
    limitCount = DISCREPANCY_PAGE_LIMIT,
    onCoverage?: (coverage: DiscrepancyPageCoverage) => void,
  ) {
    const q = query(
      collection(db, "payment_discrepancies"),
      orderBy("createdAt", "desc"),
      limit(limitCount),
    );

    return onSnapshot(
      q,
      (snapshot) => {
        const liveDiscrepancies: DiscrepancyDetails[] = [];
        snapshot.forEach((docSnap) => {
          // Loop 25/120: stamp the doc id — resolvers need it for POST
          // /discrepancies/resolve, and server docs don't carry it inside.
          liveDiscrepancies.push({ id: docSnap.id, ...(docSnap.data() as any) } as DiscrepancyDetails);
        });
        onUpdate(liveDiscrepancies);
        onCoverage?.({
          source: DISCREPANCY_SOURCE,
          limit: limitCount,
          capped: snapshot.size >= limitCount,
        });
      },
      (error) => onError(error),
    );
  },

  // Loop 25/120: REMOVED resolveDiscrepancy direct client write — it could
  // never succeed (rules deny all client writes to payment_discrepancies)
  // and had zero callers. Resolution flows through POST
  // /discrepancies/resolve via partnerFunctionsApi.resolveDiscrepancy.
};
