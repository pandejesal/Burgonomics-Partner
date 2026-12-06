/**
 * Commercial terms (`monthlyFee`, `settlementFee`, `royaltyPercentage`,
 * `brandRoyaltyPercent`) are brand-only: they live in
 * `branch_secrets/{branchId}`, never on `branches/*` (readable by every
 * operator role). The client must therefore:
 *
 *  - NEVER write any of the four keys to `branches`, for ANY role;
 *  - for brand roles, write them to `branch_secrets` (merge) instead;
 *  - surface a secrets-write failure as a rejection, never silent success.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  role: 'brand_owner' as string,
  failSecrets: false,
  branchWrites: [] as Array<{ id: string; data: Record<string, any> }>,
  secretWrites: [] as Array<{ id: string; data: Record<string, any>; options?: any }>,
  addedBranches: [] as Array<Record<string, any>>,
  gateCalls: [] as Array<Record<string, any>>,
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    setStoreOperatingStatus: vi.fn(async (params: Record<string, any>) => {
      state.gateCalls.push(params);
      return {
        success: true,
        branchId: params.branchId,
        status: params.status,
        storeId: 'str_1',
        storeStatusOverride: false,
      };
    }),
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'uid_test', role: state.role } }),
}));

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  getDocs: vi.fn(async () => ({ docs: [] })),
  doc: (_db: unknown, name: string, id: string) => ({ name, id }),
  addDoc: vi.fn(async (_ref: unknown, data: Record<string, any>) => {
    state.addedBranches.push(data);
    return { id: 'branch_new_01' };
  }),
  setDoc: vi.fn(async (ref: { name: string; id: string }, data: Record<string, any>, options?: any) => {
    if (state.failSecrets) throw new Error('permission-denied: branch_secrets is brand-only');
    state.secretWrites.push({ id: ref.id, data, options });
  }),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  updateDoc: vi.fn(async (ref: { id: string }, data: Record<string, any>) => {
    state.branchWrites.push({ id: ref.id, data });
  }),
  runTransaction: vi.fn(),
  Timestamp: { now: () => ({}) },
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

/** The four commercial keys: never on `branches`, ever, for any role. */
const COMMERCIAL_KEYS = [
  'monthlyFee',
  'settlementFee',
  'royaltyPercentage',
  'brandRoyaltyPercent',
];

const commercialPayload = () => ({
  announcementBanner: 'Weekend special',
  monthlyFee: 9999,
  settlementFee: 49,
  royaltyPercentage: 5,
  brandRoyaltyPercent: 5,
});

const coords = { lat: 21.19, lng: 72.79 };

beforeEach(() => {
  state.role = 'brand_owner';
  state.failSecrets = false;
  state.branchWrites.length = 0;
  state.secretWrites.length = 0;
  state.addedBranches.length = 0;
  state.gateCalls.length = 0;
});

describe('commercial fees — updateBranchSettings never writes them to branches', () => {
  it.each([
    ['brand_owner'],
    ['developer'],
    ['support'],
    ['regional_manager'],
    ['branch_owner'],
    ['branch_staff'],
  ])('role %s: the branches write carries none of the four keys', async (role) => {
    state.role = role;
    const { updateBranchSettings } = useBranches();
    await updateBranchSettings.mutateAsync({
      branchId: 'branch_surat_01',
      settings: commercialPayload() as any,
    });

    expect(state.branchWrites).toHaveLength(1);
    expect(new Set(Object.keys(state.branchWrites[0].data))).toEqual(
      new Set(['announcementBanner', 'updatedAt']),
    );
    for (const key of COMMERCIAL_KEYS) {
      expect(key in state.branchWrites[0].data, `${role} branches write must not carry ${key}`).toBe(false);
    }
  });

  it.each([['brand_owner'], ['developer']])(
    'brand role %s: the four values land in branch_secrets (merge)',
    async (role) => {
      state.role = role;
      const { updateBranchSettings } = useBranches();
      await updateBranchSettings.mutateAsync({
        branchId: 'branch_surat_01',
        settings: commercialPayload() as any,
      });

      expect(state.secretWrites).toHaveLength(1);
      expect(state.secretWrites[0].id).toBe('branch_surat_01');
      expect(state.secretWrites[0].options).toEqual({ merge: true });
      expect(state.secretWrites[0].data).toMatchObject({
        monthlyFee: 9999,
        settlementFee: 49,
        royaltyPercentage: 5,
        brandRoyaltyPercent: 5,
      });
    },
  );

  it.each([['support'], ['regional_manager'], ['branch_owner'], ['branch_staff']])(
    'non-brand role %s: commercial values are dropped, never written anywhere',
    async (role) => {
      state.role = role;
      const { updateBranchSettings } = useBranches();
      await updateBranchSettings.mutateAsync({
        branchId: 'branch_surat_01',
        settings: commercialPayload() as any,
      });

      expect(state.secretWrites).toHaveLength(0);
      const serialized = JSON.stringify([state.branchWrites, state.secretWrites]);
      expect(serialized).not.toContain('9999');
    },
  );

  it('a secrets-write failure rejects instead of reporting success', async () => {
    state.role = 'brand_owner';
    state.failSecrets = true;
    const { updateBranchSettings } = useBranches();
    await expect(
      updateBranchSettings.mutateAsync({
        branchId: 'branch_surat_01',
        settings: commercialPayload() as any,
      }),
    ).rejects.toThrow(/commercial terms were NOT saved|permission-denied/i);
  });
});

