import { describe, expect, it } from 'vitest';
import {
  COMMERCIAL_FEE_KEYS,
  DEFAULT_MONTHLY_FEE,
  extractCommercialFees,
  statementFeeForBranch,
  stripCommercialFees,
} from './commercialFees';

describe('commercialFees — pure contract', () => {
  it('names exactly the four commercial keys', () => {
    expect([...COMMERCIAL_FEE_KEYS].sort()).toEqual(
      ['brandRoyaltyPercent', 'monthlyFee', 'royaltyPercentage', 'settlementFee'].sort(),
    );
  });

  it('documents the business default (not an invented number)', () => {
    expect(DEFAULT_MONTHLY_FEE).toBe(2500);
  });

  it('extractCommercialFees picks only present commercial keys', () => {
    expect(
      extractCommercialFees({ monthlyFee: 6000, prepTimeMinutes: 20, settlementFee: 0 }),
    ).toEqual({ monthlyFee: 6000, settlementFee: 0 });
    expect(extractCommercialFees({ prepTimeMinutes: 20 })).toEqual({});
    // A zero fee is a real value (means "no fee"), never dropped.
    expect(extractCommercialFees({ monthlyFee: 0 })).toEqual({ monthlyFee: 0 });
  });

  it('stripCommercialFees removes all four keys and keeps everything else', () => {
    const out = stripCommercialFees({
      name: 'Surat Adajan',
      monthlyFee: 6000,
      settlementFee: 49,
      royaltyPercentage: 5,
      brandRoyaltyPercent: 5,
    });
    expect(out).toEqual({ name: 'Surat Adajan' });
  });

  it('statementFeeForBranch hides the fee from non-brand roles, always', () => {
    expect(
      statementFeeForBranch({ canViewFees: false, ledgerFee: 2500, secretsFee: 6000 }),
    ).toBeNull();
    expect(
      statementFeeForBranch({ canViewFees: false, ledgerFee: null, secretsFee: null }),
    ).toBeNull();
  });

  it('statementFeeForBranch prefers the server ledger, then branch_secrets, then the default', () => {
    expect(
      statementFeeForBranch({ canViewFees: true, ledgerFee: 2500, secretsFee: 6000 }),
    ).toBe(2500);
    expect(
      statementFeeForBranch({ canViewFees: true, ledgerFee: null, secretsFee: 6000 }),
    ).toBe(6000);
    expect(
      statementFeeForBranch({ canViewFees: true, ledgerFee: null, secretsFee: null }),
    ).toBe(DEFAULT_MONTHLY_FEE);
  });

  it('statementFeeForBranch keeps a zero fee (means "no fee", never the default)', () => {
    expect(
      statementFeeForBranch({ canViewFees: true, ledgerFee: 0, secretsFee: 6000 }),
    ).toBe(0);
    expect(
      statementFeeForBranch({ canViewFees: true, ledgerFee: null, secretsFee: 0 }),
    ).toBe(0);
  });
});
