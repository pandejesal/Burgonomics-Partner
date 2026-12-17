import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PARTNER_TERMS_EFFECTIVE_DATE, TermsPage } from './TermsPage';
import { LegalLinks } from '../components/LegalLinks';

const renderTerms = () =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={['/terms']}>
      <Routes>
        <Route path="/terms" element={<TermsPage />} />
      </Routes>
    </MemoryRouter>
  );

describe('partner Terms of Use / EULA', () => {
  it('renders through the /terms route with the operator headings', () => {
    const html = renderTerms();
    expect(html).toContain('Burgonomics Partner Terms of Use (EULA)');
    expect(html).toContain('Acceptance of these terms');
    expect(html).toContain('Eligibility, authority and account responsibility');
    expect(html).toContain('Acceptable use');
    expect(html).toContain('Operational data, confidentiality and personal data');
    expect(html).toContain('Third-party services and integrations');
    expect(html).toContain('Fees, settlements, refunds and taxes');
    expect(html).toContain('Relationship with customer terms');
    expect(html).toContain('Intellectual property');
    expect(html).toContain('Availability, maintenance and changes');
    expect(html).toContain('Suspension and termination');
    expect(html).toContain('Disclaimers');
    expect(html).toContain('Limitation of liability');
    expect(html).toContain('Governing law and jurisdiction');
  });

  it('states the owner-supplied effective date, identity, contact and jurisdiction', () => {
    const html = renderTerms();
    expect(PARTNER_TERMS_EFFECTIVE_DATE).toBe('16 December 2026');
    expect(html).toContain('Effective 16 December 2026');
    expect(html).toContain('Effective date: 16 December 2026');
    expect(html).toContain('PANCHTATVA FOODS');
    expect(html).toContain('Ahmedabad, Gujarat, India');
    expect(html).toContain('mailto:support@burgonomics.com');
  });

  it('leaves commercial terms to the franchise or merchant agreement instead of inventing rates', () => {
    const html = renderTerms();
    expect(html).toContain('franchise or merchant agreement');
    expect(html).toMatch(/do not set a\s+commission or settlement rate/i);
    // No commission percentages, fee tables or promises this page cannot support.
    expect(html).not.toMatch(/\d+(?:\.\d+)?\s*%/);
    expect(html).not.toMatch(/commission of|platform fee of|settlement within/);
  });

  it('ships no placeholder or draft markers', () => {
    const html = renderTerms();
    expect(html).not.toMatch(/TO BE SUPPLIED/i);
    expect(html).not.toMatch(/\[PLACEHOLDER/i);
    expect(html).not.toMatch(/\bTODO\b/i);
    expect(html).not.toMatch(/\bTBD\b/i);
    expect(html).not.toMatch(/\bLorem ipsum\b/i);
  });

  it('exposes back navigation and the three legal links on the page', () => {
    const html = renderTerms();
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/support"');
    expect(html).toContain('href="/terms"');
  });
});

describe('LegalLinks terms entry', () => {
  it('links Privacy, Terms and Support on every legal surface', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LegalLinks />
      </MemoryRouter>
    );
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
    expect(html).toContain('href="/support"');
    expect(html).toContain('Terms of use');
    expect(html).toContain('aria-label="Legal and support"');
  });
});
