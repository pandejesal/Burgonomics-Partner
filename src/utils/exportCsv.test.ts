import { describe, it, expect, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

import { escapeCsvValue } from './exportCsv';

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
