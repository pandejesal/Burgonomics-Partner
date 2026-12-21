/**
 * KDS read-only role gating: support and regional_manager can READ the
 * makeline (route policy), but the server refuses their order-status writes.
 * The card must not offer accept/preparing/ready actions to them; it shows a
 * truthful read-only note instead. Write-capable roles keep the bump bar.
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
    id: 'ord_ro_1',
    orderType: 'delivery',
    status: 'pending',
    customerName: 'Asha',
    createdAt: new Date(Date.now() - 60_000),
    items: [{ itemId: 'i1', name: 'Fries', quantity: 1, price: 99 }],
    ...overrides,
  } as unknown as Order;
}

function renderCard(
  order: Order,
  canWrite: boolean,
  checkedItems: Record<string, boolean> = {},
) {
  const onBumpOrder = vi.fn();
  act(() => {
    root.render(
      <KDSOrderCard
        order={order}
        checkedItems={checkedItems}
        onToggleItemCheck={() => {}}
        onBumpOrder={onBumpOrder}
        canWrite={canWrite}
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

function readOnlyNote(): Element | null {
  return host.querySelector('[role="note"]');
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

describe('KDSOrderCard read-only role gating', () => {
  it('hides the accept action and shows a truthful note for a read-only role', () => {
    renderCard(makeOrder({ status: 'pending' }), false);

    expect(bumpButton()).toBeUndefined();
    expect(host.textContent).not.toContain('Accept KOT');
    expect(readOnlyNote()?.textContent).toContain(
      'Read-only: this role can view the KOT but cannot change its status',
    );
  });

  it('hides the ready action for a read-only role even with every line checked', () => {
    renderCard(makeOrder({ status: 'preparing' }), false, {
      'ord_ro_1::0': true,
    });

    expect(bumpButton()).toBeUndefined();
    expect(host.textContent).not.toContain('Mark Food Ready');
  });

  it('keeps the bump bar and drops the note for a write-capable role', () => {
    renderCard(makeOrder({ status: 'pending' }), true);

    expect(bumpButton()?.textContent).toContain('Accept KOT (Start Prep)');
    expect(readOnlyNote()).toBeNull();
  });

  it('never invokes onBumpOrder for a read-only role', () => {
    const { onBumpOrder } = renderCard(makeOrder({ status: 'pending' }), false);

    for (const button of host.querySelectorAll('button')) {
      act(() => button.click());
    }
    expect(onBumpOrder).not.toHaveBeenCalled();
  });
});
