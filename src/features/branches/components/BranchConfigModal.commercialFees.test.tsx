import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BranchConfigModal } from './BranchConfigModal';

/**
 * The flat monthly fee is RETIRED: franchise settlement is the server
 * month-end statement (commission + GST + courier), so the create/edit form no
 * longer carries a fee input at all — for any role. A leftover value on a
 * legacy record must not leak into the form either.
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

describe('BranchConfigModal — retired commercial fee', () => {
  it('renders no fee value, input or label for any role', () => {
    const html = render({ initialData: complete() });

    expect(html).not.toContain('Monthly Branch Fee');
    expect(html).not.toContain('monthly-branch-fee');
    expect(html).not.toContain('9999');
    expect(html).not.toContain('9,999');
    expect(html).not.toContain('₹2,500');
  });

  it('does not advertise a Razorpay Route account or split', () => {
    const html = render({ initialData: complete() });

    expect(html).not.toContain('Route Linked');
    expect(html).not.toContain('Route Split');
  });
});
