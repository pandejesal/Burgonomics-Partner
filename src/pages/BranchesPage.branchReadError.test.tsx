/** @vitest-environment jsdom */
/**
 * A failed outlet read must render as an ERROR with Retry on the branch page,
 * not as "No branches yet" plus an Add-New-Branch invitation (which invites
 * creating a duplicate outlet). A successful empty read keeps the empty state.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Branch } from '@/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  branches: [] as Branch[],
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', role: 'brand_owner', name: 'Op', branchIds: [] },
  }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: state.branches,
    isLoading: false,
    isFetching: false,
    isError: state.isError,
    error: state.error,
    refetch: state.refetch,
    createBranch: { mutateAsync: vi.fn(), isPending: false },
    broadcastLaunchAlert: { mutateAsync: vi.fn(), isPending: false },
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
vi.mock('@/components/stores/LaunchBroadcastModal', () => ({ LaunchBroadcastModal: () => null }));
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

beforeEach(() => {
  state.branches = [];
  state.isError = false;
  state.error = null;
  state.refetch = vi.fn();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('BranchesPage outlet read failure', () => {
  it('renders the error panel with Retry instead of the empty state and the add CTA', () => {
    state.isError = true;
    state.error = new Error('permission-denied: branches');
    render();

    const text = container.textContent ?? '';
    expect(text).toContain('Outlet list unavailable');
    expect(text).toContain('permission-denied: branches');
    expect(text).not.toContain('No branches yet');
    expect(text).not.toContain('Add New Branch');
    expect(text).not.toContain('Use the "Add New Branch" button');
    expect(
      [...container.querySelectorAll('button')].some((b) => b.textContent?.includes('Retry'))
    ).toBe(true);
  });

  it('keeps the successful empty state (and the add CTA) when the read succeeds empty', () => {
    state.isError = false;
    state.branches = [];
    render();

    const text = container.textContent ?? '';
    expect(text).toContain('No branches yet');
    expect(text).toContain('Add New Branch');
    expect(text).not.toContain('Outlet list unavailable');
  });

  it('Retry calls refetch and the recovered list replaces the error panel', () => {
    state.isError = true;
    state.error = new Error('branches offline');
    state.refetch = vi.fn(() => {
      state.isError = false;
      state.error = null;
      state.branches = [branch({ id: 'b1', name: 'Recovered Outlet' })];
    });
    render();

    const retry = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Retry')
    );
    expect(retry).toBeDefined();
    act(() => {
      retry!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(state.refetch).toHaveBeenCalledTimes(1);

    // The query result is what re-renders the page; render the recovered state.
    render();
    expect(container.textContent).toContain('Recovered Outlet');
    expect(container.textContent).not.toContain('Outlet list unavailable');
  });
});
