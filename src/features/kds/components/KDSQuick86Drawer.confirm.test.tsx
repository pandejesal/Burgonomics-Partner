/** @vitest-environment jsdom */
/**
 * W3-R3-F3 — the destructive 86 confirm must name the SAME outlet the drawer's
 * header names.
 *
 * Before the fix the header showed `branchName || writeBranchId || 'Session
 * outlet'` while the confirm showed `branchName ?? 'this outlet'`: on a board
 * with no row for the resolved branch (so `branchName` is null) the header said
 * the real outlet id and the confirm said only "this outlet" — staff could not
 * tell which outlet the kill switch was about to hit.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '@/types';

const h = vi.hoisted(() => ({
  mutate: vi.fn(),
  branchIds: [] as Array<string | null | undefined>,
}));

vi.mock('@/features/menu/hooks/useBranchMenu', () => ({
  useBranchMenu: (branchId?: string | null) => {
    h.branchIds.push(branchId);
    const items: MenuItem[] = [
      {
        id: 'item-1',
        name: 'Classic Smash Burger',
        description: '',
        price: 199,
        categoryId: 'burgers',
        category: 'Burgers',
        inStock: true,
        isAvailable: true,
        available: true,
      },
    ];
    return {
      items,
      toggleAvailability: { mutate: h.mutate, isPending: false },
      markItem86: { mutate: vi.fn(), isPending: false },
    };
  },
}));

import { KDSQuick86Drawer } from './KDSQuick86Drawer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.mutate.mockClear();
  h.branchIds = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function mount(props: React.ComponentProps<typeof KDSQuick86Drawer>) {
  await act(async () => {
    root.render(<KDSQuick86Drawer {...props} />);
  });
}

function confirmText(spy: { mock: { calls: unknown[][] } }): string {
  return String(spy.mock.calls[0]?.[0] ?? '');
}

describe('KDSQuick86Drawer — confirm names the drawer’s real write target', () => {
  it('falls back to the resolved branch id (not "this outlet") when the board holds no name', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await mount({ isOpen: true, onClose: () => undefined, branchId: 'branch_b', branchName: null });

    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]');
    expect(toggle).not.toBeNull();
    await act(async () => toggle!.click());

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirmText(confirm)).toContain('out of stock at branch_b?');
    expect(confirmText(confirm)).not.toContain('at this outlet?');
    // The header names the same target.
    expect(document.body.textContent).toContain('Outlet: branch_b');
    // And the write lands on that branch.
    expect(h.branchIds).toContain('branch_b');
    expect(h.mutate).toHaveBeenCalledWith({ itemId: 'item-1', available: false });
  });

  it('uses the outlet name for both the header and the confirm when it is known', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await mount({ isOpen: true, onClose: () => undefined, branchId: 'branch_b', branchName: 'Pal Road' });

    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]')!.click(),
    );

    expect(confirmText(confirm)).toContain('out of stock at Pal Road?');
    expect(document.body.textContent).toContain('Outlet: Pal Road');
  });

  it('does not write when the operator cancels the confirm', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await mount({ isOpen: true, onClose: () => undefined, branchId: 'branch_b', branchName: null });

    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]')!.click(),
    );

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirmText(confirm)).toContain('branch_b');
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it('keeps the shared fallback phrase when the caller scopes no outlet at all', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await mount({ isOpen: true, onClose: () => undefined });

    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]')!.click(),
    );

    expect(confirmText(confirm)).toContain('out of stock at this outlet?');
    expect(document.body.textContent).toContain('Outlet: this outlet');
    expect(h.mutate).toHaveBeenCalledWith({ itemId: 'item-1', available: false });
  });

  it('refuses before any confirm when the board shows more than one outlet', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    await mount({ isOpen: true, onClose: () => undefined, branchId: null });

    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]');
    expect(toggle!.disabled).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(h.mutate).not.toHaveBeenCalled();
  });
});
