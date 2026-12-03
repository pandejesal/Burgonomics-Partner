import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TicketEvidence, safeEvidenceUrl } from './TicketEvidence';

/**
 * Support photo evidence is CUSTOMER-SUPPLIED INPUT. A host-only allowlist is
 * not a boundary: firebasestorage.googleapis.com / storage.googleapis.com are
 * shared by every Firebase project, so a legacy ticket can point at a foreign
 * project's download URL and turn the partner console into a fetch oracle.
 *
 * The enforced shape mirrors the server's evidence contract:
 * https + firebasestorage.googleapis.com + OUR configured bucket +
 * /o/support-evidence%2F<uid>%2F... with no traversal, plus a length bound.
 * Every refused reference gets an explicit visible state — never a broken
 * image, never a silent hide.
 */

const BUCKET = import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string;

const ok = (n: number, uid = 'cust_123') =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/support-evidence%2F${uid}%2Ftkt-${n}%2F${n}_a.png?alt=media&token=t${n}`;

const VERDICT = 'attachment reference could not be verified';

describe('safeEvidenceUrl — full evidence shape', () => {
  it('accepts the canonical download URL in the configured bucket', () => {
    const url = ok(1);
    expect(BUCKET).toBeTruthy();
    expect(safeEvidenceUrl(url)).toBe(url);
  });

  it('refuses the same host and path in a foreign project bucket', () => {
    const foreign = ok(1).replace(BUCKET, 'someone-elses-project.firebasestorage.app');
    expect(safeEvidenceUrl(foreign)).toBeNull();
  });

  it('refuses the shared GCS host even when the bucket matches', () => {
    const gcs = `https://storage.googleapis.com/${BUCKET}/support-evidence%2Fcust_123%2Ftkt%2F1.png`;
    expect(safeEvidenceUrl(gcs)).toBeNull();
  });

  it('refuses other hosts, cleartext http, javascript: and data:', () => {
    expect(safeEvidenceUrl('https://evil.example/track.png')).toBeNull();
    expect(safeEvidenceUrl('https://firebasestorage.googleapis.com.evil.example/x.png')).toBeNull();
    expect(safeEvidenceUrl(`http://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/support-evidence%2Fuid%2Ft%2Fa.png`)).toBeNull();
    expect(safeEvidenceUrl('javascript:alert(1)')).toBeNull();
    expect(safeEvidenceUrl('data:image/png;base64,AAAA')).toBeNull();
    expect(safeEvidenceUrl('/support-evidence/x.png')).toBeNull();
    expect(safeEvidenceUrl('')).toBeNull();
    expect(safeEvidenceUrl(undefined)).toBeNull();
    expect(safeEvidenceUrl(42 as unknown as string)).toBeNull();
  });

  it('refuses an overlong URL', () => {
    expect(safeEvidenceUrl(ok(1) + '&padding=' + 'a'.repeat(4000))).toBeNull();
  });

  it('refuses a URL outside support-evidence/<uid>/ or with traversal segments', () => {
    const base = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/`;
    expect(safeEvidenceUrl(base + 'support-evidence%2Ffile.png?alt=media')).toBeNull();
    expect(safeEvidenceUrl(base + 'other-root%2Fuid%2Ft%2Fa.png?alt=media')).toBeNull();
    expect(safeEvidenceUrl(base + 'support-evidence%2Fuid%2F..%2Fsecret.png?alt=media')).toBeNull();
  });
});

describe('TicketEvidence — render only verified references', () => {
  it('renders a thumbnail for an our-bucket URL', () => {
    const url = ok(1);
    const attr = url.replace(/&/g, '&amp;');
    const html = renderToStaticMarkup(<TicketEvidence attachments={[url]} />);
    expect(html).toContain('href="' + attr + '"');
    expect(html).toContain('src="' + attr + '"');
    expect(html.toLowerCase()).not.toContain(VERDICT);
  });

  it('refuses a foreign project URL with the explicit unverified state', () => {
    const foreign = ok(1).replace(BUCKET, 'someone-elses-project.firebasestorage.app');
    const html = renderToStaticMarkup(<TicketEvidence attachments={[foreign]} />);
    expect(html.toLowerCase()).toContain(VERDICT);
    expect(html).not.toContain('someone-elses-project');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href=');
  });

  it('refuses a foreign host with the explicit unverified state', () => {
    const html = renderToStaticMarkup(<TicketEvidence attachments={['https://evil.example/track.png']} />);
    expect(html.toLowerCase()).toContain(VERDICT);
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href=');
  });

  it('refuses javascript: and data: with the explicit unverified state', () => {
    const html = renderToStaticMarkup(
      <TicketEvidence attachments={['javascript:alert(1)', 'data:image/png;base64,AAAA']} />,
    );
    expect(html.toLowerCase()).toContain(VERDICT);
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:image');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href=');
  });

  it('refuses an overlong URL with the explicit unverified state', () => {
    const long = ok(1) + '&padding=' + 'a'.repeat(4000);
    const html = renderToStaticMarkup(<TicketEvidence attachments={[long]} />);
    expect(html.toLowerCase()).toContain(VERDICT);
    expect(html).not.toContain('<img');
  });

  it('sets referrerPolicy, lazy loading, bounded dimensions and ticket-named alt', () => {
    const html = renderToStaticMarkup(
      <TicketEvidence attachments={[ok(1), ok(2)]} ticketLabel="TKT-12345" />,
    );
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('width="80"');
    expect(html).toContain('height="80"');
    expect(html).toContain('object-cover');
    expect(html).toContain('alt="Customer evidence photo 1 of 2 for ticket TKT-12345"');
    expect(html).toContain('alt="Customer evidence photo 2 of 2 for ticket TKT-12345"');
  });

  it('shows one explicit state per refused reference when none are valid', () => {
    const html = renderToStaticMarkup(
      <TicketEvidence attachments={['https://evil.example/a.png', 'javascript:alert(1)']} />,
    );
    expect((html.match(new RegExp(VERDICT, 'gi')) ?? []).length).toBe(2);
  });

  it('renders nothing when a ticket has no attachments', () => {
    expect(renderToStaticMarkup(<TicketEvidence attachments={[]} />)).toBe('');
    expect(renderToStaticMarkup(<TicketEvidence attachments={undefined} />)).toBe('');
  });

  it('keeps the 44px tap target and the 5-thumbnail display cap', () => {
    const one = renderToStaticMarkup(<TicketEvidence attachments={[ok(1)]} />);
    expect(one).toMatch(/min-height:\s*44px/);
    expect(one).toMatch(/min-width:\s*44px/);
    const many = Array.from({ length: 8 }, (_, i) => ok(i + 1));
    const html = renderToStaticMarkup(<TicketEvidence attachments={many} />);
    expect((html.match(/<img /g) ?? []).length).toBe(5);
    expect(html).toContain('3 more');
  });

  it('shows a visible fallback when a verified image fails to load', () => {
    const url = ok(1);
    const attr = url.replace(/&/g, '&amp;');
    const healthy = renderToStaticMarkup(<TicketEvidence attachments={[url]} />);
    expect(healthy).toContain('src="' + attr + '"');
    const failed = renderToStaticMarkup(
      <TicketEvidence attachments={[url]} initialFailedUrls={[url]} />,
    );
    expect(failed).toContain('data-evidence-fallback');
    expect(failed).toContain('Image unavailable');
    expect(healthy).not.toContain('data-evidence-fallback');
  });

  it('never opens an unvalidated URL on click', () => {
    const html = renderToStaticMarkup(
      <TicketEvidence attachments={['javascript:alert(1)', 'https://evil.example/x.png']} />,
    );
    expect(html).not.toContain('href=');
    expect(html).not.toContain('onclick');
  });
});
