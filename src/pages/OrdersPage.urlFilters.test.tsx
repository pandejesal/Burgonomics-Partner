/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  orders: [] as any[],
  lastArgs: null as any,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: 'branch_owner', name: 'Op' } }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: (args: any) => {
    state.lastArgs = args;
    return {
      orders: state.orders,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      windowCapped: false,
      aliasStoreDegraded: false,
      aliasStoreError: null,
    };
  },
  aliasStoreDegradedNotice: () => null,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { bookPorterRider: vi.fn() },
}));

vi.mock('@/utils/exportCsv', () => ({ exportToCsv: vi.fn() }));

vi.mock('@/features/orders', () => ({
  OrderFiltersBar: (p: any) => (
    <div>
      <button type="button" onClick={() => p.onSearchChange('pooja')}>search-other</button>
      <span data-testid="query">{p.searchQuery}</span>
      <span data-testid="range">{p.dateRange}</span>
      <span data-testid="status">{p.statusFilter}</span>
    </div>
  ),
  OrderTableList: (p: any) => (
    <ul>{p.orders.map((o: any) => <li key={o.id}>{o.id}</li>)}</ul>
  ),
  ManualOrderCreateModal: () => null,
  KOTPrintPreview: () => null,
}));

import { OrdersPage } from './OrdersPage';

let container: HTMLDivElement;
let root: Root;

function mountAt(entry: string) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <OrdersPage />
      </MemoryRouter>,
    );
  });
}

beforeEach(() => {
  state.orders = [
    { id: 'ord1', orderNumber: 10293, customerName: 'Aarav', customerPhone: '+91 98251-12345', orderType: 'delivery', status: 'pending' },
    { id: 'ord2', orderNumber: '10294', customerName: 'Pooja', customerPhone: '+91 99099 87654', orderType: 'takeaway', status: 'ready' },
  ];
  state.lastArgs = null;
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

/**
 * Filters live in the URL so an order-detail round-trip (open + Android
 * BACK) restores them instead of resetting the board.
 */
describe('OrdersPage URL-backed filters', () => {
  it('restores range/status/search from the URL on mount', () => {
    mountAt('/orders?range=today&status=pending&q=aarav');
    expect(state.lastArgs.dateRange).toBe('today');
    expect(state.lastArgs.status).toBe('pending');
    expect(container.querySelector('[data-testid="query"]')?.textContent).toBe('aarav');
    expect(container.textContent).toContain('ord1');
    expect(container.textContent).not.toContain('ord2');
  });

  it('falls back to all for forged param values', () => {
    mountAt('/orders?range=bogus&status=nope');
    expect(state.lastArgs.dateRange).toBe('all');
    expect(state.lastArgs.status).toBe('all');
  });

  it('writes search changes back to the URL', () => {
    mountAt('/orders');
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent === 'search-other')!;
    act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(container.querySelector('[data-testid="query"]')?.textContent).toBe('pooja');
    expect(container.textContent).toContain('ord2');
    expect(container.textContent).not.toContain('ord1');
  });
});
