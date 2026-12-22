/**
 * BranchesPage role gate: support and regional_manager can read the branch
 * network but the server refuses outlet writes (/stores/setOperatingStatus
 * excludes support; branch rules prevent config edits), so they must not see
 * Config / Go Offline / Go Live controls. Write roles keep them.
 *
 * @vitest-environment jsdom
 */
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
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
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
    acceptingOrdersStatus: 'open',
    ...over,
  }) as Branch;

let container: HTMLDivElement;
let root: Root | null = null;

async function mountPage(role: string, branches: Branch[]) {
  state.role = role;
  state.branches = branches;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <BranchesPage />
      </MemoryRouter>,
    );
  });
}

function buttonTexts(): string[] {
  return [...container.querySelectorAll('button')].map((b) => b.textContent ?? '');
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

describe('BranchesPage branch edit role gate', () => {
  it.each(['support', 'regional_manager'] as const)(
    'hides Config and Go Offline/Go Live for %s while keeping the read-only outlet view',
    async (role) => {
      await mountPage(role, [branch({ id: 'b1' })]);

      expect(container.textContent).toContain('Alpha Outlet');
      const texts = buttonTexts();
      expect(texts.some((t) => t.includes('Config'))).toBe(false);
      expect(texts.some((t) => t.includes('Go Offline') || t.includes('Go Live'))).toBe(false);
    },
  );

  it('keeps Config and Go Offline for brand_owner / developer', async () => {
    await mountPage('brand_owner', [branch({ id: 'b1' })]);
    let texts = buttonTexts();
    expect(texts.some((t) => t.includes('Config'))).toBe(true);
    expect(texts.some((t) => t.includes('Go Offline'))).toBe(true);

    await act(async () => root!.unmount());
    container.remove();
    root = null;

    await mountPage('developer', [
      branch({ id: 'b2', name: 'Closed Outlet', storeStatusOverride: true, active: true }),
    ]);
    texts = buttonTexts();
    expect(texts.some((t) => t.includes('Config'))).toBe(true);
    expect(texts.some((t) => t.includes('Go Live'))).toBe(true);
    expect(texts.some((t) => t.includes('Go Offline'))).toBe(false);
  });
});
