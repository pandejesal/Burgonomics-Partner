/**
 * RiderTrackingCard: rider + tracking truth.
 *
 * The old delivery card read only `delivery.trackingUrl` (dropped by order
 * normalization), allowed only porter.in, and nested the link inside the
 * rider-phone block. These cases pin the corrected display rules.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Order } from '@/types';
import { RiderTrackingCard } from './RiderTrackingCard';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

function order(overrides: Record<string, unknown> = {}): Order {
  return {
    id: 'ord_1',
    customerName: 'Asha',
    customerPhone: '+91 98765 43210',
    ...overrides,
  } as unknown as Order;
}

async function render(props: React.ComponentProps<typeof RiderTrackingCard>) {
  await act(async () => root.render(<RiderTrackingCard {...props} />));
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('RiderTrackingCard', () => {
  it('renders a Borzo-host tracking link', async () => {
    await render({ order: order({ riderTrackingUrl: 'https://borzo.in/track/bz1' }) });
    const link = host.querySelector<HTMLAnchorElement>('a[href="https://borzo.in/track/bz1"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain('Live GPS Tracking');
  });

  it('falls back to a raw nested delivery.trackingUrl', async () => {
    await render({
      order: order({ delivery: { trackingUrl: 'https://shadowfax.in/track/sf1' } }),
    });
    expect(host.querySelector('a[href="https://shadowfax.in/track/sf1"]')).not.toBeNull();
  });

  it('never renders a non-allowlisted tracking URL as a link', async () => {
    await render({ order: order({ riderTrackingUrl: 'https://evil.example/track' }) });
    expect(host.querySelector('a')).toBeNull();
    expect(host.textContent).not.toContain('Live GPS Tracking');
  });

  it('renders tracking without a rider phone (phone gate removed)', async () => {
    await render({
      order: order({ riderName: 'Vikram', riderTrackingUrl: 'https://porter.in/t/1' }),
      riderAssigned: true,
    });
    expect(host.querySelector('a[href="https://porter.in/t/1"]')).not.toBeNull();
    expect(host.querySelector('a[href^="tel:"]')).toBeNull();
  });

  it('hides a stale rider name/phone when no rider is actually assigned', async () => {
    await render({
      order: order({ riderName: 'Ghost Rider', riderPhone: '+91 90000 00000' }),
    });
    expect(host.textContent).not.toContain('Ghost Rider');
    expect(host.textContent).not.toContain('Call Courier');
    expect(host.querySelector('a[href^="tel:"]')).toBeNull();
  });

  it('shows the call box for a really assigned rider', async () => {
    await render({
      order: order({ riderName: 'Vikram', riderPhone: '+91 90000 00001' }),
      riderAssigned: true,
    });
    expect(host.textContent).toContain('Vikram');
    expect(host.querySelector('a[href="tel:+91 90000 00001"]')).not.toBeNull();
  });
});
