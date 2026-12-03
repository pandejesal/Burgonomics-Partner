import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BranchConfigModal } from './BranchConfigModal';

/**
 * Commercial terms are brand-only: the create/edit form must not render the
 * fee value (or its input) to non-brand roles at all — not even read-only,
 * and not inside a tooltip/title.
 */
const complete = () => ({
  name: 'Burgonomics Adajan',
  city: 'Surat',
  address: 'Shop 4, Prime Arcade, Adajan',
  phone: '+91 90000 00000',
  status: 'active' as const,
  monthlyFee: 9999,
  coordinates: { lat: 21.1959, lng: 72.7933 },
});

const render = (props: Partial<Parameters<typeof BranchConfigModal>[0]> = {}) =>
  renderToStaticMarkup(
    <BranchConfigModal isOpen onClose={() => {}} onSubmit={vi.fn()} {...props} />,
  );

describe('BranchConfigModal — commercial fee visibility', () => {
  it('renders no fee value, input or label for a non-brand role', () => {
    const html = render({ initialData: complete(), canEditMonthlyFee: false });

    expect(html).not.toContain('Monthly Branch Fee');
    expect(html).not.toContain('monthly-branch-fee');
    expect(html).not.toContain('9999');
    expect(html).not.toContain('9,999');
  });

  it('renders no fee field by default (fail closed when the role is unknown)', () => {
    const html = render({ initialData: complete() });

    expect(html).not.toContain('Monthly Branch Fee');
    expect(html).not.toContain('9999');
  });

  it('keeps the editable fee input for a brand role', () => {
    const html = render({
      initialData: complete(),
      canViewMonthlyFee: true,
      canEditMonthlyFee: true,
    });

    expect(html).toContain('Monthly Branch Fee');
    expect(html).toContain('9999');
  });
});
