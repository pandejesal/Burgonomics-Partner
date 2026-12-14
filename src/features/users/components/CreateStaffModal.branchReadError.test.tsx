/** @vitest-environment jsdom */
/**
 * The staff-invite outlet selector must not render a failed outlet read as an
 * empty list. It shows a disabled selector + Retry; a successful list still
 * renders the normal options.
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

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: state.branches,
    isError: state.isError,
    error: state.error,
    refetch: state.refetch,
    isFetching: false,
  }),
}));

import { CreateStaffModal } from './CreateStaffModal';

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

function renderModal() {
  act(() => {
    root.render(
      <CreateStaffModal
        isOpen
        onClose={vi.fn()}
        onInvite={vi.fn().mockResolvedValue(undefined)}
      />
    );
  });
}

describe('CreateStaffModal outlet read failure', () => {
  it('shows the outlet selector as unavailable with Retry, not as an empty list', () => {
    state.isError = true;
    state.error = new Error('branches offline');
    renderModal();

    const select = container.querySelector('select[aria-label="Assigned store outlet unavailable"]');
    expect(select).not.toBeNull();
    expect((select as HTMLSelectElement).disabled).toBe(true);
    const text = container.textContent ?? '';
    expect(text).toContain('Outlets unavailable');
    expect(text).toContain('not an empty outlet list');
    expect(text).toContain('branches offline');

    const retry = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Retry')
    );
    expect(retry).toBeDefined();
    act(() => {
      retry!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });

  it('renders the normal outlet options when the read succeeds', () => {
    state.branches = [{ id: 'br_test', name: 'Test Outlet', city: 'Surat' }];
    renderModal();

    const select = [...container.querySelectorAll('select')].find((candidate) =>
      [...(candidate as HTMLSelectElement).options].some((option) => option.value === 'br_test')
    ) as HTMLSelectElement;
    expect(select).toBeDefined();
    expect(select.disabled).toBe(false);
    expect(select.textContent).toContain('Test Outlet (Surat)');
    expect(container.textContent).not.toContain('Outlets unavailable');
  });
});
