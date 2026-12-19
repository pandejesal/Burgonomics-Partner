/**
 * W4-R3-F5: a coupon's "valid until" date is an IST business day, never the
 * device's calendar day. These assertions use explicit UTC instants so the
 * suite proves the same result on an IST machine, a UTC CI box and anywhere
 * else (`TZ` must not change the answer).
 */
import { describe, expect, it } from 'vitest';
import {
  endOfIstDayMs,
  istDateTimeLabel,
  istTimeLabel,
  parseIstDateOnly,
  IST_OFFSET_MS,
} from './istDay';

describe('endOfIstDayMs', () => {
  it('resolves the last instant of an IST day, independent of the device TZ', () => {
    // 23:59:59.999 IST == 18:29:59.999Z (UTC+05:30, no DST).
    expect(endOfIstDayMs('2026-12-17')).toBe(Date.UTC(2026, 11, 17, 18, 29, 59, 999));
    expect(new Date(endOfIstDayMs('2026-12-17')!).toISOString()).toBe(
      '2026-12-17T18:29:59.999Z',
    );
  });

  it('is exactly IST_OFFSET behind the same UTC clock day end', () => {
    const ms = endOfIstDayMs('2026-01-31')!;
    expect(ms).toBe(Date.UTC(2026, 0, 31, 23, 59, 59, 999) - IST_OFFSET_MS);
  });

  it('spaces consecutive IST day ends exactly 24h apart (no DST)', () => {
    const june30 = endOfIstDayMs('2026-06-30')!;
    const july1 = endOfIstDayMs('2026-07-01')!;
    expect(july1 - june30).toBe(86_400_000);
  });

  it('returns null for missing, malformed or rolled-over dates', () => {
    expect(endOfIstDayMs('')).toBeNull();
    expect(endOfIstDayMs(null)).toBeNull();
    expect(endOfIstDayMs(undefined)).toBeNull();
    expect(endOfIstDayMs('17-12-2026')).toBeNull();
    expect(endOfIstDayMs('2026-13-01')).toBeNull();
    expect(endOfIstDayMs('2026-02-31')).toBeNull();
  });
});

describe('parseIstDateOnly', () => {
  it('accepts a real calendar date and trims surrounding whitespace', () => {
    expect(parseIstDateOnly(' 2026-03-01 ')).toEqual({ year: 2026, month: 3, day: 1 });
  });
});

describe('istDateTimeLabel', () => {
  it('renders an absolute instant on the IST clock, independent of the device TZ', () => {
    // 18:29Z is 23:59 IST on the same day.
    expect(istDateTimeLabel(Date.UTC(2030, 0, 31, 18, 29))).toBe('31 Jan 2030, 23:59');
    // 19:30Z already belongs to the next IST day.
    expect(istDateTimeLabel(Date.UTC(2030, 0, 31, 19, 30))).toBe('01 Feb 2030, 01:00');
  });

  it('returns null for a missing or unparseable instant', () => {
    expect(istDateTimeLabel(null)).toBeNull();
    expect(istDateTimeLabel(undefined)).toBeNull();
    expect(istDateTimeLabel('not-a-date')).toBeNull();
  });
});

describe('istTimeLabel', () => {
  it('renders time-of-day on the IST clock, independent of the device TZ', () => {
    // 18:29Z is 23:59 IST; 19:30Z is 01:00 IST the next day.
    expect(istTimeLabel(Date.UTC(2030, 0, 31, 18, 29))).toBe('23:59');
    expect(istTimeLabel(Date.UTC(2030, 0, 31, 19, 30))).toBe('01:00');
    // 00:15Z is 05:45 IST (not a local-clock value).
    expect(istTimeLabel(Date.UTC(2030, 0, 31, 0, 15))).toBe('05:45');
  });

  it('returns null for a missing or unparseable instant', () => {
    expect(istTimeLabel(null)).toBeNull();
    expect(istTimeLabel(undefined)).toBeNull();
    expect(istTimeLabel('not-a-date')).toBeNull();
  });
});
