/**
 * PorterDispatchCard read-only role: no write controls render at all for roles
 * the server /dispatch/* routes refuse.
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

const baseOrder = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'ord_ro',
    customerName: 'Asha',
    customerPhone: '+91 98765 43210',
    branchId: 'b1',
    items: [],
    subtotal: 100,
    total: 120,
    orderType: 'delivery',
    status: 'ready',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    ...overrides,
  }) as unknown as Order;

const props = (order: Order, overrides: Record<string, unknown> = {}) => ({
  order,
  quote: { serviceable: true, estimatedFare: 77, expiresAt: Date.now() + 60_000, winner: 'borzo' },
  onFetchQuote: vi.fn(),
  onDispatchPorter: vi.fn(),
  onOpenAssignModal: vi.fn(),
  onCancelPorter: vi.fn(),
  onRebookPorter: vi.fn(),
  onRebookOverdue: vi.fn(),
  onPastePorter: vi.fn(),
  onConfirmDashboardCancel: vi.fn(),
  readOnly: true,
  ...overrides,
}) as unknown as React.ComponentProps<typeof PorterDispatchCard>;

async function renderCard(p: React.ComponentProps<typeof PorterDispatchCard>) {
  await act(async () => root.render(<PorterDispatchCard {...p} />));
}

const buttonByText = (text: string) =>
  [...host.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(text));

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('PorterDispatchCard read-only role', () => {
  it('hides booking, assign and cancel controls and shows a read-only note', async () => {
    await renderCard(props(baseOrder()));

    expect(host.querySelector('[role="note"]')?.textContent).toContain('Read-only');
    expect(buttonByText('Call Borzo')).toBeUndefined();
    expect(buttonByText('Cancel')).toBeUndefined();
    expect(buttonByText('In-House')).toBeUndefined();
  });

  it('hides rebook and dashboard-cancel confirmation controls in read-only mode', async () => {
    await renderCard(
      props(
        baseOrder({ needsRebook: true, deliveryStatus: 'rider_cancelled' }),
      ),
    );
    expect(host.textContent).toContain('Courier Cancelled');
    expect(buttonByText('1-Click Rebook')).toBeUndefined();
    expect(buttonByText('Switch to In-House')).toBeUndefined();

    await renderCard(
      props(
        baseOrder({
          status: 'cancelled',
          dispatchPendingCancel: {
            state: 'manual_required',
            provider: 'borzo',
            providerOrderId: 'bz_9',
          },
        }),
      ),
    );
    expect(host.textContent).toContain('Courier not confirmed cancelled');
    expect(buttonByText('Confirm dashboard cancellation')).toBeUndefined();
  });

  it('keeps the dispatch action when readOnly is false', async () => {
    await renderCard(props(baseOrder(), { readOnly: false }));
    expect(buttonByText('Call Borzo (₹77)')).not.toBeUndefined();
  });
});
