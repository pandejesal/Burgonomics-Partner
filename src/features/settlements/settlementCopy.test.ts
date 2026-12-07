import { describe, expect, it } from 'vitest';
import { SETTLEMENT_FEE_EXPLAINER, settlementMoney, settlementNetLabel } from './index';

/**
 * The franchise model in one sentence, shown to users on the Settlements screen
 * and reused by the payout card. It must not re-introduce the retired flat fee
 * and must not claim cash is free of commission (confirmed model 2026-12-07:
 * completed cash AND counter-UPI sales carry 5% + 18% GST, billed monthly).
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

  it('names the gateway fee as charged to the branch on online net after refunds', () => {
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('2.36%');
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('charged to the branch');
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('online net after refunds');
    // The fee is no longer described as a fee on gross collections.
    expect(SETTLEMENT_FEE_EXPLAINER).not.toContain('fee on online collections');
  });

  it('says cash and counter-UPI carry 5% + GST monthly, courier recovered separately', () => {
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('completed cash and counter-UPI sales');
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('5% commission plus 18% GST');
    expect(SETTLEMENT_FEE_EXPLAINER).toContain(
      'courier fee on a completed cash delivery is recovered separately',
    );
    // The old model claimed cash was never commissioned; that is retired.
    expect(SETTLEMENT_FEE_EXPLAINER).not.toContain('not commissioned');
    expect(SETTLEMENT_FEE_EXPLAINER).not.toContain('never deducted');
  });

  it('is marked confirmed by the owner (2026-12-07), never provisional', () => {
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('Confirmed');
    expect(SETTLEMENT_FEE_EXPLAINER).toContain('2026-12-07');
    expect(SETTLEMENT_FEE_EXPLAINER).not.toContain('Provisional');
    expect(SETTLEMENT_FEE_EXPLAINER).not.toMatch(/pending/i);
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
