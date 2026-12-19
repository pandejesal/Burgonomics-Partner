/**
 * Refund Request Identity & Validation (F10 Partner Caller Propagation)
 * Ensures durable, deterministic request keys across client calls and retries.
 */

import type { Order } from '@/types';
import { refundableBalance, type RefundableBalance } from '@/utils/refundValidation';

const REFUND_REQUEST_ID_REGEX = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Checks if a candidate refundRequestId conforms to the runtime safe contract:
 * - string of length 8 to 128 characters
 * - charset [A-Za-z0-9_-]
 * - no unpopulated undefined/null tokens (e.g. refundreq_undefined)
 */
export function isValidRefundRequestId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  if (!REFUND_REQUEST_ID_REGEX.test(id)) return false;
  if (
    id === 'refundreq_undefined' ||
    id === 'cancel_refund_undefined' ||
    id === 'ops_refund_undefined' ||
    id.endsWith('_undefined') ||
    id.endsWith('_null')
  ) {
    return false;
  }
  return true;
}

/**
 * Asserts that a refundRequestId is valid before network calls.
 * Throws locally with a clear diagnostic if invalid, missing, or overlong.
 */
export function validateRefundRequestId(id: unknown): string {
  if (!isValidRefundRequestId(id)) {
    const formatted =
      id === undefined
        ? 'undefined'
        : id === null
          ? 'null'
          : typeof id === 'string'
            ? `"${id}"`
            : typeof id;
    throw new Error(
      `Invalid refundRequestId ${formatted}: must be 8-128 characters matching [A-Za-z0-9_-] without unpopulated undefined/null tokens`,
    );
  }
  return id;
}

/**
 * Builds a deterministic refund request key from an actual durable Firestore refund doc id.
 * Format: refundreq_<id>
 * Fails locally if doc id is missing, invalid, or overlong without truncation collisions.
 */
export function buildAdminRefundKey(refundDocId: string): string {
  if (
    !refundDocId ||
    typeof refundDocId !== 'string' ||
    refundDocId.trim() === '' ||
    refundDocId === 'undefined' ||
    refundDocId === 'null'
  ) {
    throw new Error(
      `Invalid refund doc id "${refundDocId}": actual durable Firestore refund doc id is required to generate refund request key`,
    );
  }
  const key = `refundreq_${refundDocId}`;
  return validateRefundRequestId(key);
}

/**
 * Builds a deterministic cancel-and-refund request key for whole-order cancellation.
 * Format: cancel_refund_<orderId>
 * Stable across page reload for the same order.
 */
export function buildCancelRefundKey(orderId: string): string {
  if (
    !orderId ||
    typeof orderId !== 'string' ||
    orderId.trim() === '' ||
    orderId === 'undefined' ||
    orderId === 'null'
  ) {
    throw new Error(
      `Invalid order id "${orderId}": valid order id is required for cancel-and-refund request key`,
    );
  }
  const key = `cancel_refund_${orderId}`;
  return validateRefundRequestId(key);
}

/**
 * Builds a deterministic partner ops refund request key for a specific
 * requested amount.
 * Format: ops_refund_<orderId>_<amountPaise>
 *
 * The amount is part of the identity because the server keys a refund request
 * on order/payment/refundRequestId and REFUSES a completed request for a
 * different amount. A remainder refund after a partial refund therefore needs
 * its own key: the old order-only key made a ₹280 remainder retry collide with
 * the already-completed ₹200 request. Retrying the SAME amount reuses the SAME
 * key (idempotent), which is the point of a deterministic key.
 */
