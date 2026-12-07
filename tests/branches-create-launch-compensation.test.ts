import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * REVIEW-5: `createBranch` with `status: 'active'` is two-step — the doc is
 * born `coming_soon`, then the gate moves through
 * POST /stores/setOperatingStatus. If the launch is refused, the born doc
 * used to linger, so a form retry created a DUPLICATE outlet.
 *
 * Contract pinned here: a refused launch compensates — the just-created
 * `branches/{id}` and its `branch_secrets/{id}` are removed (best-effort)
 * before a clear retry-safe error is thrown. A failed-then-retried create
 * therefore yields exactly one branch.
 */

const state = vi.hoisted(() => ({
  role: 'brand_owner' as string,
  addedBranches: [] as Array<{ id: string; data: Record<string, any> }>,
  deletedBranches: [] as Array<{ name: string; id: string }>,
  deletedSecrets: [] as Array<{ name: string; id: string }>,
  secretWrites: [] as Array<{ id: string; data: Record<string, any> }>,
  gateCalls: [] as Array<{ branchId: string; status: string }>,
  gateFailNext: false,
  nextId: 0,
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'uid_brand', role: state.role } }),
}));

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  getDocs: async () => ({ docs: [], empty: true }),
  doc: (_db: unknown, name: string, id: string) => ({ name, id }),
  addDoc: async (_ref: unknown, data: Record<string, any>) => {
    state.nextId += 1;
    const id = `branch_new_0${state.nextId}`;
    state.addedBranches.push({ id, data });
    return { id };
  },
  setDoc: async (ref: { name: string; id: string }, data: Record<string, any>) => {
    state.secretWrites.push({ id: ref.id, data });
  },
  deleteDoc: async (ref: { name: string; id: string }) => {
    if (ref.name === 'branches') state.deletedBranches.push({ ...ref });
    if (ref.name === 'branch_secrets') state.deletedSecrets.push({ ...ref });
  },
  updateDoc: async () => {},
  runTransaction: vi.fn(),
  Timestamp: { now: () => ({ __ts: 'now' }) },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    setStoreOperatingStatus: async (params: { branchId: string; status: 'open' | 'closed' }) => {
      state.gateCalls.push({ ...params });
      if (state.gateFailNext) {
        state.gateFailNext = false;
        throw new Error('server refused the launch');
      }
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

const baseInput = {
  name: 'Burgonomics Retry Outlet',
  city: 'Surat',
  address: 'Retry Road 1',
  phone: '+91 90000 00001',
  coordinates: { lat: 21.17, lng: 72.83 },
};

beforeEach(() => {
  state.role = 'brand_owner';
  state.addedBranches.length = 0;
  state.deletedBranches.length = 0;
  state.deletedSecrets.length = 0;
  state.secretWrites.length = 0;
  state.gateCalls.length = 0;
  state.gateFailNext = false;
  state.nextId = 0;
});

describe('createBranch launch compensation — no duplicate outlet on retry', () => {
  it('a refused launch removes the born branch + its secrets and throws a retry-safe error', async () => {
    state.gateFailNext = true;
    const { createBranch } = useBranches();

    await expect(
      createBranch.mutateAsync({
        ...baseInput,
        status: 'active',
        petpoojaStoreId: 'PP_RETRY_01',
      } as any),
    ).rejects.toThrow(/launch was NOT applied.*removed.*retry/i);

    // The born doc is compensated, not left coming_soon for a retry to duplicate.
    expect(state.addedBranches).toHaveLength(1);
    expect(state.deletedBranches).toEqual([
      { name: 'branches', id: state.addedBranches[0].id },
    ]);
    // Secrets were written (POS id on the form), so their doc is cleaned too.
    expect(state.secretWrites.length).toBeGreaterThan(0);
    expect(state.deletedSecrets).toEqual([
      { name: 'branch_secrets', id: state.addedBranches[0].id },
    ]);
  });

  it('failed-then-retried create yields exactly one live branch', async () => {
    state.gateFailNext = true;
    const { createBranch } = useBranches();

    await expect(
      createBranch.mutateAsync({ ...baseInput, status: 'active' } as any),
    ).rejects.toThrow(/retry/i);

    // Retry with a healthy route (the operator resubmits the same form).
    await createBranch.mutateAsync({ ...baseInput, status: 'active' } as any);

    // Two born docs, one compensated away → exactly one live branch.
    expect(state.addedBranches).toHaveLength(2);
    expect(state.deletedBranches).toHaveLength(1);
    const live = state.addedBranches.filter(
      (b) => !state.deletedBranches.some((d) => d.id === b.id),
    );
    expect(live).toHaveLength(1);
    // The retry launched the surviving branch.
    expect(state.gateCalls).toHaveLength(2);
    expect(state.gateCalls[1]).toEqual({ branchId: live[0].id, status: 'open' });
  });

  it('a successful launch writes exactly one branch, one launch call, and deletes nothing', async () => {
    const { createBranch } = useBranches();
    await createBranch.mutateAsync({ ...baseInput, status: 'active' } as any);

    expect(state.addedBranches).toHaveLength(1);
    expect(state.addedBranches[0].data).toMatchObject({ active: false, status: 'coming_soon' });
    expect(state.gateCalls).toEqual([{ branchId: 'branch_new_01', status: 'open' }]);
    expect(state.deletedBranches).toHaveLength(0);
    expect(state.deletedSecrets).toHaveLength(0);
  });
});
