import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * CORRECTNESS — `useBranches.activateStore` (launch) must go through the server.
 *
 * The mutation used to `updateDoc(branches/{id}, { active: true,
 * status: 'active', updatedAt })`. The deployed rules now refuse exactly that
 * write for every client role (`branchGateFieldsUnchanged`: `active` never
 * changes on a client write, and a `status` transition into
 * 'active'/'inactive' is refused — the server route writes those mirrors).
 * A launch through the old path is PERMISSION_DENIED.
 *
 * Contract pinned here:
 *   - launch calls the server gate (`POST /stores/setOperatingStatus`,
 *     status 'open' — the same route the open/close toggle uses) and writes
 *     NO `branches/*` document (in particular never `active`/`status`);
 *   - the POS id still lands in `branch_secrets` (SEC-11), and only after the
 *     gate succeeds (server-first: a refused launch writes nothing at all);
 *   - a server refusal rejects the caller instead of reporting a launch that
 *     never happened.
 */

const state = vi.hoisted(() => ({
  branchWrites: [] as Array<{ id: string; data: Record<string, any> }>,
  secretWrites: [] as Array<{ id: string; data: Record<string, any> }>,
  gateCalls: [] as Array<{ branchId: string; status: 'open' | 'closed' }>,
  gateImpl: null as null | (() => Promise<unknown>),
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'uid_brand', role: 'brand_owner' } }),
}));

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  query: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  getDocs: async () => ({ docs: [], empty: true }),
  doc: (_db: unknown, name: string, id: string) => ({ name, id }),
  getDoc: async () => ({ exists: () => false, data: () => ({}) }),
  addDoc: vi.fn(async () => ({ id: 'branch_new_01' })),
  setDoc: async (ref: { name: string; id: string }, data: Record<string, any>) => {
    state.secretWrites.push({ id: ref.id, data });
  },
  updateDoc: async (ref: { name: string; id: string }, data: Record<string, any>) => {
    state.branchWrites.push({ id: ref.id, data });
  },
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
      state.gateCalls.push({ branchId: params.branchId, status: params.status });
      if (state.gateImpl) return state.gateImpl();
      return {
        success: true,
        branchId: params.branchId,
        status: params.status,
        storeId: 'str_1',
        storeStatusOverride: false,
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

beforeEach(() => {
  state.branchWrites.length = 0;
  state.secretWrites.length = 0;
  state.gateCalls.length = 0;
  state.gateImpl = null;
});

describe('useBranches.activateStore — launch goes through the server gate', () => {
  it('moves the gate via POST /stores/setOperatingStatus and writes no branches doc', async () => {
    const { activateStore } = useBranches();
    const result = await activateStore.mutateAsync({
      branchId: 'branch_coming_soon',
      petpoojaStoreId: 'PP_NEW',
    });

    expect(state.gateCalls).toEqual([{ branchId: 'branch_coming_soon', status: 'open' }]);
    // The defect in one assertion: the client must not touch `branches/*` —
    // a direct `active`/`status` write is PERMISSION_DENIED under
    // `branchGateFieldsUnchanged`.
    expect(state.branchWrites).toHaveLength(0);
    const serialized = JSON.stringify(state.branchWrites);
    expect(serialized).not.toContain('active');
    // The caller gets the SERVER's answer, not a locally invented one.
    expect(result).toMatchObject({ branchId: 'branch_coming_soon', status: 'open' });
  });

  it('links the POS id in branch_secrets (never on the branch doc)', async () => {
    const { activateStore } = useBranches();
    await activateStore.mutateAsync({
      branchId: 'branch_coming_soon',
      petpoojaStoreId: 'PP_NEW',
    });

    expect(state.secretWrites).toHaveLength(1);
    expect(state.secretWrites[0].id).toBe('branch_coming_soon');
    expect(state.secretWrites[0].data).toMatchObject({ petpoojaStoreId: 'PP_NEW' });
  });

  it('a launch without a POS id still moves the gate and writes no secrets doc', async () => {
    const { activateStore } = useBranches();
    await activateStore.mutateAsync({ branchId: 'branch_coming_soon' });

    expect(state.gateCalls).toEqual([{ branchId: 'branch_coming_soon', status: 'open' }]);
    expect(state.branchWrites).toHaveLength(0);
    expect(state.secretWrites).toHaveLength(0);
  });

  it('a server refusal rejects and writes nothing — no optimistic success', async () => {
    state.gateImpl = async () => {
      throw new Error('This outlet is not linked to a storefront — nothing was saved.');
    };
    const { activateStore } = useBranches();

    await expect(
      activateStore.mutateAsync({ branchId: 'branch_coming_soon', petpoojaStoreId: 'PP_NEW' }),
    ).rejects.toThrow(/not linked to a storefront/i);
    expect(state.branchWrites).toHaveLength(0);
    expect(state.secretWrites).toHaveLength(0);
  });
});