export function buildOpsRefundKey(orderId: string, amountPaise: number): string {
  if (
    !orderId ||
    typeof orderId !== 'string' ||
    orderId.trim() === '' ||
    orderId === 'undefined' ||
    orderId === 'null'
  ) {
    throw new Error(
      `Invalid order id "${orderId}": valid order id is required for ops refund request key`,
    );
  }
  if (typeof amountPaise !== 'number' || !Number.isFinite(amountPaise) || amountPaise <= 0) {
    throw new Error(
      `Invalid refund amount "${String(amountPaise)}": a positive paise amount is required for ops refund request key`,
    );
  }
  const roundedPaise = Math.round(amountPaise);
  if (roundedPaise <= 0) {
    throw new Error(
      `Invalid refund amount "${String(amountPaise)}": a positive paise amount is required for ops refund request key`,
    );
  }
  const key = `ops_refund_${orderId}_${roundedPaise}`;
  return validateRefundRequestId(key);
}

export interface CancelRefundRequest {
  refundRequestId: string;
  orderId: string;
  razorpayPaymentId: string;
  amountRupees?: number;
  reason: string;
}

/** Order fields the cancel-and-refund remainder can be derived from. */
export type CancelRefundOrderInput = Pick<Order, 'id' | 'total' | 'razorpayPaymentId'> &
  Partial<Pick<Order, 'refundStatus' | 'refundAmount' | 'refundedTotalPaise'>> & {
    refundId?: string;
    refundLedger?: Record<string, unknown>;
    payment?: { razorpayPaymentId?: string; capturedAmountPaise?: number; transactionId?: string };
    pricing?: { grandTotal?: number };
    totals?: { grandTotal?: number };
  };

/**
 * Explicit remaining balance accepted by the builders: a RefundableBalance
 * (or just its remainingPaise), a `{ balance }` wrapper, a
 * `{ remainingRefundableRupees }` wrapper, or a remaining-rupees number.
 */
export type RemainingRefundableBalanceInput =
  | Pick<RefundableBalance, 'remainingPaise'>
  | { balance?: Pick<RefundableBalance, 'remainingPaise'> | null }
  | { remainingRefundableRupees?: number }
  | number
  | null
  | undefined;

function explicitRemainingPaise(input: RemainingRefundableBalanceInput): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input * 100) : null;
  if (typeof input === 'object') {
    if ('remainingPaise' in input && typeof input.remainingPaise === 'number') {
      return Number.isFinite(input.remainingPaise) ? input.remainingPaise : null;
    }
    if ('remainingRefundableRupees' in input && typeof input.remainingRefundableRupees === 'number') {
      return Number.isFinite(input.remainingRefundableRupees)
        ? Math.round(input.remainingRefundableRupees * 100)
        : null;
    }
    if ('balance' in input) return explicitRemainingPaise(input.balance);
  }
  return null;
}

/**
 * Remaining refundable paise for an order: captured minus already refunded,
 * via the shared refundValidation helper (the same math the server uses).
 * The normalized Order drops the raw payment/pricing blocks, so the record
 * handed to the helper fills those from the normalized fields (gateway id,
 * grand total) while preserving any raw blocks the caller did pass. Returns
 * null when the capture cannot be determined — callers then fall back to the
 * order total and leave enforcement to the server.
 */
export function getRemainingRefundablePaise(
  order: CancelRefundOrderInput,
  balance?: RemainingRefundableBalanceInput,
): number | null {
  const explicit = explicitRemainingPaise(balance);
  if (explicit !== null) return explicit;
  const raw = order as unknown as Record<string, unknown>;
  const rawPayment =
    raw.payment && typeof raw.payment === 'object' && !Array.isArray(raw.payment)
      ? (raw.payment as Record<string, unknown>)
      : {};
  const rawPricing =
    raw.pricing && typeof raw.pricing === 'object' && !Array.isArray(raw.pricing)
      ? (raw.pricing as Record<string, unknown>)
      : {};
  const grandTotal =
    Number(rawPricing.grandTotal) || Number(order.total) || Number(order.totals?.grandTotal) || 0;
  const balanceDerived = refundableBalance({
    ...raw,
    payment: {
      ...rawPayment,
      razorpayPaymentId:
        rawPayment.razorpayPaymentId ?? order.razorpayPaymentId ?? raw['payment.razorpayPaymentId'],
    },
    pricing: { ...rawPricing, grandTotal },
  });
  return balanceDerived ? balanceDerived.remainingPaise : null;
}

