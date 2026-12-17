import { describe, it, expect } from 'vitest';
import { parseRetryAfterMs } from './partnerFunctionsApi';

describe('parseRetryAfterMs', () => {
  const NOW = Date.parse('2026-12-16T10:00:00Z');

  it('parses delta-seconds and bounds it at 30s', () => {
    expect(parseRetryAfterMs('2', NOW)).toBe(2000);
    expect(parseRetryAfterMs('0', NOW)).toBe(0);
    expect(parseRetryAfterMs('120', NOW)).toBe(30_000);
  });

  it('parses HTTP-date relative to now and clamps past dates to 0', () => {
    expect(parseRetryAfterMs(new Date(NOW + 5000).toUTCString(), NOW)).toBe(5000);
    expect(parseRetryAfterMs(new Date(NOW - 5000).toUTCString(), NOW)).toBe(0);
  });

  it('falls back for absent/garbage values', () => {
    expect(parseRetryAfterMs(null, NOW)).toBe(500);
    expect(parseRetryAfterMs(undefined, NOW)).toBe(500);
    expect(parseRetryAfterMs('soon', NOW)).toBe(500);
    expect(parseRetryAfterMs('', NOW, 1234)).toBe(1234);
  });
});
