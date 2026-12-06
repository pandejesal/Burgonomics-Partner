import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Cross-lane fix (authz lane hardened `branches` create): the customer gate
 * is server-owned, so a branch must be BORN with `active` absent/false and a
 * lifecycle `status` (`coming_soon`/`paused`). `createBranch` used to write
 * `active: true` / `status: 'active'` straight from the form default, which
 * the new rule denies.
 *
 * Contract pinned here: an operator-chosen `active` births the doc as
 * `active: false` / `status: 'coming_soon'` and then moves the gate through
 * POST /stores/setOperatingStatus (the `activateStore` launch route) — a
 * direct `active: true` create is never attempted. A refused launch rejects
 * loudly with the branch left coming soon.
 */

const state = vi.hoisted(() => ({
  role: 'brand_owner' as string,
  addedBranches: [] as Array<Record<string, any>>,
  gateCalls: [] as Array<{ branchId: string; status: string; reason?: string }>,
  gateRefused: false,
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'uid_brand', role: state.role } }),
}));

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  query: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  getDocs: async () => ({ docs: [], empty: true }),
  doc: (_db: unknown, name: string, id: string) => ({ name, id }),
  getDoc: async () => ({ exists: () => false, data: () => ({}) }),
  addDoc: async (_ref: unknown, data: Record<string, any>) => {
    state.addedBranches.push(data);
    return { id: 'branch_new_01' };
  },
  setDoc: async () => {},
  updateDoc: async () => {},
  runTransaction: vi.fn(),
  Timestamp: { now: () => ({ __ts: 'now' }) },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    setStoreOperatingStatus: async (params: {
      branchId: string;
      status: 'open' | 'closed';
      reason?: string;
    }) => {
      if (state.gateRefused) throw new Error('server refused the launch');
      state.gateCalls.push({ ...params });
      return {
        success: true,
        branchId: params.branchId,
        status: params.status,
        storeId: 'str_1',
        storeStatusOverride: params.status === 'closed',
      };
    },
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [], isLoading: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: (options: any) => ({
    mutateAsync: (vars: any) => options.mutationFn(vars),
    mutate: vi.fn(),
    isPending: false,
  }),
}));

import { useBranches } from '@/hooks/useBranches';

const baseInput = {
  name: 'Burgonomics Test Outlet',
  city: 'Surat',
  address: 'Test Road 1',
  phone: '+91 90000 00000',
  coordinates: { lat: 21.17, lng: 72.83 },
};

beforeEach(() => {
  state.addedBranches.length = 0;
  state.gateCalls.length = 0;
  state.gateRefused = false;
});

describe('useBranches.createBranch — born launch-state, launched through the server', () => {
  it('an operator-chosen active birth writes coming_soon first, then calls the operating-status route', async () => {
    const { createBranch } = useBranches();
    await createBranch.mutateAsync({ ...baseInput, status: 'active' });

    expect(state.addedBranches).toHaveLength(1);
    const doc = state.addedBranches[0];
    expect(doc.active).toBe(false);
    expect(doc.status).toBe('coming_soon');
    // No direct gate write was ever attempted on the birth document.
    expect(doc.active).not.toBe(true);
    expect(doc.status).not.toBe('active');

    expect(state.gateCalls).toEqual([{ branchId: 'branch_new_01', status: 'open' }]);
  });

  it('a coming_soon birth writes the lifecycle state and never touches the gate route', async () => {
    const { createBranch } = useBranches();
    await createBranch.mutateAsync({ ...baseInput, status: 'coming_soon' });

    expect(state.addedBranches[0]).toMatchObject({ active: false, status: 'coming_soon' });
    expect(state.gateCalls).toHaveLength(0);
  });

  it('a paused birth keeps the operator lifecycle state and never touches the gate route', async () => {
    const { createBranch } = useBranches();
    await createBranch.mutateAsync({ ...baseInput, status: 'paused' });

    expect(state.addedBranches[0]).toMatchObject({ active: false, status: 'paused' });
    expect(state.gateCalls).toHaveLength(0);
  });

  it('a refused launch rejects loudly with the branch left coming soon', async () => {
    state.gateRefused = true;
    const { createBranch } = useBranches();

    await expect(createBranch.mutateAsync({ ...baseInput, status: 'active' })).rejects.toThrow(
      /coming soon, but launch was NOT applied/
    );
    // The birth itself still obeyed the rule — nothing active was written.
    expect(state.addedBranches[0]).toMatchObject({ active: false, status: 'coming_soon' });
  });
});
