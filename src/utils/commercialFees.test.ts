import { describe, expect, it } from 'vitest';
import {
  COMMERCIAL_FEE_KEYS,
  extractCommercialFees,
  stripCommercialFees,
} from './commercialFees';

describe('commercialFees — pure contract', () => {
  it('names exactly the four commercial keys', () => {
    expect([...COMMERCIAL_FEE_KEYS].sort()).toEqual(
      ['brandRoyaltyPercent', 'monthlyFee', 'royaltyPercentage', 'settlementFee'].sort(),
    );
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
});
