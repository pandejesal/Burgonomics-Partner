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
      <button type="button" onClick={() => p.onSearchChange('9825112345')}>search-phone</button>
      <button type="button" onClick={() => p.onSearchChange('10293')}>search-code</button>
      <button type="button" onClick={() => p.onDateRangeChange('today')}>set-today</button>
      <span data-testid="query">{p.searchQuery}</span>
    </div>
  ),
  OrderTableList: (p: any) => (
    <div>
      <ul>{p.orders.map((o: any) => <li key={o.id}>{o.id}</li>)}</ul>
      <button type="button" onClick={p.onClearFilters}>Clear filters</button>
    </div>
  ),
  ManualOrderCreateModal: () => null,
  KOTPrintPreview: () => null,
}));

import { OrdersPage } from './OrdersPage';

let container: HTMLDivElement;
let root: Root;

function clickByText(text: string) {
  const btn = [...container.querySelectorAll('button')].find((b) => b.textContent === text);
  if (!btn) throw new Error(`button not found: ${text}`);
  act(() => { btn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

beforeEach(() => {
  state.orders = [
    { id: 'ord1', orderNumber: 10293, customerName: 'Aarav', customerPhone: '+91 98251-12345', orderType: 'delivery', status: 'pending' },
    { id: 'ord2', orderNumber: '10294', customerName: 'Pooja', customerPhone: '+91 99099 87654', orderType: 'takeaway', status: 'ready' },
  ];
  state.lastArgs = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<MemoryRouter><OrdersPage /></MemoryRouter>);
  });
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

describe('OrdersPage search robustness & clear-filters', () => {
  it('tolerates numeric order codes and finds formatted phones by digits', () => {
    clickByText('search-code'); // numeric orderNumber 10293 must not crash
    expect(container.textContent).toContain('ord1');
    expect(container.textContent).not.toContain('ord2');

    clickByText('search-phone'); // 9825112345 crosses "+91 98251-12345" formatting
    expect(container.textContent).toContain('ord1');
    expect(container.textContent).not.toContain('ord2');
  });

  it('clear-filters also resets the server date range', () => {
    clickByText('set-today');
    clickByText('search-phone');
    expect(state.lastArgs.dateRange).toBe('today');

    clickByText('Clear filters');
    expect(state.lastArgs.dateRange).toBe('all');
    expect(container.querySelector('[data-testid="query"]')?.textContent).toBe('');
    expect(container.textContent).toContain('ord1');
    expect(container.textContent).toContain('ord2');
  });
});
