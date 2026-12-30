import { describe, expect, it } from 'vitest';
import { isSafeDeepLink, isSafeTelNumber, isSafeTrackingUrl, toWhatsAppNumber } from './urlSafety';

describe('isSafeDeepLink', () => {
  it('allows the custom app scheme and live Burgonomics https hosts', () => {
    expect(isSafeDeepLink('burgonomics://orders/ord_1')).toBe(true);
    expect(isSafeDeepLink('https://burgonomics.com/offers')).toBe(true);
    expect(isSafeDeepLink('https://partner.burgonomics.com/orders/ord_1')).toBe(true);
  });

  it('rejects the retired Netlify host (Netlify retired, ledger P-85)', () => {
    expect(isSafeDeepLink('https://burgonomics.netlify.app')).toBe(false);
    expect(isSafeDeepLink('https://burgonomics.netlify.app/offers')).toBe(false);
    expect(isSafeDeepLink('https://burgonomics.netlify.app.evil.example/offers')).toBe(false);
  });
});

describe('isSafeTrackingUrl', () => {
  it.each([
    'https://porter.in/track/abc',
    'https://track.porter.in/abc',
    'https://borzo.in/order/123',
    'https://track.borzodelivery.com/t/123',
    'https://shadowfax.in/track/xyz',
  ])('allows https tracking on an allowlisted courier host: %s', (url) => {
    expect(isSafeTrackingUrl(url)).toBe(true);
  });

  it.each([
    ['plain http', 'http://borzo.in/order/123'],
    ['unknown host', 'https://evil.example/track/abc'],
    ['host suffix look-alike', 'https://porter.in.evil.example/track'],
    ['prefix look-alike', 'https://notporter.in/track'],
    ['userinfo trick', 'https://borzo.in@evil.example/track'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['empty', '   '],
  ])('rejects %s', (_label, url) => {
    expect(isSafeTrackingUrl(url)).toBe(false);
  });

  it('still honours an explicitly configured base host', () => {
    expect(isSafeTrackingUrl('https://porter-staging.example/t/1', 'porter-staging.example')).toBe(
      true,
    );
    expect(isSafeTrackingUrl('https://other.example/t/1', 'porter-staging.example')).toBe(false);
  });
});

describe('isSafeTelNumber', () => {
  it('accepts formatted numbers and refuses blanks or prose', () => {
    expect(isSafeTelNumber('+91 98250 55443')).toBe(true);
    expect(isSafeTelNumber('9825055443')).toBe(true);
    expect(isSafeTelNumber('')).toBe(false);
    expect(isSafeTelNumber('   ')).toBe(false);
    expect(isSafeTelNumber('call me')).toBe(false);
  });
});

describe('toWhatsAppNumber', () => {
  it('prefixes a bare 10-digit Indian number with 91', () => {
    expect(toWhatsAppNumber('9825055443')).toBe('919825055443');
  });

  it('normalizes formatting, an existing 91, and a leading trunk 0', () => {
    expect(toWhatsAppNumber('+91 98250 55443')).toBe('919825055443');
    expect(toWhatsAppNumber('098250 55443')).toBe('919825055443');
  });

  it('keeps an explicit non-Indian country code', () => {
    expect(toWhatsAppNumber('+1 415 555 2671')).toBe('14155552671');
  });

  it('returns null when there is no usable number', () => {
    expect(toWhatsAppNumber('')).toBeNull();
    expect(toWhatsAppNumber('   ')).toBeNull();
    expect(toWhatsAppNumber('call me')).toBeNull();
    expect(toWhatsAppNumber('12345')).toBeNull();
  });
});
