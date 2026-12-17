/**
 * PorterDispatchCard delivery-UI truth defects:
 * - tracking was read from a field normalization drops, allowlisted only
 *   porter.in, and hid inside the rider-phone block;
 * - the rider box trusted a bare riderName instead of rider evidence;
 * - an expired quote stayed bookable, and a failed first fetch had no retry.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';
import { PorterDispatchCard } from './PorterDispatchCard';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

function baseOrder(overrides: Record<string, unknown> = {}): Order {
  return {
    id: 'ord_1',
    customerName: 'Asha',
    customerPhone: '+91 98765 43210',
    branchId: 'b1',
    items: [],
    subtotal: 100,
    tax: 5,
    deliveryFee: 20,
    total: 125,
    orderType: 'delivery',
    status: 'ready',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    createdAt: {} as any,
    updatedAt: {} as any,
    ...overrides,
  } as unknown as Order;
}

function cardProps(
  overrides: Partial<React.ComponentProps<typeof PorterDispatchCard>> = {},
): React.ComponentProps<typeof PorterDispatchCard> {
  return {
    order: baseOrder(),
    onFetchQuote: vi.fn(),
    onDispatchPorter: vi.fn(),
    onOpenAssignModal: vi.fn(),
    onCancelPorter: vi.fn(),
    ...overrides,
  };
}

async function renderCard(props: React.ComponentProps<typeof PorterDispatchCard>) {
  await act(async () => root.render(<PorterDispatchCard {...props} />));
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe('PorterDispatchCard quote expiry', () => {
  it('warns and disables booking on an expired quote, and refresh re-fetches', async () => {
    const props = cardProps({
      quote: { serviceable: true, estimatedFare: 77, expiresAt: Date.now() - 1_000, winner: 'borzo' },
    });
    await renderCard(props);

    expect(host.textContent).toContain('Quote expired');
    expect(host.textContent).toContain('This courier quote has expired');
    expect(buttonByText('Quote Expired')?.disabled).toBe(true);

    const refresh = buttonByText('Refresh quote');
    expect(refresh).not.toBeUndefined();
    await act(async () => refresh!.click());
    expect(props.onFetchQuote).toHaveBeenCalledTimes(2); // mount + explicit refresh
  });

  it('disables dispatch with NO quote at all — never books blind', async () => {
    const props = cardProps(); // quote never fetched/arrived
    await renderCard(props);

    const btn = buttonByText('No Live Quote');
    expect(btn).not.toBeUndefined();
    expect(btn?.disabled).toBe(true);
  });

  it('disables dispatch when the quote carries no numeric fare', async () => {
    const props = cardProps({
      quote: { serviceable: true, expiresAt: Date.now() + 60_000, winner: 'borzo' } as never,
    });
    await renderCard(props);

    expect(buttonByText('No Live Quote')?.disabled).toBe(true);
  });

  it('keeps a live quote bookable', async () => {
    const props = cardProps({
      quote: { serviceable: true, estimatedFare: 77, expiresAt: Date.now() + 60_000, winner: 'borzo' },
    });
    await renderCard(props);

    expect(host.textContent).not.toContain('This courier quote has expired');
    expect(buttonByText('Call Borzo (₹77)')?.disabled).toBe(false);
  });

  it('offers a refresh action after a failed first fetch', async () => {
    const props = cardProps(); // no quote arrived
    await renderCard(props);

    expect(host.textContent).toContain('Quote unavailable');
    const refresh = buttonByText('Refresh quote');
    expect(refresh).not.toBeUndefined();

    await act(async () => refresh!.click());
    expect(props.onFetchQuote).toHaveBeenCalledTimes(2);
  });

  it('re-runs the fetch when drop coordinates become ready', async () => {
    const props = cardProps();
    await renderCard(props);
    expect(props.onFetchQuote).toHaveBeenCalledTimes(1);

    const withCoords = {
      ...props.order,
      deliveryAddress: { full: '12 MG Road', lat: 12.9, lng: 77.6 },
    } as Order;
    await renderCard({ ...props, order: withCoords });
    expect(props.onFetchQuote).toHaveBeenCalledTimes(2);
  });
});

describe('PorterDispatchCard rider & tracking truth', () => {
  it('renders tracking without a rider phone', async () => {
    const props = cardProps({
      order: baseOrder({
        riderName: 'Vikram',
        dispatchProvider: 'borzo',
        borzoOrderId: 'BZ-1',
        deliveryStatus: 'driver_allocated',
        riderTrackingUrl: 'https://borzo.in/track/1',
      }),
    });
    await renderCard(props);

    expect(host.querySelector('a[href="https://borzo.in/track/1"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Call Courier');
  });

  it('hides the rider box for a stale rider name with no booking evidence', async () => {
    const props = cardProps({
      order: baseOrder({
        riderName: 'Ghost Rider',
        riderPhone: '+91 90000 00000',
        status: 'out_for_delivery',
      }),
    });
    await renderCard(props);

    expect(host.textContent).not.toContain('Ghost Rider');
    expect(host.textContent).not.toContain('Call Courier');
  });

  it('does not link a non-allowlisted tracking URL', async () => {
    const props = cardProps({
      order: baseOrder({ riderTrackingUrl: 'https://evil.example/track' }),
    });
    await renderCard(props);

    expect(host.querySelector('a[href="https://evil.example/track"]')).toBeNull();
    expect(host.textContent).not.toContain('Live GPS Tracking');
  });
});