/**
 * Builds the cancel-and-refund payload from the normalized order contract,
 * requesting only the REMAINING refundable balance. Requesting the full
 * order total after a partial refund makes the server refuse the refund
 * (REFUND_EXCEEDS_REMAINING) after the cancellation already succeeded.
 * Returns null when the order recorded no gateway payment id, or when the
 * remaining balance is known to be zero — nothing can be refunded then, and
 * the caller must say so instead of sending a doomed request.
 */
export function buildCancelRefundRequest(
  order: CancelRefundOrderInput,
  reason: string,
  balance?: RemainingRefundableBalanceInput,
): CancelRefundRequest | null {
  const paymentId =
    order.razorpayPaymentId?.trim() || order.payment?.razorpayPaymentId?.trim() || order.payment?.transactionId?.trim() || '';
  if (!paymentId) return null;
  const remainingPaise = getRemainingRefundablePaise(order, balance);
  let amountRupees: number;
  if (remainingPaise !== null) {
    if (remainingPaise <= 0) return null;
    amountRupees = remainingPaise / 100;
  } else {
    amountRupees = Number(order.total) || 0;
    if (!(amountRupees > 0)) return null;
  }
  return {
    refundRequestId: buildCancelRefundKey(order.id),
    orderId: order.id,
    razorpayPaymentId: paymentId,
    amountRupees,
    reason: `Cancelled (${reason})`,
  };
}

export interface OpsRefundOrder {
  id: string;
  totals: { grandTotal: number };
  payment?: { transactionId?: string; capturedAmountPaise?: number };
  /** Raw `refundStatus` word the payments backend wrote on the order. */
  refundStatus?: string;
  /** Rupees refunded by the latest request; null on a full-amount intent. */
  refundAmount?: number | null;
  /** Cumulative refunded paise — the number the server's cap reads. */
  refundedTotalPaise?: number;
}

/** Refund-status words that mean part of the capture is already returned. */
const PARTIAL_REFUND_STATUSES: ReadonlySet<string> = new Set([
  'partially_refunded',
  'partially-refunded',
  'partial_refund',
  'partial-refund',
]);

/**
 * What the board may still send for an order, computed from the same helper
 * the server's cap mirrors (`getRemainingRefundablePaise` → refundValidation).
 *
 * The board used to send `totals.grandTotal` for every refund, so a partially
 * refunded order asked for the FULL amount again and the server refused it with
 * REFUND_EXCEEDS_REMAINING — leaving the operator no in-board route to return
 * the rest. Three outcomes, each honest about what is known:
 *
 *  - `refundable`: the remaining rupees (capture minus everything refunded);
 *  - `fully_refunded`: nothing is left — send nothing;
 *  - `unknown_remainder`: a partial refund is recorded without a cumulative
 *    total, so the remainder cannot be derived here. Fail closed: a full-order
 *    request would exceed the capture. Reconcile in Payments instead.
 */
export type OpsRefundAllowance =
  | { status: 'refundable'; remainingRupees: number; refundedRupees: number }
  | { status: 'fully_refunded'; refundedRupees: number }
  | { status: 'unknown_remainder' };

