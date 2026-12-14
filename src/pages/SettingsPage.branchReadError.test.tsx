/** @vitest-environment jsdom */
/**
 * A failed outlet read on Settings must not render as "NO OUTLET" with the
 * operating control defaulted to CLOSED. It shows an unavailable panel with
 * Retry; the successful-empty behaviour is unchanged.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  branches: [] as Array<Record<string, unknown>>,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: {
      id: 'usr_store_op',
      name: 'Chef Mario',
      role: 'branch_owner',
      email: 'mario.partner@burgonomics.test',
      branchIds: ['branch_flagship_01'],
    },
    signOut: vi.fn(),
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
    updateBranchSettings: {
      mutateAsync: vi.fn().mockResolvedValue({}),
      isPending: false,
    },
  }),
}));

vi.mock('@/components/admin/DevDiagnosticsModal', () => ({
  DevDiagnosticsModal: () => null,
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  },
}));

import { SettingsPage } from './SettingsPage';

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

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

async function renderSettings() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    );
  });
}

describe('SettingsPage outlet read failure', () => {
  it('shows unavailable + Retry instead of NO OUTLET / closed, and Retry refetches', async () => {
    state.isError = true;
    state.error = new Error('branches read failed');
    await renderSettings();

    const text = container.textContent ?? '';
    expect(text).toContain('Outlet list unavailable');
    expect(text).toContain('branches read failed');
    expect(text).not.toContain('NO OUTLET');
    expect(text).not.toContain('Store Closed');

    const retry = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Retry')
    );
    expect(retry).toBeDefined();
    await act(async () => {
      retry!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing successful-empty behaviour (operating control with no outlet)', async () => {
    state.isError = false;
    state.branches = [];
    await renderSettings();

    const text = container.textContent ?? '';
    expect(text).not.toContain('Outlet list unavailable');
    expect(text).toContain('NO OUTLET');
  });
});
