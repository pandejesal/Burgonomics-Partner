/** @vitest-environment jsdom */
/**
 * Walk-in orders are booked to ONE authorised outlet. The persisted 'all'
 * aggregate (or a forged/foreign selection) must never reach the quote, the
 * booking payload, or the "Booking to" label.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManualOrderCreateModal } from './ManualOrderCreateModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const session = vi.hoisted(() => ({
  selectedBranchId: 'all' as string | null,
  user: { id: 'staff_1', role: 'branch_owner', branchIds: ['branch_a', 'branch_b'] } as {
    id: string;
    role: string;
    branchIds: string[];
  },
  menuBranchArgs: [] as Array<string | null | undefined>,
  quoteBranchArgs: [] as Array<string | undefined>,
}));

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: { getIdToken: async () => 'id-token' } },
  db: {},
  getAppCheckToken: async () => 'appcheck-token',
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: session.user }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: session.selectedBranchId }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [
      { id: 'branch_a', name: 'Outlet A' },
      { id: 'branch_b', name: 'Outlet B' },
    ],
  }),
}));
vi.mock('@/hooks/useMenu', () => ({
  useStrictWalkInMenu: (branchId?: string | null) => {
    session.menuBranchArgs.push(branchId);
    return {
      eligibleItems: [{ id: 'prod_1', name: 'Burger', price: 100 }],
      ineligibleItems: [],
      allItems: [{ id: 'prod_1', name: 'Burger', price: 100 }],
      isLoading: false,
      error: null,
    };
  },
}));
vi.mock('@/features/orders/hooks/useWalkInQuote', () => ({
  useWalkInQuote: ({ branchId }: { branchId?: string }) => {
    session.quoteBranchArgs.push(branchId);
    return { quote: null, isLoading: false, error: null, retry: () => {} };
  },
}));

let host: HTMLDivElement;
let root: Root;

async function renderModal() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<ManualOrderCreateModal isOpen onClose={() => {}} />);
  });
}

function branchLabel(): string {
  return host.querySelector('[data-testid="walk-in-branch"]')?.textContent ?? '';
}

function warning(): string | null {
  const alert = host.querySelector('[role="alert"]');
  return alert?.textContent ?? null;
}

beforeEach(() => {
  session.selectedBranchId = 'all';
  session.user = { id: 'staff_1', role: 'branch_owner', branchIds: ['branch_a', 'branch_b'] };
  session.menuBranchArgs = [];
  session.quoteBranchArgs = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

describe("ManualOrderCreateModal outlet target ('all' is never booked)", () => {
  it("multi-outlet 'all' aggregate: no booking outlet, warning shown, no 'all' target", async () => {
    await renderModal();

    expect(branchLabel()).toContain('no outlet selected');
    expect(branchLabel()).not.toContain('all');
    expect(warning()).toBe('Select one outlet to continue.');
    expect(session.menuBranchArgs.at(-1)).toBeNull();
    expect(session.quoteBranchArgs.at(-1)).toBeUndefined();
  });

  it("single-outlet 'all' aggregate resolves the only authorised outlet", async () => {
    session.user = { id: 'staff_1', role: 'branch_staff', branchIds: ['branch_a'] };
    await renderModal();

    expect(branchLabel()).toContain('Outlet A');
    expect(warning()).toBeNull();
    expect(session.menuBranchArgs.at(-1)).toBe('branch_a');
    expect(session.quoteBranchArgs.at(-1)).toBe('branch_a');
  });

  it('a forged foreign selection is refused for a multi-outlet user', async () => {
    session.selectedBranchId = 'branch_z';
    await renderModal();

    expect(branchLabel()).toContain('no outlet selected');
    expect(warning()).toBe('Select one outlet to continue.');
    expect(session.menuBranchArgs.at(-1)).toBeNull();
  });

  it('a forged foreign selection clamps to the single scoped outlet', async () => {
    session.selectedBranchId = 'branch_z';
    session.user = { id: 'staff_1', role: 'branch_staff', branchIds: ['branch_a'] };
    await renderModal();

    expect(branchLabel()).toContain('Outlet A');
    expect(session.menuBranchArgs.at(-1)).toBe('branch_a');
  });

  it('a valid explicit outlet is honoured with its registry name', async () => {
    session.selectedBranchId = 'branch_b';
    await renderModal();

    expect(branchLabel()).toContain('Outlet B');
    expect(warning()).toBeNull();
    expect(session.menuBranchArgs.at(-1)).toBe('branch_b');
  });
});
