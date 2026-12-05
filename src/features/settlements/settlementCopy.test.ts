import { describe, expect, it } from 'vitest';
import { SETTLEMENT_FEE_EXPLAINER, settlementMoney, settlementNetLabel } from './index';

/**
 * The franchise model in one sentence, shown to users on the Settlements screen
 * and reused by the payout card. It must not re-introduce the retired flat fee
 * and must not claim cash never affects the payable (the cash-delivery courier
 * fee IS recovered).
 */
describe('settlement copy — franchise model', () => {
  it('describes commission + GST + courier, never a flat monthly fee', () => {
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('5%');
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('18% GST');
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('courier');
    expect(SETTLEMENT_FEE_EXPLAINER).not.toMatch(/flat/i);
    expect(SETTLEMENT_FEE_EXPLAINER).not.toMatch(/monthly fee/i);
    expect(SETTLEMENT_FEE_EXPLAINER).not.toContain('2,500');
  });

  it('says cash is not commissioned but its completed-delivery courier is recovered', () => {
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('not commissioned');
    expect(SETTLEMENT_FEE_EXPLAINER).toContain(
      'courier fee on a completed cash delivery is recovered',
    );
    expect(SETTLEMENT_FEE_EXPLAINER).not.toContain('never deducted');
  });

  it('still formats stored paise exactly (no client re-derivation)', () => {
    expect(settlementMoney(1171700)).toBe('₹11,717');
    expect(settlementMoney(34500)).toBe('₹345');
  });
});

describe('settlementNetLabel — sign semantics (M6)', () => {
  const base = {
    id: 'br_a_2026-11_v001',
    branchId: 'br_a',
    branchName: 'A',
    monthKey: '2026-11',
    version: 1,
    currency: 'INR' as const,
    onlineCollectedPaise: 0,
    onlineRefundedPaise: 0,
    onlineNetPaise: 0,
    onlineOrders: 0,
    cashCollectedPaise: 0,
    cashOrders: 0,
    cashPendingOrders: 0,
    platformFeePaise: 0,
    netPayablePaise: 0,
    outstandingPaise: 0,
    ledgerSchema: 1,
    complete: true,
    current: true,
    branchOwes: false,
    feeApplicable: true,
    paidStatus: 'unpaid' as const,
    paidAtMs: null,
    paymentReference: null,
    payments: [],
    generatedAtMs: 0,
  };

  it('negative outstanding on a non-negative net is a collect-back', () => {
    expect(settlementNetLabel({ ...base, netPayablePaise: 500000, outstandingPaise: -5000 })).toBe(
      'Collect-back',
    );
  });

  it('negative net payable (server branchOwes) is a branch debt', () => {
    expect(
      settlementNetLabel({
        ...base,
        netPayablePaise: -200000,
        outstandingPaise: -200000,
        branchOwes: true,
      }),
    ).toBe('Branch owes brand');
  });

  it('positive outstanding is payable to the branch', () => {
    expect(settlementNetLabel({ ...base, netPayablePaise: 500000, outstandingPaise: 500000 })).toBe(
      'Payable to branch',
    );
  });
});
