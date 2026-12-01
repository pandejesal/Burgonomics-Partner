/**
 * Rule C — the customer gate is server-owned, never client-asserted.
 *
 * `useBranches.toggleBranchStatus` used to
 * `updateDoc(branches/{id}, { active, status })`: lifecycle metadata no
 * ordering path reads, so "Go Offline" left customers ordering and a stale card
 * could reopen an outlet a different operator had closed.
 * `updateBranchSettings` carried the same flip whenever a payload included
 * `active` or a gate `acceptingOrdersStatus`.
 *
 * Contract pinned here:
 *   - a toggle calls `POST /stores/setOperatingStatus` and writes no branch doc;
 *   - a settings save that asks for open/closed sends the gate to that route and
 *     writes only the non-gate fields;
 *   - `active: true` on its own is the server's mirror, not a reopen request;
 *   - a "busy" surge stays a branch save but never carries `active`;
 *   - a refused gate rejects the caller instead of reporting a success.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  role: 'branch_owner' as string,
  updates: [] as Array<{ id: string; data: Record<string, any> }>,
  sets: [] as Array<{ id: string; data: Record<string, any> }>,
  gateCalls: [] as Array<{ branchId: string; status: 'open' | 'closed' }>,
  gateImpl: null as null | (() => Promise<unknown>),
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
  addDoc: vi.fn(async () => ({ id: 'branch_new_01' })),
  setDoc: async (ref: { id: string }, data: Record<string, any>) => {
    state.sets.push({ id: ref.id, data });
  },
  updateDoc: async (ref: { id: string }, data: Record<string, any>) => {
    state.updates.push({ id: ref.id, data });
  },
  // The surge (busy) arm re-reads the FRESH branch; here it is open, so the
  // write lands through the transaction exactly as it would in the app.
  runTransaction: async (_db: unknown, fn: any) =>
    fn({
      get: async () => ({
        exists: () => true,
        data: () => ({ active: true, acceptingOrdersStatus: 'open' }),
      }),
      update: (ref: { id: string }, data: Record<string, any>) => {
        state.updates.push({ id: ref.id, data });
      },
    }),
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

beforeEach(() => {
  state.role = 'branch_owner';
  state.updates.length = 0;
  state.sets.length = 0;
  state.gateCalls.length = 0;
  state.gateImpl = null;
});

describe('useBranches.toggleBranchStatus — server gate, never a client flip', () => {
  it('closes through POST /stores/setOperatingStatus and writes no branch doc', async () => {
    const { toggleBranchStatus } = useBranches();

    const result = await toggleBranchStatus.mutateAsync({
      branchId: 'branch_x',
      active: false,
    });

    expect(state.gateCalls).toEqual([{ branchId: 'branch_x', status: 'closed' }]);
    // The old defect in one assertion: the client must not touch `branches/*`
    // (a direct `active`/`status` write is what let a stale card reopen an
    // outlet staff had closed).
    expect(state.updates).toHaveLength(0);
    expect(state.sets).toHaveLength(0);
    // The caller gets the SERVER's answer, not a locally invented one.
    expect(result).toMatchObject({
      branchId: 'branch_x',
      status: 'closed',
      storeStatusOverride: true,
    });
  });

  it('reopens through the same route (active: true → open)', async () => {
    const { toggleBranchStatus } = useBranches();

    const result = await toggleBranchStatus.mutateAsync({
      branchId: 'branch_x',
      active: true,
    });

    expect(state.gateCalls).toEqual([{ branchId: 'branch_x', status: 'open' }]);
    expect(state.updates).toHaveLength(0);
    expect(result).toMatchObject({ status: 'open', storeStatusOverride: false });
  });

  it('propagates a server refusal instead of reporting a close that did not happen', async () => {
    state.gateImpl = async () => {
      throw new Error('This outlet is not linked to a storefront — nothing was saved.');
    };
    const { toggleBranchStatus } = useBranches();

    await expect(
      toggleBranchStatus.mutateAsync({ branchId: 'branch_x', active: false }),
    ).rejects.toThrow(/not linked to a storefront/i);
    expect(state.updates).toHaveLength(0);
  });
});

describe('useBranches.updateBranchSettings — the gate never rides a branch save', () => {
  it('routes an open/close intent to the route and writes only the other fields', async () => {
    const { updateBranchSettings } = useBranches();

    await updateBranchSettings.mutateAsync({
      branchId: 'branch_x',
      settings: {
        name: 'Renamed Outlet',
        active: false,
        status: 'inactive',
        acceptingOrdersStatus: 'closed',
      } as any,
    });

    expect(state.gateCalls).toEqual([{ branchId: 'branch_x', status: 'closed' }]);
    expect(state.updates).toHaveLength(1);
    const written = state.updates[0].data;
    expect(written.name).toBe('Renamed Outlet');
    for (const key of ['active', 'status', 'acceptingOrdersStatus']) {
      expect(key in written, `branches write must not carry ${key}`).toBe(false);
    }
  });

  it('a bare active: true is the server’s mirror, not a reopen request', async () => {
    const { updateBranchSettings } = useBranches();

    await updateBranchSettings.mutateAsync({
      branchId: 'branch_x',
      settings: { active: true, prepTimeMinutes: 25 } as any,
    });

    expect(state.gateCalls).toHaveLength(0);
    expect(state.updates).toHaveLength(1);
    expect('active' in state.updates[0].data).toBe(false);
    expect(state.updates[0].data.prepTimeMinutes).toBe(25);
  });

  it('a busy surge stays a branch save and still never carries active', async () => {
    const { updateBranchSettings } = useBranches();

    await updateBranchSettings.mutateAsync({
      branchId: 'branch_x',
      settings: {
        acceptingOrdersStatus: 'busy',
        active: true,
        prepTimeMinutes: 35,
      } as any,
    });

    // "busy" is a surge control, not a close: no gate call, and `active` is
    // dropped so the save cannot claim a reopen the gate never made.
    expect(state.gateCalls).toHaveLength(0);
    expect(state.updates).toHaveLength(1);
    const written = state.updates[0].data;
    expect(written.acceptingOrdersStatus).toBe('busy');
    expect(written.prepTimeMinutes).toBe(35);
    expect('active' in written).toBe(false);
  });
});
