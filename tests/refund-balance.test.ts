import { describe, expect, it } from 'vitest';
import {
  refundableBalance,
  validatePartialRefundAmount,
} from '../src/utils/refundValidation';

/**
 * E5 (session 20261129, partner-logic verification, Medium): the partial-refund
 * form must know what is left to refund.
 *
 * The ticket screen validated only whole rupees and the ₹1,00,000 cap. An order
 * with ₹500 captured and ₹200 already refunded accepted a ₹400 entry; the server
 * then refused it with REFUND_EXCEEDS_REMAINING, and the operator had never been
 * shown the ₹200 already returned or the ₹300 remainder.
 *
 * `refundableBalance` mirrors the server's own arithmetic in
 * `razorpay.service.ts` (autoRefund): a captured Razorpay payment id is required;
 * captured = `payment.capturedAmountPaise` (either storage shape), falling back
 * to `pricing.grandTotal`; refunded = max(`refundedTotalPaise`, the ledger plus
 * any unrepresented legacy scalar receipt). A full-intent terminal receipt
 * consumes the whole capture. The server stays authoritative - this only stops
 * the screen from offering what it will refuse.
 */
describe('refundableBalance mirrors the server cap (E5)', () => {
  it('uses the gateway capture and the larger of the scalar total and the ledger', () => {
    const balance = refundableBalance({
      payment: { razorpayPaymentId: 'pay_1', capturedAmountPaise: 50000 },
      pricing: { grandTotal: 600 },
      refundedTotalPaise: 15000,
      refundLedger: { r1: 10000, r2: 10000 },
    });
    expect(balance).toEqual({ capturedPaise: 50000, refundedPaise: 20000, remainingPaise: 30000 });
  });

  it('reads the dotted capture field and falls back to the priced total', () => {
    expect(
      refundableBalance({
        'payment.razorpayPaymentId': 'pay_dotted',
        'payment.capturedAmountPaise': 12000,
      })?.capturedPaise,
    ).toBe(12000);
    expect(
      refundableBalance({
        payment: { razorpayPaymentId: 'pay_1' },
        pricing: { grandTotal: 199.5 },
      })?.capturedPaise,
    ).toBe(19950);
  });

  it('never reports a negative remainder', () => {
    const balance = refundableBalance({
      payment: { razorpayPaymentId: 'pay_1', capturedAmountPaise: 10000 },
      refundedTotalPaise: 12000,
    });
    expect(balance?.remainingPaise).toBe(0);
  });

  it('answers null when the capture cannot be determined', () => {
    expect(refundableBalance(null)).toBeNull();
    expect(refundableBalance({})).toBeNull();
    expect(
      refundableBalance({ payment: { razorpayPaymentId: 'pay_1', capturedAmountPaise: 'abc' } }),
    ).toBeNull();
  });

  it('returns null for a COD-shaped order without a captured payment id', () => {
    expect(refundableBalance({ pricing: { grandTotal: 500 } })).toBeNull();
  });

  it('returns null when only totals.grandTotal could supply a capture amount', () => {
    expect(
      refundableBalance({
        totals: { grandTotal: 250 },
        payment: { razorpayPaymentId: 'pay_1' },
      }),
    ).toBeNull();
  });

  it('folds an unrepresented legacy scalar receipt into the ledger sum', () => {
    expect(
      refundableBalance({
        payment: { razorpayPaymentId: 'pay_1', capturedAmountPaise: 50000 },
        refundId: 'rfnd_legacy',
        refundAmount: 200,
        refundLedger: { r1: 10000 },
      }),
    ).toEqual({ capturedPaise: 50000, refundedPaise: 30000, remainingPaise: 20000 });
  });

  it('does not double-count a legacy receipt already present in the ledger', () => {
    expect(
      refundableBalance({
        payment: { razorpayPaymentId: 'pay_1', capturedAmountPaise: 50000 },
        refundId: ' rfnd_legacy ',
        refundAmount: 200,
        refundLedger: { r1: 10000, rfnd_legacy: 20000 },
      }),
    ).toEqual({ capturedPaise: 50000, refundedPaise: 30000, remainingPaise: 20000 });
  });

  it('treats a full-intent terminal receipt as the entire capture being refunded', () => {
    expect(
      refundableBalance({
        payment: { razorpayPaymentId: 'pay_1', capturedAmountPaise: 50000 },
        refundStatus: 'refunded',
        refundId: 'rfnd_full',
        refundAmount: null,
        refundLedger: { r1: 10000 },
      }),
    ).toEqual({ capturedPaise: 50000, refundedPaise: 50000, remainingPaise: 0 });
  });
});

describe('validatePartialRefundAmount bounds by the remaining balance (E5)', () => {
  const balance = { capturedPaise: 50000, refundedPaise: 20000, remainingPaise: 30000 };

  it('refuses more than what is left, and says how much is left', () => {
    const error = validatePartialRefundAmount('400', balance);
    expect(error).toContain('₹300');
    expect(error).toContain('₹200');
  });

  it('accepts exactly the remainder', () => {
    expect(validatePartialRefundAmount('300', balance)).toBeNull();
  });

  it('refuses any amount once the order is fully refunded', () => {
    const done = { capturedPaise: 50000, refundedPaise: 50000, remainingPaise: 0 };
    expect(validatePartialRefundAmount('1', done)).toMatch(/already fully refunded/);
  });

  it('keeps the old behaviour when no balance is known', () => {
    expect(validatePartialRefundAmount('400')).toBeNull();
    expect(validatePartialRefundAmount('400', null)).toBeNull();
  });
});
