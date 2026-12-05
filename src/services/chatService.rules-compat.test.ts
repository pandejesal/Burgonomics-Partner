/**
 * chatService ↔ Firestore rules contract.
 *
 * Calls the REAL chatService with only the Firebase boundary faked. These
 * assertions pin the three rules-compatible shapes a partner user can legally
 * write/read: a support-scoped thread listener, the missing-thread create
 * fallback, and the "get or create" refresh of an existing thread.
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

vi.mock('firebase/firestore', () => firestore);
vi.mock('@/config/firebase', () => ({ db: { __ref: 'db' } }));

const { chatService } = await import('./chatService');

type WritePayload = Record<string, unknown>;

function callPayload(mockCalls: unknown[][], index = 0): WritePayload {
  const call = mockCalls[index];
  if (!call) throw new Error('Expected a write call that was never made');
  return call[1] as WritePayload;
}

function existingThread(): { exists: () => boolean; data: () => Record<string, unknown> } {
  return { exists: () => true, data: () => ({}) };
}

beforeEach(() => {
  vi.clearAllMocks();
  firestore.onSnapshot.mockImplementation(() => vi.fn());
  firestore.addDoc.mockImplementation(async () => ({ id: 'msg_new' }));
  firestore.setDoc.mockImplementation(async () => undefined);
  firestore.updateDoc.mockImplementation(async () => undefined);
  firestore.getDoc.mockImplementation(async () => ({ exists: () => false, data: () => ({}) }));
});

describe('subscribeToThreads role scoping', () => {
  it('scopes support to support_team threads and keeps the listener bounded without a cross-field orderBy', () => {
    chatService.subscribeToThreads('usr_support', 'support' as UserRole, [], vi.fn(), vi.fn());

    expect(firestore.where).toHaveBeenCalledWith('participantIds', 'array-contains', 'support_team');
    expect(firestore.limit).toHaveBeenCalledWith(30);
    expect(firestore.orderBy).not.toHaveBeenCalled();
    expect(firestore.where).not.toHaveBeenCalledWith('participantIds', 'array-contains', 'usr_support');
  });

  it.each(['brand_owner', 'developer'] as UserRole[])(
    'keeps the global %s query unchanged (ordered, 30, unfiltered)',
    (role) => {
      chatService.subscribeToThreads('usr_global', role, [], vi.fn(), vi.fn());

      expect(firestore.orderBy).toHaveBeenCalledWith('lastMessageAt', 'desc');
      expect(firestore.limit).toHaveBeenCalledWith(30);
      expect(firestore.where).not.toHaveBeenCalled();
    }
  );

  it('keeps the branch-role query unchanged (uid array-contains, 50, no orderBy)', () => {
    chatService.subscribeToThreads('usr_branch', 'branch_owner', [], vi.fn(), vi.fn());

    expect(firestore.where).toHaveBeenCalledWith('participantIds', 'array-contains', 'usr_branch');
    expect(firestore.limit).toHaveBeenCalledWith(50);
    expect(firestore.orderBy).not.toHaveBeenCalled();
  });
});

describe('sendMessage missing-thread fallback', () => {
  it.each([
    { chatId: 'dm_usr_a_usr_b', target: 'usr_b', type: 'direct_dm' },
    { chatId: 'channel_branch_01', target: 'branch_01', type: 'branch_channel' },
  ])('creates a legal $type thread when the update fails', async ({ chatId, target, type }) => {
    firestore.updateDoc.mockRejectedValueOnce(new Error('permission-denied'));

    const messageId = await chatService.sendMessage({
      chatId,
      senderId: 'usr_a',
      senderName: 'Agent A',
      senderRole: 'support',
      text: 'hello',
    });

    expect(messageId).toBe('msg_new');
    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.type).toBe(type);
    expect(payload.participantIds).toEqual(expect.arrayContaining(['usr_a', target]));
    expect(payload.createdAt).toBeDefined();
    expect(payload.lastMessageText).toBe('hello');
  });

  it('surfaces the original update error when no legal thread can be built from the room id', async () => {
    const denial = new Error('permission-denied');
    firestore.updateDoc.mockRejectedValueOnce(denial);

    await expect(
      chatService.sendMessage({
        chatId: 'legacy_room',
        senderId: 'usr_a',
        senderName: 'Agent A',
        senderRole: 'support',
        text: 'hello',
      })
    ).rejects.toBe(denial);

    expect(firestore.setDoc).not.toHaveBeenCalled();
    expect(firestore.addDoc).not.toHaveBeenCalled();
  });

  it('keeps the known-thread send payload unchanged', async () => {
    const messageId = await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: 'Agent A',
      senderRole: 'support',
      text: 'hello',
      threadInfo: {
        type: 'direct_dm',
        title: 'A & B',
        participantIds: ['usr_a', 'usr_b'],
        participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
      },
    });

    expect(messageId).toBe('msg_new');
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(callPayload(firestore.setDoc.mock.calls)).toMatchObject({
      type: 'direct_dm',
      title: 'A & B',
      participantIds: ['usr_a', 'usr_b'],
      participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
      lastMessageText: 'hello',
      lastMessageSender: 'Agent A',
    });
    expect(firestore.addDoc).toHaveBeenCalledTimes(1);
  });
});

describe('getOrCreate thread refreshes', () => {
  it('refreshes an existing branch channel with only the mask-allowed mutable keys', async () => {
    firestore.getDoc.mockResolvedValueOnce(existingThread());

    await expect(
      chatService.getOrCreateBranchChannel('branch_01', 'Surat', { id: 'usr_a', name: 'Agent A' })
    ).resolves.toBe('channel_branch_01');

    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
    expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
    expect(firestore.setDoc).not.toHaveBeenCalled();
    const payload = callPayload(firestore.updateDoc.mock.calls);
    expect(payload).not.toHaveProperty('createdAt');
    expect(Object.keys(payload).sort()).toEqual([
      'lastMessageAt',
      'lastMessageSender',
      'lastMessageText',
      'updatedAt',
    ]);
  });

  it('refreshes an existing direct DM with only the mask-allowed mutable keys', async () => {
    firestore.getDoc.mockResolvedValueOnce(existingThread());

    await expect(
      chatService.getOrCreateDirectDm(
        { id: 'usr_a', name: 'Agent A' },
        { id: 'usr_b', name: 'Agent B' }
      )
    ).resolves.toBe('dm_usr_a_usr_b');

    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
    expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
    expect(firestore.setDoc).not.toHaveBeenCalled();
    const payload = callPayload(firestore.updateDoc.mock.calls);
    expect(payload).not.toHaveProperty('createdAt');
    expect(Object.keys(payload).sort()).toEqual([
      'lastMessageAt',
      'lastMessageSender',
      'lastMessageText',
      'updatedAt',
    ]);
  });

  it('keeps the new branch channel create payload unchanged', async () => {
    await chatService.getOrCreateBranchChannel('branch_01', 'Surat', { id: 'usr_a', name: 'Agent A' });

    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    expect(callPayload(firestore.setDoc.mock.calls)).toEqual({
      id: 'channel_branch_01',
      type: 'branch_channel',
      title: 'Surat Operations Hub',
      branchId: 'branch_01',
      branchName: 'Surat',
      participantIds: ['branch_01', 'usr_a', 'brand_hq', 'dev_team', 'support_team'],
      participantNames: {
        usr_a: 'Agent A',
        branch_01: 'Surat',
        brand_hq: 'Brand HQ',
        dev_team: 'Developer Team',
        support_team: 'Support Team',
      },
      lastMessageText: 'Operational channel initialized',
      lastMessageSender: 'System',
      lastMessageAt: expect.anything(),
      createdAt: expect.anything(),
    });
    expect(firestore.updateDoc).not.toHaveBeenCalled();
  });

  it('keeps the new direct DM create payload unchanged', async () => {
    await chatService.getOrCreateDirectDm(
      { id: 'usr_a', name: 'Agent A' },
      { id: 'usr_b', name: 'Agent B' }
    );

    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    expect(callPayload(firestore.setDoc.mock.calls)).toEqual({
      id: 'dm_usr_a_usr_b',
      type: 'direct_dm',
      title: 'Agent A & Agent B',
      participantIds: ['usr_a', 'usr_b'],
      participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
      lastMessageText: 'Direct conversation initialized',
      lastMessageSender: 'System',
      lastMessageAt: expect.anything(),
      createdAt: expect.anything(),
    });
    expect(firestore.updateDoc).not.toHaveBeenCalled();
  });
});