export function opsRefundAllowance(order: OpsRefundOrder): OpsRefundAllowance {
  const grossRupees = Number(order.totals?.grandTotal) || 0;
  const refundedPaise = Number(order.refundedTotalPaise);
  const refundedRecorded = Number.isFinite(refundedPaise) && refundedPaise > 0;

  // A partial refund with no cumulative total cannot be clamped: requesting the
  // full order value again is exactly the request the server refuses. Refuse
  // here with a message the operator can act on (reconcile in Payments).
  const statusWord = typeof order.refundStatus === 'string' ? order.refundStatus.trim().toLowerCase() : '';
  if (PARTIAL_REFUND_STATUSES.has(statusWord) && !refundedRecorded) {
    return { status: 'unknown_remainder' };
  }

  const taken = Math.max(0, refundedRecorded ? refundedPaise : 0) / 100;
  const paymentId = order.payment?.transactionId?.trim() || '';
  const remainingPaise = paymentId
    ? getRemainingRefundablePaise({
        id: order.id,
        total: grossRupees,
        razorpayPaymentId: paymentId,
        ...(typeof order.refundStatus === 'string' ? { refundStatus: order.refundStatus } : {}),
        ...(typeof order.refundAmount === 'number' ? { refundAmount: order.refundAmount } : {}),
        ...(refundedRecorded ? { refundedTotalPaise: refundedPaise } : {}),
        payment: {
          razorpayPaymentId: paymentId,
          ...(typeof order.payment?.capturedAmountPaise === 'number'
            ? { capturedAmountPaise: order.payment.capturedAmountPaise }
            : {}),
        },
        pricing: { grandTotal: grossRupees },
      })
    : null;

  // No capture evidence on the board (or no gateway id): the order total is the
  // only number available and the server remains the enforcer.
  const remainingRupees =
    remainingPaise === null ? grossRupees : remainingPaise / 100;
  if (!(remainingRupees > 0)) {
    return { status: 'fully_refunded', refundedRupees: Math.max(taken, grossRupees) };
  }
  const refundedRupees = Number(
    Math.max(0, grossRupees - remainingRupees, taken).toFixed(2),
  );
  return {
    status: 'refundable',
    remainingRupees: Number(remainingRupees.toFixed(2)),
    refundedRupees,
  };
}

/**
 * Confirmation copy for the board refund. States the REMAINING amount (and what
 * was already returned) instead of the order total, so an operator confirming a
 * partially refunded order sees the money this action actually moves.
 */
export function boardRefundConfirmDescription(
  order: OpsRefundOrder | null | undefined,
): string {
  if (!order) {
    return 'This order is no longer on the board — refresh before refunding. Nothing has been sent.';
  }
  const allowance = opsRefundAllowance(order);
  if (allowance.status === 'fully_refunded') {
    return 'Nothing is left to refund on this order — the capture is already fully returned. No money will move.';
  }
  if (allowance.status === 'unknown_remainder') {
    return 'The remaining refundable amount cannot be derived from this order (a partial refund is recorded without a cumulative total). Reconcile the order in Payments — no money will move from here.';
  }
  if (allowance.refundedRupees > 0) {
    const gross = Number(order.totals?.grandTotal) || 0;
    return `This releases the REMAINING ₹${allowance.remainingRupees.toFixed(2)} of the ₹${gross.toFixed(2)} order value via Razorpay — ₹${allowance.refundedRupees.toFixed(2)} has already been refunded. This cannot be reversed.`;
  }
  return `This triggers an instant full gateway refund of ₹${allowance.remainingRupees.toFixed(2)} via Razorpay to the customer. This cannot be reversed.`;
}

/**
 * Builds the Control Room refund payload from a normalized board order
 * (`payment.transactionId` is where the board carries the gateway id), for the
 * REMAINING refundable balance only. Returns null when the board has no gateway
 * id, when nothing is left to refund, or when the remainder cannot be derived
 * (see `opsRefundAllowance`) — a doomed request must never reach the API.
 */
export function buildOpsRefundRequest(order: OpsRefundOrder): CancelRefundRequest | null {
  const paymentId = order.payment?.transactionId?.trim();
  if (!paymentId) return null;
  const allowance = opsRefundAllowance(order);
  if (allowance.status !== 'refundable') return null;
  return {
    refundRequestId: buildOpsRefundKey(order.id, Math.round(allowance.remainingRupees * 100)),
    orderId: order.id,
    razorpayPaymentId: paymentId,
    amountRupees: allowance.remainingRupees,
    reason: 'Partner ops refund from order board',
  };
}
