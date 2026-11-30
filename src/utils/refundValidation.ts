/** Single-refund cap (INR): larger reversals split or escalate, never fat-finger. */
export const MAX_SINGLE_REFUND_RUPEES = 100000;

/** What an order can still have refunded, in paise. */
export interface RefundableBalance {
  capturedPaise: number;
  refundedPaise: number;
  remainingPaise: number;
}

const finitePositive = (value: unknown): number | null => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const formatRupees = (paise: number): string => {
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
};

/**
 * E5 (session 20261129): the refundable remainder of an order, computed the way
 * the server computes it in `autoRefund` (functions razorpay.service.ts):
 *
 *  - a captured Razorpay payment id (nested or dotted storage shape) is required
 *    before any cap math, so COD and unpaid orders never show a balance;
 *  - captured = `payment.capturedAmountPaise` (nested or dotted storage shape) -
 *    the gateway truth - falling back to `pricing.grandTotal` for docs written
 *    before the capture stamp existed;
 *  - refunded = max(`refundedTotalPaise`, sum of `refundLedger` plus any legacy
 *    scalar receipt not already represented in that ledger), because the scalar
 *    total can lag a webhook-updated ledger;
 *  - a full-intent terminal receipt consumes the entire capture.
 *
 * Returns null when the capture cannot be determined; callers then show the
 * balance as unknown and leave enforcement to the server, which always has it.
 */
export function refundableBalance(
  order: Record<string, unknown> | null | undefined,
): RefundableBalance | null {
  if (!order || typeof order !== 'object') return null;
  const payment = (order.payment ?? {}) as Record<string, unknown>;
  const pricing = (order.pricing ?? {}) as Record<string, unknown>;

  const capturedPaymentId =
    payment.razorpayPaymentId ?? order['payment.razorpayPaymentId'];
  if (typeof capturedPaymentId !== 'string' || !capturedPaymentId.trim()) return null;

  const recorded =
    Number(payment.capturedAmountPaise) ||
    Number(order['payment.capturedAmountPaise']) ||
    0;
  const pricedRupees = finitePositive(pricing.grandTotal);
  const capturedPaise =
    Number.isFinite(recorded) && recorded > 0
      ? recorded
      : pricedRupees !== null
        ? Math.round(pricedRupees * 100)
        : null;
  if (capturedPaise === null) return null;

  const ledger = order.refundLedger;
  const ledgerSum =
    ledger && typeof ledger === 'object' && !Array.isArray(ledger)
      ? Object.values(ledger as Record<string, unknown>).reduce<number>(
          (sum, v) => sum + (Number(v) || 0),
          0,
        )
      : 0;
  const scalar = Number(order.refundedTotalPaise) || 0;

  const scalarRefundId =
    typeof order.refundId === 'string' && order.refundId.trim()
      ? order.refundId.trim()
      : null;
  const scalarRefundAmountPaise =
    typeof order.refundAmount === 'number' && Number.isFinite(order.refundAmount)
      ? Math.round(order.refundAmount * 100)
      : null;
  const ledgerHasScalarReceipt =
    !!scalarRefundId &&
    !!ledger &&
    typeof ledger === 'object' &&
    !Array.isArray(ledger) &&
    Object.prototype.hasOwnProperty.call(ledger, scalarRefundId);
  const scalarReceiptUnrepresented =
    !!scalarRefundId && scalarRefundAmountPaise !== null && !ledgerHasScalarReceipt;
  const fullIntentShape =
    order.refundStatus === 'refunded' &&
    !!order.refundId &&
    (order.refundAmount ?? null) === null;
  const refundedPaise = fullIntentShape
    ? capturedPaise
    : Math.max(
        scalar,
        ledgerSum +
          (scalarReceiptUnrepresented ? (scalarRefundAmountPaise as number) : 0),
        0,
      );

  return {
    capturedPaise,
    refundedPaise,
    remainingPaise: Math.max(0, capturedPaise - refundedPaise),
  };
}

/**
 * Validates a partial-refund amount string. Returns an inline error message
 * or null when valid. Whole rupees only — decimals, signs, and garbage must
 * never reach Razorpay (the old `Number(input) || 50` coerced all of them
 * into a "successful" ₹50 refund and resolved the ticket).
 *
 * When the order's `balance` is known (E5), an amount above what is left is
 * refused here with the numbers the operator needs, instead of being sent to a
 * server that will refuse it with REFUND_EXCEEDS_REMAINING.
 */
export function validatePartialRefundAmount(
  raw: string,
  balance?: RefundableBalance | null,
): string | null {
  const input = raw.trim();
  if (!/^\d+$/.test(input)) {
    return 'Enter a whole-rupee amount (digits only).';
  }
  const amount = Number(input);
  if (amount < 1) {
    return 'Refund amount must be at least ₹1.';
  }
  if (amount > MAX_SINGLE_REFUND_RUPEES) {
    return 'Amount exceeds the ₹1,00,000 single-refund cap — split it or escalate.';
  }
  if (balance) {
    if (balance.remainingPaise <= 0) {
      return `This order is already fully refunded (${formatRupees(balance.refundedPaise)} of ${formatRupees(balance.capturedPaise)}).`;
    }
    if (amount * 100 > balance.remainingPaise) {
      return `Only ${formatRupees(balance.remainingPaise)} is left to refund — ${formatRupees(balance.refundedPaise)} of ${formatRupees(balance.capturedPaise)} has already been refunded.`;
    }
  }
  return null;
}
