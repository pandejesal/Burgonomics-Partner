import { describe, expect, it } from 'vitest';
import { istHourOfDay } from './analyticsMath';

/**
 * F4 (W15): the hourly rush heatmap bucketed by the DEVICE hour while the rest
 * of analytics buckets are IST. These fixed instants straddle IST midnight, so
 * they fail on any machine whose timezone is used instead of Asia/Kolkata.
 */
describe('istHourOfDay', () => {
  it('buckets fixed instants by IST hour regardless of device timezone', () => {
    // 2026-10-30T19:00:00Z = 2026-10-31 00:30 IST -> hour 0.
    expect(istHourOfDay(Date.parse('2026-10-30T19:00:00Z'))).toBe(0);
    // 18:29Z = 23:59 IST on the previous day -> hour 23.
    expect(istHourOfDay(Date.parse('2026-10-30T18:29:00Z'))).toBe(23);
    // 18:30Z = IST midnight -> hour 0.
    expect(istHourOfDay(Date.parse('2026-10-30T18:30:00Z'))).toBe(0);
    // 13:30Z = 19:00 IST -> hour 19.
    expect(istHourOfDay(Date.parse('2026-10-30T13:30:00Z'))).toBe(19);
  });

  it('accepts Date and Firestore-style Timestamp shapes, null for garbage', () => {
    expect(istHourOfDay(new Date('2026-10-30T19:00:00Z'))).toBe(0);
    expect(istHourOfDay({ toDate: () => new Date('2026-10-30T19:00:00Z') })).toBe(0);
    expect(istHourOfDay(null)).toBeNull();
    expect(istHourOfDay(undefined)).toBeNull();
    expect(istHourOfDay('not-a-date')).toBeNull();
  });
});
