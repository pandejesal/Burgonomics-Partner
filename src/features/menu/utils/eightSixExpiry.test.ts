import { describe, expect, it } from 'vitest';
import { nextIstSixAm } from './eightSixExpiry';

/**
 * W2-R3-F6: the "rest of day" 86 expiry must be the next 06:00 IST, computed
 * from IST calendar parts. Every case below is a fixed UTC instant, so the
 * result is identical whatever timezone the test host (or a till) runs in.
 */
describe('nextIstSixAm — IST day boundary, device-timezone independent', () => {
  const iso = (d: Date) => d.toISOString();

  it('an early-morning IST 86 (02:00) expires the SAME IST morning at 06:00', () => {
    // 2026-12-17 02:00 IST == 2026-12-16 20:30Z.
    expect(iso(nextIstSixAm(new Date('2026-12-16T20:30:00.000Z')))).toBe(
      '2026-12-17T00:30:00.000Z',
    );
  });

  it('a late-night IST 86 (23:30) expires next IST morning at 06:00', () => {
    // 2026-12-17 23:30 IST == 2026-12-17 18:00Z.
    expect(iso(nextIstSixAm(new Date('2026-12-17T18:00:00.000Z')))).toBe(
      '2026-12-18T00:30:00.000Z',
    );
  });

  it('an afternoon IST 86 (10:00) rolls to tomorrow 06:00 IST', () => {
    // 2026-12-17 10:00 IST == 2026-12-17 04:30Z.
    expect(iso(nextIstSixAm(new Date('2026-12-17T04:30:00.000Z')))).toBe(
      '2026-12-18T00:30:00.000Z',
    );
  });

  it('an instant exactly on the 06:00 IST boundary rolls to the next day', () => {
    expect(iso(nextIstSixAm(new Date('2026-12-17T00:30:00.000Z')))).toBe(
      '2026-12-18T00:30:00.000Z',
    );
  });

  it('the boundary is never in the past and is within 24 hours of now', () => {
    const now = new Date('2026-12-17T12:34:56.000Z');
    const boundary = nextIstSixAm(now);
    expect(boundary.getTime()).toBeGreaterThan(now.getTime());
    expect(boundary.getTime() - now.getTime()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    // 06:00 IST is 00:30Z — every instant it returns lands on the half hour.
    expect(boundary.getUTCHours()).toBe(0);
    expect(boundary.getUTCMinutes()).toBe(30);
  });
});
