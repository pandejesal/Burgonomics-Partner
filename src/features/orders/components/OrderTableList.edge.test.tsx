/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { Order } from '@/types';

vi.mock('@/utils/analyticsMath', () => ({
  orderPaymentChannel: (o: { paymentMethod?: string }) => o.paymentMethod || 'online',
}));

import { OrderTableList } from './OrderTableList';

const order = (over: Partial<Order> = {}): Order =>
  ({
    id: 'ord_edge_1',
    customerName: 'Fixture Customer',
    customerPhone: '+910000000000',
    orderType: 'delivery',
    status: 'preparing',
    paymentStatus: 'completed',
    paymentMethod: 'cod',
    createdAt: new Date('2026-11-03T21:30:00+05:30'),
    items: [{ name: 'Jr. Hero Burger', quantity: 2, price: 129 }],
    total: 258,
    ...over,
  }) as unknown as Order;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(orders: Order[]) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <OrderTableList orders={orders} onPrintKot={() => {}} />
      </MemoryRouter>,
    );
  });
  await act(async () => {});
}

const titles = () =>
  Array.from(container.querySelectorAll('[title]')).map((el) => el.getAttribute('title') ?? '');

describe('OrderTableList edge cases', () => {
  it('never renders "Invalid Date" for a malformed timestamp', async () => {
    await render([
      order({ id: 'ord_bad', createdAt: 'not-a-date' as unknown as Order['createdAt'] }),
    ]);
    expect(container.textContent).not.toContain('Invalid Date');
    expect(container.textContent).toContain('Time not recorded');
    expect(container.textContent).not.toContain('Just now');
  });

  it('renders an absent timestamp as "Time not recorded", never "Just now"', async () => {
    await render([
      order({ id: 'ord_undated', createdAt: undefined as unknown as Order['createdAt'] }),
    ]);
    expect(container.textContent).toContain('Time not recorded');
    expect(container.textContent).not.toContain('Just now');
  });

  it('renders a serialized Firestore timestamp ({seconds,nanoseconds}) as its real IST time', async () => {
    const date = new Date('2026-11-03T21:30:00+05:30');
    const serialized = {
      seconds: Math.floor(date.getTime() / 1000),
      nanoseconds: 0,
    };
    await render([order({ createdAt: serialized as unknown as Order['createdAt'] })]);
    expect(container.textContent).not.toContain('Invalid Date');
    expect(container.textContent).toContain('21:30');
  });

  it('renders a UTC instant in IST independent of the device timezone', async () => {
    // 20:00Z is 01:30 IST the next day; a device-timezone formatter would show
    // 20:00 (UTC) or 12:00 (US Pacific) for the same ticket.
    await render([
      order({ id: 'ord_ist', createdAt: '2026-10-30T20:00:00.000Z' as unknown as Order['createdAt'] }),
    ]);
    expect(container.textContent).toContain('01:30');
    expect(container.textContent).not.toContain('20:00');
  });

  it('exposes the full value behind truncated customer and item text via title', async () => {
    const longName = 'Aarav Sebastian Christopher Venkataraman Pillai';
    const longItem = 'Double Smash Cheese Chilli Garlic Butter Brioche Burger Deluxe';
    await render([
      order({
        customerName: longName,
        items: [
          {
            name: longItem,
            quantity: 3,
            price: 299,
            itemId: 'item_long_1',
            petpoojaItemId: 'pp_long_1',
          },
        ],
      }),
    ]);
    const all = titles();
    // Table cell and phone card both truncate; both must carry the full text.
    expect(all.filter((t) => t === longName).length).toBeGreaterThanOrEqual(2);
    expect(all.some((t) => t === `3x ${longItem}`)).toBe(true);
  });
});
