/**
 * Regression: identity gates must fail closed on caller-asserted identity.
 *
 *  - `getOrCreateBranchChannel` must not fall back to the caller-supplied
 *    `currentUser.role`/`currentUser.branchIds` when no verified record
 *    exists — that made the scoped-assignment check tautological.
 *  - `getOrCreateDirectDm` must not guess the caller from the participant
 *    list when nobody is signed in: a readable `admins/{uid}` doc for a
 *    participant proves nothing about who is calling.
 *
 * Only the Firebase boundary is faked; chatService runs for real.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserRole } from '@/types';

const firestore = vi.hoisted(() => ({
  collection: vi.fn((..._args: unknown[]) => ({ __ref: 'collection' })),
  doc: vi.fn((..._args: unknown[]) => ({ __ref: 'doc' })),
  query: vi.fn((..._args: unknown[]) => ({ __ref: 'query' })),
  where: vi.fn((..._args: unknown[]) => ({ __ref: 'where' })),
  orderBy: vi.fn((..._args: unknown[]) => ({ __ref: 'orderBy' })),
  limit: vi.fn((..._args: unknown[]) => ({ __ref: 'limit' })),
  onSnapshot: vi.fn(() => vi.fn()),
  addDoc: vi.fn(async (..._args: unknown[]) => ({ id: 'msg_new' })),
  setDoc: vi.fn(async (..._args: unknown[]) => undefined),
  updateDoc: vi.fn(async (..._args: unknown[]) => undefined),
  getDoc: vi.fn(
    async (..._args: unknown[]): Promise<{ exists: () => boolean; data: () => Record<string, unknown> }> => ({
      exists: () => false,
      data: () => ({}),
    })
  ),
  Timestamp: {
    now: () => ({ toMillis: () => 1000, toDate: () => new Date(1000) }),
  },
}));

const signedInState = vi.hoisted(() => ({
  user: null as { id: string; role: string; branchIds: string[] } | null,
}));

vi.mock('firebase/firestore', () => firestore);
vi.mock('@/config/firebase', () => ({ db: { __ref: 'db' } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: { getState: () => ({ user: signedInState.user }) },
}));

function signInAs(id: string, role: UserRole, branchIds: string[] = ['branch_01']): void {
  signedInState.user = { id, role, branchIds };
}

const { chatService } = await import('./chatService');

beforeEach(() => {
  signedInState.user = null;
  vi.clearAllMocks();
  firestore.onSnapshot.mockImplementation(() => vi.fn());
  firestore.addDoc.mockImplementation(async () => ({ id: 'msg_new' }));
  firestore.setDoc.mockImplementation(async () => undefined);
  firestore.updateDoc.mockImplementation(async () => undefined);
  firestore.getDoc.mockImplementation(async () => ({ exists: () => false, data: () => ({}) }));
});

describe('chatService identity gates fail closed on caller-asserted identity', () => {
  it('refuses a branch channel when the only identity is forged currentUser role/branchIds', async () => {
    // No signed-in record and no admins/{uid} registry document: the
    // caller-supplied brand_owner role + branch assignment must not widen
    // scope or substitute for a verified record.
    await expect(
      chatService.getOrCreateBranchChannel('branch_01', 'Surat', {
        id: 'usr_a',
        name: 'Agent A',
        role: 'brand_owner',
        branchIds: ['branch_01'],
      })
    ).rejects.toThrow('no verified user record');

    expect(firestore.setDoc).not.toHaveBeenCalled();
    expect(firestore.updateDoc).not.toHaveBeenCalled();
  });

  it('refuses a DM when nobody is signed in, even if a participant registry doc is readable', async () => {
    // A readable admins/usr_a document must not be taken as proof that
    // usr_a is the caller when there is no signed-in record at all.
    firestore.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ role: 'branch_owner', branchIds: ['branch_01'] }),
    });

    await expect(
      chatService.getOrCreateDirectDm({ id: 'usr_a', name: 'Agent A' }, { id: 'usr_b', name: 'Agent B' })
    ).rejects.toThrow('no verified user record');

    expect(firestore.setDoc).not.toHaveBeenCalled();
    expect(firestore.updateDoc).not.toHaveBeenCalled();
  });

  it('still creates a branch channel for a verified, assigned caller supplying only id/name', async () => {
    signInAs('usr_a', 'branch_owner', ['branch_01']);

    await expect(
      chatService.getOrCreateBranchChannel('branch_01', 'Surat', { id: 'usr_a', name: 'Agent A' })
    ).resolves.toBe('channel_branch_01');

    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    expect(firestore.setDoc.mock.calls[0][1]).toMatchObject({
      id: 'channel_branch_01',
      participantIds: ['branch_01', 'usr_a', 'brand_hq', 'dev_team', 'support_team'],
      participantNames: expect.objectContaining({ usr_a: 'Agent A' }),
    });
  });
});
