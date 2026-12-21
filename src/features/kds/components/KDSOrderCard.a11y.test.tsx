import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { KDSOrderCard } from './KDSOrderCard';
import type { Order } from '@/types';

const baseOrder = {
  id: 'ord_ck_1042',
  orderType: 'delivery',
  status: 'preparing',
  customerName: 'Test Kitchen',
  createdAt: new Date(Date.now() - 60_000),
  items: [
    {
      itemId: 'itm_burger',
      name: 'Classic Burger',
      quantity: 2,
      price: 150,
      modifiers: ['Extra Cheese', 'No Onion'],
      specialInstructions: 'no onion',
    },
  ],
} as unknown as Order;

/**
 * Lane 2 (also): the item checkbox name was `2x Name[(done)]` — modifiers and
 * the item note were dropped while `aria-label` overrode the visible content,
 * and the done state duplicated `aria-checked`.
 */
describe('KDSOrderCard item checkbox accessible name', () => {
  const render = (checked: boolean) =>
    renderToStaticMarkup(
      <KDSOrderCard
        order={baseOrder}
        checkedItems={checked ? { 'ord_ck_1042::0': true } : {}}
        onToggleItemCheck={() => {}}
        onBumpOrder={() => {}}
        canWrite
      />
    );

  it('names quantity, modifiers and the item note', () => {
    const html = render(false);
    expect(html).toContain('2x Classic Burger');
    expect(html).toContain('Extra Cheese');
    expect(html).toContain('note: no onion');
  });

  it('does not append a (done) suffix — aria-checked carries the state', () => {
    expect(render(false)).not.toContain('(done)');
    expect(render(true)).not.toContain('(done)');
  });

  it('keeps the note in the name even after the line is ticked', () => {
    expect(render(true)).toContain('note: no onion');
  });
});

/**
 * Review fix: the checklist-gated bump was a native `disabled` button with a
 * `title` reason — unreachable by keyboard/AT, so the reason could never be
 * read. It is now `aria-disabled` with a guarded no-op press, and the reason
 * is a visible element referenced by `aria-describedby`.
 */
describe('KDSOrderCard gated bump stays focusable with a described reason', () => {
  const gatedOrder = {
    ...baseOrder,
    items: [
      { itemId: 'itm_a', name: 'Item A', quantity: 1, price: 100 },
      { itemId: 'itm_b', name: 'Item B', quantity: 1, price: 100 },
    ],
  } as unknown as Order;

  const renderGated = () =>
    renderToStaticMarkup(
      <KDSOrderCard
        order={gatedOrder}
        checkedItems={{}}
        onToggleItemCheck={() => {}}
        onBumpOrder={() => {}}
        canWrite
      />
    );

  it('is not natively disabled when the checklist is incomplete', () => {
    // Native `disabled` removes the button from the tab order; `aria-disabled`
    // (matched separately below) keeps it focusable. The regex pins the real
    // attribute without matching the `aria-disabled` substring.
    expect(renderGated()).not.toMatch(/ disabled(=|\s|>|\/)/);
  });

  it('exposes aria-disabled with the reason linked by aria-describedby', () => {
    const html = renderGated();
    expect(html).toContain('aria-disabled="true"');
    const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toContain(`id="${describedBy}"`);
    expect(html).toContain('Check every item line before marking ready');
  });

  it('drops the gate entirely once every line is ticked', () => {
    const html = renderToStaticMarkup(
      <KDSOrderCard
        order={gatedOrder}
        checkedItems={{ 'ord_ck_1042::0': true, 'ord_ck_1042::1': true }}
        onToggleItemCheck={() => {}}
        onBumpOrder={() => {}}
        canWrite
      />
    );
    expect(html).not.toContain('aria-describedby');
    expect(html).not.toContain('Check every item line before marking ready');
  });
});
