/** @vitest-environment jsdom */
/**
 * W25-R3-07: a branch-scoped role cannot issue the store.id-only Delivery
 * alias read, so linked Delivery orders never reach this board. When the
 * resolved scope holds a verified link the page must say so instead of
 * presenting the direct rows as the complete order set.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  user: null as any,
  resolvedBranchIds: null as string[] | null,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: state.user }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    orders: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    windowCapped: false,
    aliasStoreDegraded: false,
    aliasStoreError: null,
    ordersDataScope: state.resolvedBranchIds
      ? { resolvedBranchIds: state.resolvedBranchIds }
      : null,
  }),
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
  OrderFiltersBar: () => null,
  OrderTableList: () => null,
  ManualOrderCreateModal: () => null,
  KOTPrintPreview: () => null,
}));

import { OrdersPage } from './OrdersPage';

let container: HTMLDivElement;
let root: Root;

function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter>
        <OrdersPage />
      </MemoryRouter>,
    );
  });
}

const NOTICE = 'Delivery-linked orders are not counted for this role';

beforeEach(() => {
  state.user = { id: 'u1', role: 'branch_owner', name: 'Op', branchIds: ['demo'] };
  state.resolvedBranchIds = null;
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe('OrdersPage — Delivery-linked exclusion caption', () => {
  it('tells a branch_owner on a linked outlet that Delivery orders are missing', () => {
    mount();
    expect(container.textContent).toContain(NOTICE);
  });

  it('stays silent for an unlinked outlet', () => {
    state.user = { ...state.user, branchIds: ['branch_surat_01'] };
    mount();
    expect(container.textContent).not.toContain(NOTICE);
  });

  it('stays silent for a brand reader that can issue the alias read', () => {
    state.user = { ...state.user, role: 'brand_owner', branchIds: ['demo'] };
    mount();
    expect(container.textContent).not.toContain(NOTICE);
  });

  it('prefers the resolved scope over session claims once the feed has answered', () => {
    // Session claims lag a registry grant: the resolved scope is the truth.
    state.resolvedBranchIds = ['demo'];
    state.user = { ...state.user, role: 'regional_manager', branchIds: ['branch_surat_01'] };
    mount();
    expect(container.textContent).toContain(NOTICE);
  });
});
