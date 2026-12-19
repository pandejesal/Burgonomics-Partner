import { describe, it, expect, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

import { escapeCsvValue, csvExportFileName } from './exportCsv';

describe('escapeCsvValue', () => {
  it.each([
    ['=2+5', "\"'=2+5\""],
    ['+2+5', "\"'+2+5\""],
    ['-2+5', "\"'-2+5\""],
    ['@2+5', "\"'@2+5\""],
    ['\t=2+5', "\"'\t=2+5\""],
    ['\r=2+5', "\"'\r=2+5\""],
  ])('prefixes formula-triggering value %j with a single quote', (input, expected) => {
    expect(escapeCsvValue(input)).toBe(expected);
  });

  it('leaves normal values unchanged apart from quoting', () => {
    expect(escapeCsvValue('hello')).toBe('"hello"');
    expect(escapeCsvValue('123')).toBe('"123"');
    expect(escapeCsvValue('a=b@c')).toBe('"a=b@c"');
    expect(escapeCsvValue(null)).toBe('""');
  });

  it('still escapes embedded quotes', () => {
    expect(escapeCsvValue('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvValue('="x"')).toBe('"\'=""x"""');
  });
});

describe('csvExportFileName', () => {
  it('uses the IST business day, not the UTC date', () => {
    const originalTz = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      // 19:30Z on 18 Dec is 01:00 IST on 19 Dec: toISOString() would say the 18th.
      const justAfterIstMidnight = new Date('2026-12-18T19:30:00.000Z');
      expect(justAfterIstMidnight.toISOString().slice(0, 10)).toBe('2026-12-18');
      expect(csvExportFileName('sales', justAfterIstMidnight)).toBe('sales_2026-12-19.csv');

      // 18:29Z on 18 Dec is still 23:59 IST on the 18th.
      expect(csvExportFileName('sales', new Date('2026-12-18T18:29:00.000Z'))).toBe(
        'sales_2026-12-18.csv',
      );
    } finally {
      process.env.TZ = originalTz;
    }
  });
});
