/** @vitest-environment jsdom */
/**
 * The header outlet switcher must not collapse to a normal "All Outlets"
 * button with empty city/outlet lists when the branch read fails. It says the
 * list is unavailable and the button retries the read.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  branches: [] as Array<{ id: string; name: string; city: string }>,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: 'brand_owner', branchIds: [] } }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({
    selectedCity: 'all',
    setSelectedCity: vi.fn(),
    selectedBranchId: null,
    setSelectedBranchId: vi.fn(),
  }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: state.branches,
    isError: state.isError,
    error: state.error,
    refetch: state.refetch,
    isFetching: false,
  }),
}));

import { BranchSwitcher } from './BranchSwitcher';

let container: HTMLDivElement;
let root: Root;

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

function renderSwitcher() {
  act(() => {
    root.render(<BranchSwitcher />);
  });
}

describe('header BranchSwitcher outlet read failure', () => {
  it('shows Outlets unavailable and retries instead of an empty All Outlets menu', () => {
    state.isError = true;
    state.error = new Error('branches offline');
    renderSwitcher();

    const text = container.textContent ?? '';
    expect(text).toContain('Outlets unavailable');
    expect(text).not.toContain('All Outlets');

    const retry = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Outlets unavailable')
    );
    expect(retry).toBeDefined();
    act(() => {
      retry!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });

  it('renders the normal switcher when the read succeeds', () => {
    state.branches = [{ id: 'b1', name: 'Alpha Outlet', city: 'Pune' }];
    renderSwitcher();
    expect(container.textContent).toContain('All Outlets');
    expect(container.textContent).not.toContain('Outlets unavailable');
  });
});
