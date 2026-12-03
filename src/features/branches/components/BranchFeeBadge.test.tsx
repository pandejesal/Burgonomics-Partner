import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BranchFeeBadge } from './BranchFeeBadge';

/**
 * The outlet-card fee badge is brand-only: for every other role it renders
 * nothing at all — no badge, no value, no tooltip/title carrying the value.
 */
describe('BranchFeeBadge — role-gated commercial display', () => {
  it('renders nothing for a non-brand role even when a fee is known', () => {
    expect(renderToStaticMarkup(<BranchFeeBadge fee={6000} canView={false} />)).toBe('');
  });

  it('renders nothing for a non-brand role when the fee is absent', () => {
    expect(renderToStaticMarkup(<BranchFeeBadge fee={null} canView={false} />)).toBe('');
  });

  it('shows the secrets-sourced fee to a brand role', () => {
    const html = renderToStaticMarkup(<BranchFeeBadge fee={6000} canView />);
    expect(html).toContain('Monthly Fee');
    expect(html).toContain('6,000');
  });

  it('shows the documented default to a brand role when no fee is set', () => {
    const html = renderToStaticMarkup(<BranchFeeBadge fee={null} canView />);
    expect(html).toContain('2,500');
  });

  it('never exposes the value through a tooltip or title attribute', () => {
    const html = renderToStaticMarkup(<BranchFeeBadge fee={6000} canView />);
    expect(html).not.toMatch(/title=/);
  });
});