describe('commercial fees — createBranch never writes them to branches', () => {
  it('brand role: the branch doc omits all four keys; secrets carry the fee', async () => {
    state.role = 'brand_owner';
    const { createBranch } = useBranches();
    await createBranch.mutateAsync({
      name: 'Burgonomics New Outlet',
      city: 'Surat',
      address: 'Adajan',
      phone: '+91 90000 00000',
      status: 'active',
      monthlyFee: 6000,
      settlementFee: 49,
      coordinates: coords,
    } as any);

    expect(state.addedBranches).toHaveLength(1);
    const doc = state.addedBranches[0];
    for (const key of COMMERCIAL_KEYS) {
      expect(key in doc, `create branches doc must not carry ${key}`).toBe(false);
    }
    // The rest of the create payload is unchanged.
    expect(doc.name).toBe('Burgonomics New Outlet');
    expect(doc.city).toBe('Surat');
    expect(doc.coordinates).toEqual(coords);

    expect(state.secretWrites).toHaveLength(1);
    expect(state.secretWrites[0].data).toMatchObject({ monthlyFee: 6000, settlementFee: 49 });

    // Launch-gate birth: an operator-chosen active is born launch-state and
    // opened through the server route, never a direct gate write.
    expect(doc.active).toBe(false);
    expect(doc.status).toBe('coming_soon');
    expect(state.gateCalls).toEqual([
      expect.objectContaining({ branchId: 'branch_new_01', status: 'open' }),
    ]);
  });

  it('non-brand role: the fee is dropped, no secrets write is attempted', async () => {
    state.role = 'support';
    const { createBranch } = useBranches();
    await createBranch.mutateAsync({
      name: 'Burgonomics New Outlet',
      city: 'Surat',
      address: 'Adajan',
      phone: '+91 90000 00000',
      status: 'active',
      monthlyFee: 6000,
      coordinates: coords,
    } as any);

    expect(state.addedBranches).toHaveLength(1);
    for (const key of COMMERCIAL_KEYS) {
      expect(key in state.addedBranches[0]).toBe(false);
    }
    expect(state.secretWrites).toHaveLength(0);
    expect(state.addedBranches[0]).toMatchObject({ active: false, status: 'coming_soon' });
    expect(state.gateCalls).toEqual([
      expect.objectContaining({ branchId: 'branch_new_01', status: 'open' }),
    ]);
  });

  it('a secrets-write failure rejects instead of reporting success', async () => {
    state.role = 'brand_owner';
    state.failSecrets = true;
    const { createBranch } = useBranches();
    await expect(
      createBranch.mutateAsync({
        name: 'Burgonomics New Outlet',
        city: 'Surat',
        address: 'Adajan',
        phone: '+91 90000 00000',
        status: 'active',
        monthlyFee: 6000,
        coordinates: coords,
      } as any),
    ).rejects.toThrow(/commercial terms were NOT saved|permission-denied/i);
  });
});
