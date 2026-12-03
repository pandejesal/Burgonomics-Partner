import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { KOTTimerBadge } from './KOTTimerBadge';

/**
 * Lane 2 (2): the SLA tier was colour + pulse + a `title` on a non-focusable
 * div — invisible to AT. Each tier now carries its meaning as real text.
 */
describe('KOTTimerBadge tier accessible text', () => {
  const render = (createdAt: unknown) =>
    renderToStaticMarkup(<KOTTimerBadge createdAt={createdAt} />);

  it('announces a fresh ticket in text, not just green', () => {
    const html = render(Date.now() - 60_000);
    expect(html).toContain('Fresh, under 5 minutes');
    expect(html).toContain('sr-only');
  });

  it('announces the warning tier in text, not just amber', () => {
    const html = render(Date.now() - 6 * 60_000);
    expect(html).toContain('Warning, 5 to 10 minutes');
  });

  it('announces the overdue tier in text, not just red', () => {
    const html = render(Date.now() - 11 * 60_000);
    expect(html).toContain('Overdue, over 10 minutes');
  });

  it('announces an unknown time instead of painting it as fresh', () => {
    const html = render(null);
    expect(html).toContain('<span class="sr-only">Order time unknown</span>');
  });

  it('hides the visible clock digits from AT so the tier text is the single name', () => {
    const html = render(Date.now() - 11 * 60_000);
    expect(html).toMatch(/<span aria-hidden="true">\d{2}:\d{2}<\/span>/);
  });
});
