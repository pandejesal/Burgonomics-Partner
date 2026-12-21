/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KDSOrderCard } from './KDSOrderCard';
import type { Order } from '@/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const overdueOrder = {
  id: 'ord_sla_9',
  orderType: 'delivery',
  status: 'pending',
  customerName: 'SLA Test',
  createdAt: new Date(Date.now() - 11 * 60_000),
  items: [{ itemId: 'i1', name: 'Fries', quantity: 1, price: 99 }],
} as unknown as Order;

let container: HTMLDivElement;
let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

/**
 * Lane 2 (2): `KDSOrderCard` never passed `onSlaBreach` — the breach died at
 * the badge. The card must forward it with its order id.
 */
describe('KDSOrderCard forwards the SLA breach', () => {
  it('calls onSlaBreach once with the order id when the timer is overdue', async () => {
    const onSlaBreach = vi.fn();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <KDSOrderCard
          order={overdueOrder}
          checkedItems={{}}
          onToggleItemCheck={() => {}}
          onBumpOrder={() => {}}
          canWrite
          onSlaBreach={onSlaBreach}
        />
      );
    });
    expect(onSlaBreach).toHaveBeenCalledTimes(1);
    expect(onSlaBreach).toHaveBeenCalledWith('ord_sla_9');
  });

  it('stays silent when the timer is still fresh', async () => {
    const onSlaBreach = vi.fn();
    const fresh = { ...overdueOrder, createdAt: new Date(Date.now() - 60_000) } as unknown as Order;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <KDSOrderCard
          order={fresh}
          checkedItems={{}}
          onToggleItemCheck={() => {}}
          onBumpOrder={() => {}}
          canWrite
          onSlaBreach={onSlaBreach}
        />
      );
    });
    expect(onSlaBreach).not.toHaveBeenCalled();
  });
});
