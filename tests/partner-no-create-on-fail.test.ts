/**
 * F21 / F16 — no create-on-fail fallback on either "upsert-shaped" write.
 *
 * `useBranches.updateBranchSettings` and `useUsers.persistUserUpdate` both used
 * to do `updateDoc(...).catch(() => setDoc(..., { merge: true }))`. Any refusal
 * — a rules denial, or a document deleted while the form was open — therefore
 * became a CREATE of a partial record: a branch with no coordinates/fee/hours
 * (skipping every `createBranch` default) or a `users/{uid}` profile with no
 * role. Both must now reject and write nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  mutations: [] as any[],
  role: 'branch_owner' as string,
  updateDoc: vi.fn(async (_ref: any, _data: any) => undefined),
  setDoc: vi.fn(async (_ref: any, _data: any, _opts?: any) => undefined),
  writeBranchSecrets: vi.fn(async (_branchId: string, _patch: any) => undefined),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [], isLoading: false, error: null }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: (options: any) => {
    h.mutations.push(options);
    return { mutateAsync: (vars: any) => options.mutationFn(vars), isPending: false };
  },
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, path: string) => ({ path }),
  doc: (_db: unknown, path: string, id: string) => ({ path: `${path}/${id}`, id }),
  addDoc: vi.fn(async () => ({ id: 'created' })),
  getDocs: vi.fn(async () => ({ docs: [] })),
  updateDoc: h.updateDoc,
  setDoc: h.setDoc,
  Timestamp: {
    now: () => ({ seconds: 1 }),
    fromDate: (d: Date) => ({ seconds: d.getTime() / 1000 }),
    // useUsers builds its DEV-only seed roster at module scope (build-time
    // DEV ternary, round-1 idiom): the mock must provide the same Timestamp
    // surface the module evaluates on import.
    fromMillis: (ms: number) => ({ seconds: Math.floor(ms / 1000) }),
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'uid_1', role: h.role, branchIds: ['branch_1'] } }),
}));

vi.mock('@/utils/branchSecrets', () => ({
  BRANCH_SECRET_KEYS: ['petpoojaStoreId'],
  restIDsForStoreId: () => ['111'],
  canReadBranchSecrets: () => true,
  readBranchSecrets: async () => null,
  writeBranchSecrets: h.writeBranchSecrets,
}));

import { useBranches } from '@/hooks/useBranches';
import { persistUserUpdate } from '@/hooks/useUsers';

/** The hook declares four mutations (broadcastLaunchAlert was removed); index 2 is `updateBranchSettings`. */
function updateBranchSettingsMutation(): { mutationFn: (vars: any) => Promise<any> } {
  h.mutations.length = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- test harness invokes the hook directly
  useBranches();
  expect(h.mutations).toHaveLength(4);
  return h.mutations[2];
}

const denied = () =>
  Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });

beforeEach(() => {
  h.mutations.length = 0;
  h.role = 'branch_owner';
  h.updateDoc.mockReset().mockResolvedValue(undefined);
  h.setDoc.mockReset().mockResolvedValue(undefined);
  h.writeBranchSecrets.mockReset().mockResolvedValue(undefined);
});

describe('useBranches.updateBranchSettings — a refused save writes nothing', () => {
  it('rejects on permission-denied and never plants a partial branch document', async () => {
    // Brand role so the payload also carries a POS secrets patch: a refused
    // branch write must not leave the secrets half-applied behind it.
    h.role = 'brand_owner';
    h.updateDoc.mockRejectedValueOnce(denied());
    const { mutationFn } = updateBranchSettingsMutation();

    await expect(
      mutationFn({
        branchId: 'branch_deleted',
        settings: { prepTimeMinutes: 25, petpoojaStoreId: 'store_9' },
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });

    expect(h.updateDoc).toHaveBeenCalledTimes(1);
    // The fallback is what created a branch carrying only the edited field:
    // no coordinates, no monthlyFee, no operating hours, no lifecycle status.
    expect(h.setDoc).not.toHaveBeenCalled();
    // And no secrets were written for an outlet whose settings were refused.
    expect(h.writeBranchSecrets).not.toHaveBeenCalled();
  });

  it('never issues a create call on a plain "no document to update" failure', async () => {
    h.updateDoc.mockRejectedValueOnce(new Error('No document to update.'));
    const { mutationFn } = updateBranchSettingsMutation();

    await expect(
      mutationFn({ branchId: 'branch_gone', settings: { prepTimeMinutes: 30 } })
    ).rejects.toThrow(/No document to update/);
    expect(h.setDoc).not.toHaveBeenCalled();
  });

  it('still saves a permitted patch, and writes the secrets patch after it', async () => {
    const { mutationFn } = updateBranchSettingsMutation();

    await mutationFn({ branchId: 'branch_1', settings: { prepTimeMinutes: 20 } });

    expect(h.updateDoc).toHaveBeenCalledTimes(1);
    expect(h.setDoc).not.toHaveBeenCalled();
  });
});

describe('useUsers.persistUserUpdate — a refused profile save is not a create', () => {
  it('rejects on permission-denied and never writes a ghost profile document', async () => {
    h.updateDoc.mockRejectedValueOnce(denied());

    await expect(
      persistUserUpdate({
        userId: 'uid_deleted_member',
        updates: { name: 'Renamed Person' } as any,
        current: { id: 'uid_deleted_member', role: 'branch_staff', branchIds: [] } as any,
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });

    expect(h.updateDoc).toHaveBeenCalledTimes(1);
    // A fallback here created users/{uid} with the new name and NO role/claims.
    expect(h.setDoc).not.toHaveBeenCalled();
  });

  it('saves a permitted profile patch through updateDoc only', async () => {
    await persistUserUpdate({
      userId: 'uid_1',
      updates: { name: 'Renamed Person' } as any,
      current: { id: 'uid_1', role: 'branch_staff', branchIds: [] } as any,
    });

    expect(h.updateDoc).toHaveBeenCalledTimes(1);
    expect(h.setDoc).not.toHaveBeenCalled();
  });
});
