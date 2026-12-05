import { describe, expect, it } from 'vitest';
import { SETTLEMENT_FEE_EXPLAINER, settlementMoney } from './index';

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
