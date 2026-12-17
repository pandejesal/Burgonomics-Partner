/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Branch } from '@/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  branches: [] as Branch[],
  role: 'brand_owner' as string,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', role: state.role, name: 'Op', branchIds: [] },
  }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: state.branches,
    isLoading: false,
    createBranch: { mutateAsync: vi.fn(), isPending: false },
    activateStore: { mutateAsync: vi.fn(), isPending: false },
    updateBranchSettings: { mutateAsync: vi.fn(), isPending: false },
    toggleBranchStatus: { mutateAsync: vi.fn(), isPending: false },
  }),
}));

vi.mock('@/features/stores/services/storeOperatingStatus', () => ({
  applyStaffStoreStatus: vi.fn(),
  splitOperatingStatusChange: () => ({ branchSettings: {}, gate: null }),
  annotateBranchSaveError: (e: unknown) => e,
}));
vi.mock('@/features/branches/components/BranchConfigModal', () => ({ BranchConfigModal: () => null }));
vi.mock('@/components/stores/BranchSettingsModal', () => ({ BranchSettingsModal: () => null }));
vi.mock('@/components/stores/FranchiseLeadsPipeline', () => ({ FranchiseLeadsPipeline: () => null }));
vi.mock('@/utils/branchSecrets', () => ({
  canReadBranchSecrets: () => false,
  readAllBranchSecrets: async () => ({}),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { BranchesPage } from './BranchesPage';

const branch = (over: Partial<Branch>): Branch =>
  ({
    id: 'b1',
    name: 'Alpha Outlet',
    city: 'Pune',
    address: '1 Main Rd',
    phone: '9999999999',
    active: true,
    status: 'active',
    coordinates: { lat: 18.5, lng: 73.8 },
    ...over,
  }) as Branch;

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(
      <MemoryRouter>
        <BranchesPage />
      </MemoryRouter>
    );
  });
}
function clickByTextIncludes(text: string) {
  const btn = [...container.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(text)
  );
  if (!btn) throw new Error(`button not found: ${text}`);
  act(() => {
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

beforeEach(() => {
  state.role = 'brand_owner';
  state.branches = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('BranchesPage store list edge cases', () => {
  it('staff-closed outlet is not counted/listed as Active Live, busy+legacy still are', () => {
    state.branches = [
      branch({ id: 'closed', name: 'Closed Outlet', storeStatusOverride: true }),
      branch({ id: 'busy', name: 'Busy Outlet', acceptingOrdersStatus: 'busy' }),
      branch({ id: 'legacy', name: 'Legacy Outlet', status: undefined }),
    ];
    render();
    expect(container.textContent).toContain('Active Live Outlets (2)');
    expect(container.textContent).not.toContain('Active Live Outlets (3)');
    clickByTextIncludes('Active Live Outlets');
    expect(container.textContent).not.toContain('Closed Outlet');
    expect(container.textContent).toContain('Busy Outlet');
    expect(container.textContent).toContain('Legacy Outlet');
  });

  it('filter-empty (outlets exist) offers Show all branches, not the add-branch instruction', () => {
    state.branches = [branch({ id: 'live', name: 'Only Live Outlet' })];
    render();
    clickByTextIncludes('Coming Soon');
    expect(container.textContent).toContain('No branches match this filter');
    expect(container.textContent).not.toContain('No branches yet');
    clickByTextIncludes('Show all branches');
    expect(container.textContent).toContain('Only Live Outlet');
  });

  it('coming-soon outlet shows honest "Launch push unavailable", never a dead Broadcast button', () => {
    state.branches = [branch({ id: 'soon', name: 'Soon Outlet', status: 'coming_soon' })];
    render();
    clickByTextIncludes('Coming Soon');
    expect(container.textContent).toContain('Soon Outlet');
    expect(container.textContent).toContain('Launch push unavailable');
    // The old Broadcast button fanned out to upcoming_<branchId>, which the
    // server rejects and no customer subscribes to. It must not reappear.
    const buttons = [...container.querySelectorAll('button')].map((b) => b.textContent ?? '');
    expect(buttons.some((t) => /broadcast/i.test(t))).toBe(false);
  });

  it('empty list for a non-creator role has no impossible Add instruction, announced as status', () => {
    state.role = 'support';
    state.branches = [];
    render();
    expect(container.textContent).toContain('No branches yet');
    expect(container.textContent).toContain('No outlets are available for your role yet.');
    expect(container.textContent).not.toContain('Add New Branch');
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });
});
