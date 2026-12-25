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

vi.mock('@/utils/kdsAudio', () => ({ playKDSChime: vi.fn() }));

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

  it('does not auto-quote an order a courier already holds', async () => {
    // Quoting a dispatched order burns provider quota/rate limit for an order
    // that cannot be booked; nothing may be booked until it is rebooked.
    const props = cardProps({ order: baseOrder({ status: 'out_for_delivery' }) });
    await renderCard(props);
    expect(props.onFetchQuote).not.toHaveBeenCalled();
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

  it('retries the automatic fetch when the branch directory key changes', async () => {
    // The pickup pin may only exist on the branch record, which loads after
    // the card mounts. The retry key is that arrival signal.
    const props = cardProps({ quoteRetryKey: 'b1:' });
    await renderCard(props);
    expect(props.onFetchQuote).toHaveBeenCalledTimes(1);

    // Same key: a re-render must not loop the fetch.
    await renderCard({ ...props, quoteRetryKey: 'b1:' });
    expect(props.onFetchQuote).toHaveBeenCalledTimes(1);

    await renderCard({ ...props, quoteRetryKey: 'b1:12.91:77.61' });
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

describe('PorterDispatchCard in-house terminal assignment', () => {
  it('treats an in-house rider as the owner: no courier booking action is offered', async () => {
    const props = cardProps({
      order: baseOrder({
        dispatchType: 'manual_branch_terminal',
        deliveryStatus: 'dispatched',
        riderName: 'Ramesh',
        riderPhone: '+91 90000 11111',
      }),
    });
    await renderCard(props);

    expect(host.textContent).toContain('In-house rider assigned from this terminal');
    // The second-rider defect: a booking CTA over the branch's own rider.
    expect(buttonByText('Call Courier')).toBeUndefined();
    expect(buttonByText('No Live Quote')).toBeUndefined();
    expect(buttonByText('Cancel')).toBeUndefined();
  });

  it('treats the legacy manually_assigned shape the same way', async () => {
    const props = cardProps({
      order: baseOrder({ deliveryStatus: 'manually_assigned', riderName: 'Ramesh' }),
    });
    await renderCard(props);

    expect(host.textContent).toContain('In-house rider assigned from this terminal');
    expect(buttonByText('Call Courier')).toBeUndefined();
  });
});

describe('PorterDispatchCard unconfirmed courier cancellation', () => {
  it('keeps the confirm-cancel control on a cancelled order', async () => {
    const props = cardProps({
      order: baseOrder({
        status: 'cancelled',
        dispatchPendingCancel: {
          state: 'manual_required',
          provider: 'borzo',
          providerOrderId: 'bz_9',
          attempts: 3,
          staffActionRequired: 'Cancel booking bz_9 in the Borzo dashboard.',
        },
      }),
    });
    await renderCard(props);

    expect(host.textContent).toContain('Courier not confirmed cancelled');
    expect(buttonByText('Confirm dashboard cancellation')).not.toBeUndefined();
    // No replacement booking may be offered while the old rider may be live.
    expect(buttonByText('Call Borzo')).toBeUndefined();
  });
});

describe('PorterDispatchCard DR7 fare-confirm gate', () => {
  const fareGate = {
    provider: 'borzo' as const,
    quotedFare: 100,
    newFare: 130,
    delta: 30,
    threshold: 20,
  };
  // The exact state /dispatch/rebook runs in: the rider cancelled, so the
  // order is parked for a rebook.
  const rebookOrder = () =>
    baseOrder({ needsRebook: true, deliveryStatus: 'rider_cancelled' });

  it('shows the fare-confirm dialog for a rebook-origin gate and confirms it', async () => {
    const onConfirmFare = vi.fn();
    const props = cardProps({
      order: rebookOrder(),
      fareConfirm: fareGate,
      onRebookPorter: vi.fn(),
      onConfirmFare,
    });
    await renderCard(props);

    expect(host.textContent).toContain('Fare changed');
    expect(host.textContent).toContain('moved from ₹100 to ₹130');
    expect(host.textContent).toContain('confirm threshold ₹20');

    const confirm = buttonByText('Book at ₹130');
    expect(confirm).not.toBeUndefined();
    await act(async () => confirm!.click());
    expect(onConfirmFare).toHaveBeenCalledWith(props.order);
  });

  it('dismisses the rebook-origin gate without booking', async () => {
    const onDismissFareConfirm = vi.fn();
    const onConfirmFare = vi.fn();
    const props = cardProps({
      order: rebookOrder(),
      fareConfirm: fareGate,
      onRebookPorter: vi.fn(),
      onConfirmFare,
      onDismissFareConfirm,
    });
    await renderCard(props);

    await act(async () => buttonByText('Cancel')!.click());
    expect(onDismissFareConfirm).toHaveBeenCalledWith(props.order);
    expect(onConfirmFare).not.toHaveBeenCalled();
  });

  it('does not invent a ₹0 baseline when the gate carries no old fare', async () => {
    const props = cardProps({
      order: rebookOrder(),
      fareConfirm: { ...fareGate, quotedFare: null, delta: 0 },
      onRebookPorter: vi.fn(),
    });
    await renderCard(props);

    expect(host.textContent).toContain('No previous fare was recorded');
    expect(host.textContent).not.toContain('moved from');
    expect(buttonByText('Book at ₹130')).not.toBeUndefined();
  });

  it('stays hidden while a remote cancellation is unconfirmed', async () => {
    const props = cardProps({
      order: baseOrder({
        needsRebook: true,
        deliveryStatus: 'rider_cancelled',
        dispatchPendingCancel: {
          state: 'manual_required',
          provider: 'borzo',
          providerOrderId: 'bz_9',
          attempts: 3,
        },
      }),
      fareConfirm: fareGate,
      onRebookPorter: vi.fn(),
    });
    await renderCard(props);

    expect(host.textContent).toContain('Courier not confirmed cancelled');
    expect(host.textContent).not.toContain('Fare changed');
  });

  it('stays hidden on a manual-review order', async () => {
    const props = cardProps({
      order: baseOrder({ deliveryStatus: 'needs_review' }),
      fareConfirm: fareGate,
    });
    await renderCard(props);

    expect(host.textContent).toContain('Flagged for Manual Review');
    expect(host.textContent).not.toContain('Fare changed');
  });

  it('stays hidden when a live courier booking exists', async () => {
    const props = cardProps({
      order: baseOrder({
        deliveryStatus: 'driver_allocated',
        dispatchProvider: 'borzo',
        borzoOrderId: 'BZ-1',
      }),
      fareConfirm: fareGate,
    });
    await renderCard(props);

    expect(host.textContent).not.toContain('Fare changed');
  });

  it('still shows the gate when a rebook-parked order has a stale dispatched status', async () => {
    // The queue (isDispatchedDeliveryOrder) treats a rebook-parked order as
    // unassigned "however stale a riderName or out_for_delivery status
    // lingers" — the card must agree, or the rebook gate dead-ends.
    const props = cardProps({
      order: baseOrder({
        needsRebook: true,
        status: 'out_for_delivery',
        deliveryStatus: 'dispatched',
        dispatchProvider: 'borzo',
        borzoOrderId: 'BZ-OLD',
      }),
      fareConfirm: fareGate,
      onRebookPorter: vi.fn(),
    });
    await renderCard(props);

    expect(host.textContent).toContain('Fare changed');
    expect(buttonByText('Book at ₹130')).not.toBeUndefined();
  });
});

describe('PorterDispatchCard retired Porter wording & historical read-only display', () => {
  it('uses neutral manual booking copy instead of active Porter booking labels', async () => {
    const props = cardProps({
      manualLane: { instructions: 'Book externally and paste the tracking id.' },
    });
    await renderCard(props);

    expect(host.textContent).toContain('Manual Courier Booking');
    expect(host.textContent).toContain('Save Manual Booking');
    expect(host.textContent).not.toContain('Porter Manual Booking');
    expect(host.textContent).not.toContain('Save Porter Booking');
  });

  it('does not fall back to Porter when dispatchProvider is absent on an overdue order', async () => {
    const onRebookOverdue = vi.fn();
    const props = cardProps({
      order: baseOrder({
        dispatchOrderId: 'ORD-UNKNOWN-1',
        dispatchStatus: 'dispatched',
        deliveryStatus: 'dispatched',
        dispatchAcceptOverdue: true,
      }),
      onRebookOverdue,
    });
    await renderCard(props);

    expect(host.textContent).toContain('No rider accepted in 8 minutes');
    expect(host.textContent).not.toContain('Rebook via Porter');
    const bestBtn = buttonByText('Rebook best available');
    expect(bestBtn).not.toBeUndefined();
    await act(async () => bestBtn!.click());
    expect(onRebookOverdue).toHaveBeenCalledWith(props.order);
  });

  it('keeps read-only display for historical porterOrderId rows', async () => {
    const props = cardProps({
      order: baseOrder({
        porterOrderId: 'PRTR-HIST-1',
        dispatchProvider: 'porter',
        dispatchOrderId: 'PRTR-HIST-1',
        deliveryStatus: 'driver_allocated',
        riderName: 'Legacy Rider',
      }),
      readOnly: true,
    });
    await renderCard(props);

    expect(host.textContent).toContain('Porter Rider Allocated');
    expect(host.textContent).toContain('Legacy Rider');
  });
});
