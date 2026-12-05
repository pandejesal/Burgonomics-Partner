import React, { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `branches` create is brand-only (`allow create: if isBrandOwner()` =
 * brand_owner + developer). /branches is reachable by support and
 * regional_manager, and the "Add New Branch" control was gated on a WIDER
 * list (brand_owner/developer/support), so support was offered an onboarding
 * form Firestore always denies. The page must reuse the canonical isBrandRole
 * predicate: hide the entry point and refuse the create call.
 *
 * Node environment, tree inspection (same precedent as
 * tests/branches-page-go-offline-rule-c.test.tsx).
 */
const state = vi.hoisted(() => ({
  role: 'support' as string,
  createCalls: [] as unknown[],
  toastErrors: [] as string[],
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => [
      typeof initial === 'function' ? (initial as () => unknown)() : initial,
      vi.fn(),
    ],
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: vi.fn(),
  };
});

vi.mock('sonner', () => ({
  toast: {
    error: (message: string) => {
      state.toastErrors.push(message);
    },
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'user_1', role: state.role, branchIds: [], cityIds: [] },
  }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [],
    isLoading: false,
    createBranch: {
      mutateAsync: async (input: unknown) => {
        state.createCalls.push(input);
        return { id: 'branch_new' };
      },
      isPending: false,
    },
    broadcastLaunchAlert: { mutateAsync: vi.fn(), isPending: false },
    activateStore: { mutateAsync: vi.fn(), isPending: false },
    updateBranchSettings: { mutateAsync: vi.fn(), isPending: false },
    toggleBranchStatus: { mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false },
  }),
}));

vi.mock('@/hooks/useFranchiseLeads', () => ({
  useFranchiseLeads: () => ({
    leads: [],
    isLoading: false,
    updateLeadStatus: { mutate: vi.fn(), isPending: false },
  }),
}));

vi.mock('@/features/stores/services/storeOperatingStatus', () => ({
  applyStaffStoreStatus: vi.fn(),
  splitOperatingStatusChange: () => ({ gate: null, branchSettings: {} }),
  annotateBranchSaveError: (err: unknown) => err,
}));

vi.mock('@/utils/branchSecrets', () => ({
  canReadBranchSecrets: () => false,
  readAllBranchSecrets: async () => ({}),
}));

import { BranchesPage } from '../src/pages/BranchesPage';

function textOf(children: ReactNode): string {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(textOf).join('');
  if (isValidElement<any>(children)) {
    return textOf((children.props as { children?: ReactNode }).children);
  }
  return '';
}

function findButton(node: ReactNode, label: string): ReactElement<any> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<any>(node)) return undefined;
  const props = node.props as { children?: ReactNode };
  if (node.type === 'button' && textOf(props.children).includes(label)) return node;
  return findButton(props.children, label);
}

function findComponent(node: ReactNode, displayName: string): ReactElement<any> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findComponent(child, displayName);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<any>(node)) return undefined;
  const type = node.type as { name?: string; displayName?: string };
  if (type?.name === displayName || type?.displayName === displayName) return node;
  return findComponent((node.props as { children?: ReactNode }).children, displayName);
}

beforeEach(() => {
  state.role = 'support';
  state.createCalls = [];
  state.toastErrors = [];
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('branch creation is brand-only', () => {
  it('brand_owner and developer see the Add New Branch entry point', () => {
    for (const role of ['brand_owner', 'developer']) {
      state.role = role;
      const tree = (BranchesPage as any)({});
      expect(findButton(tree, 'Add New Branch'), role).toBeDefined();
    }
  });

  it('support (a staff role, not isBrandOwner) is not offered onboarding', () => {
    state.role = 'support';
    const tree = (BranchesPage as any)({});
    expect(findButton(tree, 'Add New Branch')).toBeUndefined();
  });

  it('regional_manager is not offered onboarding', () => {
    state.role = 'regional_manager';
    const tree = (BranchesPage as any)({});
    expect(findButton(tree, 'Add New Branch')).toBeUndefined();
  });

  it('a non-brand create call is refused before it reaches Firestore', async () => {
    state.role = 'support';
    const tree = (BranchesPage as any)({});
    const modal = findComponent(tree, 'BranchConfigModal');
    expect(modal).toBeDefined();

    await modal!.props.onSubmit({ name: 'Illegal Outlet' });

    expect(state.createCalls).toEqual([]);
    expect(state.toastErrors.join(' ')).toMatch(/brand-only/i);
  });

  it('a brand create call still reaches the branch mutation', async () => {
    state.role = 'brand_owner';
    const tree = (BranchesPage as any)({});
    const modal = findComponent(tree, 'BranchConfigModal');

    await modal!.props.onSubmit({ name: 'Legal Outlet' });

    expect(state.createCalls).toEqual([{ name: 'Legal Outlet' }]);
    expect(state.toastErrors).toEqual([]);
  });
});
