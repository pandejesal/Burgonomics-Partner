import { describe, expect, it } from 'vitest';
import { istMonthKey, istMonthLabel, previousIstMonthKey } from '@/utils/analyticsMath';

/**
 * IST calendar-month keys anchor the settlement month and every analytics
 * bucket: the business day flips at 18:30Z, not at local midnight.
 */
describe('IST month keys', () => {
  it('flips exactly at 18:30Z on the last day', () => {
    expect(istMonthKey('2026-10-31T18:29:59Z')).toBe('2026-10');
    expect(istMonthKey('2026-10-31T18:30:00Z')).toBe('2026-11');
  });

  it('walks to the previous calendar month across a year boundary', () => {
    expect(previousIstMonthKey('2026-11')).toBe('2026-10');
    expect(previousIstMonthKey('2026-01')).toBe('2025-12');
    expect(istMonthLabel('2026-11')).toBe('November 2026');
  });
});
