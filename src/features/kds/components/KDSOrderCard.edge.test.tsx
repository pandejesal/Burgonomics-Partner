import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { KDSOrderCard } from './KDSOrderCard';
import type { Order } from '@/types';

const makeOrder = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'ord_edge_1',
    orderType: 'delivery',
    status: 'preparing',
    customerName: 'Edge Tester',
    createdAt: new Date(Date.now() - 60_000),
    items: [{ itemId: 'i1', name: 'Fries', quantity: 1, price: 99 }],
    ...overrides,
  }) as unknown as Order;

const render = (order: Order, checkedItems: Record<string, boolean> = {}) =>
  renderToStaticMarkup(
    <KDSOrderCard
      order={order}
      checkedItems={checkedItems}
      onToggleItemCheck={() => {}}
      onBumpOrder={() => {}}
      canWrite
    />,
  );

describe('KDSOrderCard non-actionable statuses', () => {
  it.each(['out_for_delivery', 'delivered', 'cancelled', 'quarantine'])(
    'renders no empty nameless bump button for status %s',
    (status) => {
      const html = render(makeOrder({ status }));
      expect(html).not.toContain('min-h-[56px]');
      expect(html).not.toMatch(/<button[^>]*>\s*<\/button>/);
    },
  );

  it('still renders the labelled bump for an actionable status', () => {
    const html = render(makeOrder(), { 'ord_edge_1::0': true });
    expect(html).toContain('min-h-[56px]');
    expect(html).toContain('Mark Food Ready / Packed');
  });
});

describe('KDSOrderCard long unbroken text', () => {
  it('wraps unbroken item names and notes instead of clipping them', () => {
    const longToken = 'SupercalifragilisticexpialidociousNoSpacesAllergyNote';
    const html = render(
      makeOrder({
        specialInstructions: longToken,
        items: [
          {
            itemId: 'i1',
            name: longToken,
            quantity: 1,
            price: 99,
            specialInstructions: longToken,
          },
        ],
      }),
    );
    expect(html).toContain(longToken);
    // Order note, item name and item note must each opt into anywhere-wrapping.
    expect(html.match(/overflow-wrap:anywhere/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
