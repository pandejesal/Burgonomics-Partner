import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { titleForPath } from '@/utils/routeTitle';

/**
 * Partner Terms of Use / EULA wiring (owner decision 2026-12-16).
 *
 * The page itself is rendered in `src/pages/TermsPage.test.tsx`. These are
 * source guards, the repo convention for router structure: a terms page that
 * exists but is not mounted before the auth gate is unreachable from the Play
 * or App Store listing, and a link nobody renders is the same as no link.
 */

const read = (relativeFromPartnerRoot: string) =>
  readFileSync(path.resolve(import.meta.dirname, '..', relativeFromPartnerRoot), 'utf8');

describe('partner terms route wiring', () => {
  const app = read('src/App.tsx');
  const legalLinks = read('src/components/LegalLinks.tsx');

  it('imports and mounts /terms as a public route before the protected tree', () => {
    expect(app).toContain("import { TermsPage } from '@/pages/TermsPage';");
    expect(app).toContain('<Route path="/terms" element={<TermsPage />} />');

    const termsAt = app.indexOf('<Route path="/terms" element={<TermsPage />} />');
    const protectedTreeAt = app.indexOf('<Route element={<ProtectedRoute />}>');
    expect(termsAt).toBeGreaterThan(-1);
    expect(protectedTreeAt).toBeGreaterThan(-1);
    // Pre-login reachability is the whole point: no auth/role guard may sit
    // between the router and this route.
    expect(termsAt).toBeLessThan(protectedTreeAt);
  });

  it('keeps Privacy and Support public alongside Terms', () => {
    expect(app).toContain('<Route path="/privacy" element={<PrivacyPage />} />');
    expect(app).toContain('<Route path="/support" element={<SupportPage />} />');
    expect(app).toContain('<Route path="/terms" element={<TermsPage />} />');
  });

  it('renders the Terms link in the shared LegalLinks navigation with a no-router fallback', () => {
    expect(legalLinks).toContain('to="/terms"');
    expect(legalLinks).toContain('href="/terms"');
    expect(legalLinks).toContain('>Terms of use</Link>');
    expect(legalLinks).toContain('>Privacy policy</Link>');
    expect(legalLinks).toContain('>Support</Link>');
  });

  it('titles the terms route for browser history and screen readers', () => {
    expect(titleForPath('/terms')).toBe('Terms of Use · Burgonomics Partner');
    expect(titleForPath('/terms/')).toBe('Terms of Use · Burgonomics Partner');
    expect(titleForPath('/privacy')).toBe('Privacy Policy · Burgonomics Partner');
  });
});
