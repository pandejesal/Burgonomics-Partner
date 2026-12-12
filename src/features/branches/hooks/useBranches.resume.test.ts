import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Resumable createBranch: a branch_secrets / POS-link failure keeps the branch
 * doc, surfaces BranchCreationIncompleteError{branchId,stage}, and a retry
 * (same form, or explicit branchId after remount) completes that same branch —
 * no delete, no duplicate addDoc. A resumed id whose stored identity differs
 * is refused fail-closed.
 */
const state = vi.hoisted(() => ({
  role: 'brand_owner' as string,
  failSecrets: false,
  nextId: 0,
  branchesById: new Map<string, Record<string, any>>(),
  added: [] as string[],
  deleted: [] as Array<{ name: string; id: string }>,
  secretWrites: [] as Array<{ id: string; data: Record<string, any> }>,
}));

vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'uid_brand', role: state.role } }),
}));
vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  getDocs: async () => ({ docs: [], empty: true }),
  doc: (_db: unknown, name: string, id: string) => ({ name, id }),
  getDoc: async (ref: { name: string; id: string }) => ({
    exists: () => state.branchesById.has(ref.id),
    data: () => state.branchesById.get(ref.id) ?? {},
  }),
  addDoc: async (_ref: unknown, data: Record<string, any>) => {
    state.nextId += 1;
    const id = `branch_new_0${state.nextId}`;
    state.branchesById.set(id, data);
    state.added.push(id);
    return { id };
  },
  setDoc: async (ref: { name: string; id: string }, data: Record<string, any>) => {
    if (ref.name === 'branches') state.branchesById.set(ref.id, data);
    if (ref.name === 'branch_secrets') {
      if (state.failSecrets) throw new Error('permission-denied: branch_secrets');
      state.secretWrites.push({ id: ref.id, data });
    }
  },
  deleteDoc: async (ref: { name: string; id: string }) => {
    state.deleted.push({ ...ref });
    state.branchesById.delete(ref.id);
  },
  updateDoc: async () => {},
  runTransaction: vi.fn(),
  Timestamp: { now: () => ({ __ts: 'now' }) },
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

import {
  BranchCreationIncompleteError,
  isBranchCreationIncompleteError,
  useBranches,
} from '@/hooks/useBranches';

const inputFor = (name: string) => ({
  name,
  city: 'Surat',
  address: 'Retry Road 1',
  phone: '+91 90000 00002',
  status: 'coming_soon' as const,
  petpoojaStoreId: 'PP_RESUME_01',
  coordinates: { lat: 21.17, lng: 72.83 },
});

beforeEach(() => {
  state.failSecrets = false;
  state.nextId = 0;
  state.branchesById.clear();
  state.added.length = 0;
  state.deleted.length = 0;
  state.secretWrites.length = 0;
});

describe('createBranch resumable after a branch_secrets/link failure', () => {
  it('keeps the branch, surfaces branchId+stage, and completes it on same-form retry', async () => {
    const { createBranch } = useBranches();
    const input = inputFor('Resume Outlet A');
    state.failSecrets = true;

    const err = await createBranch.mutateAsync(input).catch((e: unknown) => e);
    expect(isBranchCreationIncompleteError(err)).toBe(true);
    expect(err).toBeInstanceOf(BranchCreationIncompleteError);
    if (err instanceof BranchCreationIncompleteError) {
      expect(err.branchId).toBe('branch_new_01');
      expect(err.stage).toBe('petpooja_link');
      expect(err.resumable).toBe(true);
    }
    expect(state.branchesById.has('branch_new_01')).toBe(true);
    expect(state.deleted).toHaveLength(0);

    state.failSecrets = false;
    const created = await createBranch.mutateAsync(input);
    expect(created.id).toBe('branch_new_01');
    expect(state.added).toEqual(['branch_new_01']);
    expect(state.secretWrites).toEqual([
      expect.objectContaining({ id: 'branch_new_01' }),
    ]);
    expect(state.deleted).toHaveLength(0);
  });

  it('completes via explicit branchId from a fresh hook instance (remount)', async () => {
    const input = inputFor('Resume Outlet B');
    state.failSecrets = true;
    const err = await useBranches()
      .createBranch.mutateAsync(input)
      .catch((e: unknown) => e);
    expect(isBranchCreationIncompleteError(err)).toBe(true);
    const branchId =
      err instanceof BranchCreationIncompleteError ? err.branchId : '';

    state.failSecrets = false;
    const created = await useBranches().createBranch.mutateAsync({
      ...input,
      branchId,
    });
    expect(created.id).toBe(branchId);
    expect(state.added).toEqual([branchId]);
    expect(state.secretWrites).toHaveLength(1);
  });

  it('refuses fail-closed when the resume id belongs to a different outlet', async () => {
    state.branchesById.set('branch_existing', {
      name: 'Other Outlet',
      city: 'Surat',
      address: 'Elsewhere 9',
      phone: '+91 11111 11111',
      coordinates: { lat: 1, lng: 2 },
    });
    const { createBranch } = useBranches();
    await expect(
      createBranch.mutateAsync({ ...inputFor('Resume Outlet C'), branchId: 'branch_existing' }),
    ).rejects.toThrow(/already exists with a different/);
    expect(state.added).toHaveLength(0);
    expect(state.secretWrites).toHaveLength(0);
  });
});
