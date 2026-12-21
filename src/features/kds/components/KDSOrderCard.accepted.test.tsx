/**
 * A paid online order reaches the KDS as the server's CONFIRMED status, which
 * orderContract normalizes to `accepted`. That is the just-placed alias for
 * `pending` (OrderStatusStepper documents the same mapping) — the kitchen has
 * not started prep. The card must offer Accept/Start Prep and bump to
 * `preparing`, not offer "Mark Food Ready" and jump straight to ready.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';
import { KDSOrderCard } from './KDSOrderCard';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

function makeOrder(overrides: Record<string, unknown> = {}): Order {
  return {
    id: 'ord_accepted_1',
    orderType: 'delivery',
    status: 'accepted',
    customerName: 'Asha',
    createdAt: new Date(Date.now() - 60_000),
    items: [{ itemId: 'i1', name: 'Fries', quantity: 1, price: 99 }],
    ...overrides,
  } as unknown as Order;
}

function renderCard(order: Order, checkedItems: Record<string, boolean> = {}) {
  const onBumpOrder = vi.fn();
  act(() => {
    root.render(
      <KDSOrderCard
        order={order}
        checkedItems={checkedItems}
        onToggleItemCheck={() => {}}
        onBumpOrder={onBumpOrder}
        canWrite
      />,
    );
  });
  return { onBumpOrder };
}

function bumpButton(): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((b) =>
    b.className.includes('min-h-[56px]'),
  );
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

describe('KDSOrderCard accepted alias', () => {
  it('treats accepted as a NEW ticket: Accept/Start Prep bumps to preparing', () => {
    const { onBumpOrder } = renderCard(makeOrder({ status: 'accepted' }));

    const button = bumpButton();
    expect(button?.textContent).toContain('Accept KOT (Start Prep)');
    expect(host.textContent).not.toContain('Mark Food Ready / Packed');

    act(() => button!.click());
    expect(onBumpOrder).toHaveBeenCalledWith('ord_accepted_1', 'preparing');
  });

  it('keeps preparing on the ready step once every line is checked', () => {
    const { onBumpOrder } = renderCard(makeOrder({ status: 'preparing' }), {
      'ord_accepted_1::0': true,
    });

    const button = bumpButton();
    expect(button?.textContent).toContain('Mark Food Ready / Packed');

    act(() => button!.click());
    expect(onBumpOrder).toHaveBeenCalledWith('ord_accepted_1', 'ready');
  });

  it('still gates the ready step on the item checklist', () => {
    renderCard(makeOrder({ status: 'preparing' }), {});

    expect(bumpButton()?.textContent).toContain('Check All Items to Mark Ready');
  });
});
