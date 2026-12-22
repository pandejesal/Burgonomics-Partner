/**
 * KDS 86/Stock drawer role gate: products rules allow
 * brand_owner/developer/branch_owner/branch_staff only. Support and
 * regional_manager may read /kds but must never trigger stock/86 writes.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '@/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  mutate: vi.fn(),
}));

vi.mock('@/features/menu/hooks/useBranchMenu', () => ({
  useBranchMenu: () => ({
    items: [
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
    ] as MenuItem[],
    toggleAvailability: { mutate: h.mutate, isPending: false },
    markItem86: { mutate: vi.fn(), isPending: false },
  }),
}));

import { KDSQuick86Drawer } from './KDSQuick86Drawer';

let host: HTMLDivElement;
let root: Root;

async function mount(props: React.ComponentProps<typeof KDSQuick86Drawer>) {
  await act(async () => root.render(<KDSQuick86Drawer {...props} />));
}

beforeEach(() => {
  h.mutate.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('KDSQuick86Drawer role gate', () => {
  it('refuses toggles for canEdit=false (support/regional) and explains read-only', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await mount({
      isOpen: true,
      onClose: () => undefined,
      branchId: 'branch_b',
      branchName: 'Pal Road',
      canEdit: false,
    });

    expect(document.body.textContent).toContain('Read-only: your role cannot change stock or 86 items');
    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]');
    expect(toggle).not.toBeNull();
    expect(toggle!.disabled).toBe(true);
    await act(async () => toggle!.click());
    expect(confirm).not.toHaveBeenCalled();
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it('allows a write-capable role to toggle stock', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await mount({
      isOpen: true,
      onClose: () => undefined,
      branchId: 'branch_b',
      branchName: 'Pal Road',
      canEdit: true,
    });

    expect(document.body.textContent).not.toContain('Read-only');
    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]');
    expect(toggle!.disabled).toBe(false);
    await act(async () => toggle!.click());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(h.mutate).toHaveBeenCalledWith({ itemId: 'item-1', available: false });
  });
});
