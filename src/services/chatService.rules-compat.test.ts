/**
 * chatService ↔ Firestore rules contract.
 *
 * Calls the REAL chatService with only the Firebase boundary faked. These
 * assertions pin the rules-compatible write shapes:
 *
 *  - an EXISTING thread is refreshed (sendMessage reply only) with ONLY the
 *    reply-metadata keys the update mask allows (`lastMessageText/Sender/At`,
 *    `updatedAt`) — a merge that carries `type`/`title`/`branchId`/
 *    `participantIds` is denied and is never sent;
 *  - `getOrCreate*` on an EXISTING thread writes NOTHING: the init
 *    `lastMessage*` metadata/`updatedAt` are written only on create, so
 *    opening a room never destroys its preview or bumps it to the top;
 *  - a MISSING thread is created after a getDoc existence probe reports
 *    not-exists, or rejects with a missing-document signal
 *    (`permission-denied`/`not-found`/`failed-precondition` or 7/5/9 — a read
 *    of a missing room is denied by rules, which is treated as missing);
 *  - a TRANSIENT probe/update rejection (unavailable/deadline/aborted or an
 *    unknown error) is re-thrown WITHOUT a create, because the thread may
 *    exist and an unmerged setDoc would overwrite it;
 *  - a failed create after a missing-document probe rejection surfaces the
 *    ORIGINAL probe error, never the create's, and membership is never merged
 *    onto an existing document.
 *
 * PRODUCTION SHAPE OF "MISSING": updating a document that does not exist
 * evaluates the update rule with `resource == null`; the rule reads
 * `resource.data`, so Firestore answers `permission-denied`, NOT `not-found`.
 * The doubles below therefore reject with `permission-denied` for a missing
 * document. A service that creates only on `not-found` leaves room creation
 * dead for every non-brand user, and this file fails when that happens.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserRole } from '@/types';
import type { SendMessageParams } from './chatService';

/** A thread as `useChats` forwards it into `sendMessage`'s `threadInfo`. */
type ThreadInfo = NonNullable<SendMessageParams['threadInfo']>;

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

/**
 * The verified signed-in record is the ONLY source of `senderRole` (and of
 * branch assignment for `getOrCreateBranchChannel`); the caller-supplied
 * `senderRole` is never trusted. Tests sign in through this mutable store —
 * `signInAs(id, role, branchIds)` — instead of forging the param.
 */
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

type WritePayload = Record<string, unknown>;

/** The exact key set the thread update mask admits. */
const REPLY_METADATA_KEYS = ['lastMessageAt', 'lastMessageSender', 'lastMessageText', 'updatedAt'];

/** The frozen identity/membership keys a reply must never carry. */
const FROZEN_THREAD_KEYS = [
  'branchId',
  'branchName',
  'createdAt',
  'id',
  'participantIds',
  'participantNames',
  'title',
  'type',
];

function callPayload(mockCalls: unknown[][], index = 0): WritePayload {
  const call = mockCalls[index];
  if (!call) throw new Error('Expected a write call that was never made');
  return call[1] as WritePayload;
}

/**
 * A Firestore error carrying the SDK code the service branches on. The code may
 * be the SDK string form or the numeric gRPC status an alternate transport
 * reports (7 permission-denied, 5 not-found, 9 failed-precondition).
 */
function firestoreError(code: string | number): Error & { code: string | number } {
  return Object.assign(new Error(String(code)), { code });
}

beforeEach(() => {
  signInAs('usr_a', 'branch_owner', ['branch_01']);
  vi.clearAllMocks();
  // `mockReset` (not `mockClear`) so a one-shot rejection queued by a test
  // cannot leak into the next one and make a failure look like a different bug.
  firestore.onSnapshot.mockReset().mockImplementation(() => vi.fn());
  firestore.addDoc.mockReset().mockImplementation(async () => ({ id: 'msg_new' }));
  firestore.setDoc.mockReset().mockImplementation(async () => undefined);
  firestore.updateDoc.mockReset().mockImplementation(async () => undefined);
  firestore.getDoc
    .mockReset()
    .mockImplementation(async () => ({ exists: () => false, data: () => ({}) }));
});

describe('subscribeToThreads role scoping', () => {
  it('scopes support to support_team threads and keeps the listener bounded, ordered by updatedAt', () => {
    chatService.subscribeToThreads('usr_support', 'support' as UserRole, [], vi.fn(), vi.fn());

    expect(firestore.where).toHaveBeenCalledWith('participantIds', 'array-contains', 'support_team');
    expect(firestore.limit).toHaveBeenCalledWith(30);
    expect(firestore.orderBy).toHaveBeenCalledWith('updatedAt', 'desc');
    expect(firestore.orderBy).not.toHaveBeenCalledWith('lastMessageAt', expect.anything());
    expect(firestore.where).not.toHaveBeenCalledWith('participantIds', 'array-contains', 'usr_support');
  });

  it.each(['brand_owner', 'developer'] as UserRole[])(
    'keeps the global %s query ordered by updatedAt (30, unfiltered)',
    (role) => {
      chatService.subscribeToThreads('usr_global', role, [], vi.fn(), vi.fn());

      expect(firestore.orderBy).toHaveBeenCalledWith('updatedAt', 'desc');
      expect(firestore.orderBy).not.toHaveBeenCalledWith('lastMessageAt', expect.anything());
      expect(firestore.limit).toHaveBeenCalledWith(30);
      expect(firestore.where).not.toHaveBeenCalled();
    }
  );

  it('keeps the branch-role query on uid array-contains, ordered by updatedAt (50)', () => {
    chatService.subscribeToThreads('usr_branch', 'branch_owner', [], vi.fn(), vi.fn());

    expect(firestore.where).toHaveBeenCalledWith('participantIds', 'array-contains', 'usr_branch');
    expect(firestore.limit).toHaveBeenCalledWith(50);
    expect(firestore.orderBy).toHaveBeenCalledWith('updatedAt', 'desc');
    expect(firestore.orderBy).not.toHaveBeenCalledWith('lastMessageAt', expect.anything());
  });
});

describe('sendMessage thread write contract', () => {
  const existingThreadCases: Array<{ label: string; chatId: string; threadInfo: ThreadInfo }> = [
    {
      label: 'direct DM',
      chatId: 'dm_usr_a_usr_b',
      threadInfo: {
        type: 'direct_dm',
        title: 'Agent A & Agent B',
        participantIds: ['usr_a', 'usr_b'],
        participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
      },
    },
    {
      label: 'branch channel',
      chatId: 'channel_branch_01',
      threadInfo: {
        type: 'branch_channel',
        title: 'Surat Operations Hub',
        branchId: 'branch_01',
        branchName: 'Surat',
        participantIds: ['branch_01', 'usr_a', 'support_team'],
        participantNames: { branch_01: 'Surat', usr_a: 'Agent A', support_team: 'Support' },
      },
    },
  ];

  it.each(existingThreadCases)(
    'refreshes an EXISTING $label with only the reply-metadata mask and never rewrites membership',
    async ({ chatId, threadInfo }) => {
      const messageId = await chatService.sendMessage({
        chatId,
        senderId: 'usr_a',
        senderName: 'Agent A',
        senderRole: 'branch_owner',
        text: 'hello',
        threadInfo,
      });

      expect(messageId).toBe('msg_new');
      expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
      const payload = callPayload(firestore.updateDoc.mock.calls);
      // Exactly the mask the rules admit — nothing else, or the write is denied.
      expect(Object.keys(payload).sort()).toEqual(REPLY_METADATA_KEYS);
      for (const key of FROZEN_THREAD_KEYS) expect(payload).not.toHaveProperty(key);
      // An existing thread is never re-created and never read first.
      expect(firestore.setDoc).not.toHaveBeenCalled();
      expect(firestore.getDoc).not.toHaveBeenCalled();
      expect(firestore.addDoc).toHaveBeenCalledTimes(1);
    }
  );

  it('creates the thread with participantIds when the update is denied for a MISSING document', async () => {
    // Production shape: a missing document makes the update rule read
    // `resource.data` on `resource == null`, so Firestore answers
    // `permission-denied` — not `not-found`. Creating only on `not-found`
    // leaves this room permanently uncreatable.
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    const messageId = await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: 'Agent A',
      senderRole: 'branch_owner',
      text: 'hello',
      threadInfo: {
        type: 'direct_dm',
        title: 'Agent A & Agent B',
        participantIds: ['usr_a', 'usr_b'],
        participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
      },
    });

    expect(messageId).toBe('msg_new');
    // Update first, then create: the read-free existence probe.
    expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    expect(firestore.updateDoc.mock.invocationCallOrder[0]).toBeLessThan(
      firestore.setDoc.mock.invocationCallOrder[0]
    );
    expect(firestore.getDoc).not.toHaveBeenCalled();
    expect(callPayload(firestore.setDoc.mock.calls)).toMatchObject({
      id: 'dm_usr_a_usr_b',
      type: 'direct_dm',
      title: 'Agent A & Agent B',
      participantIds: ['usr_a', 'usr_b'],
      participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
      lastMessageText: 'hello',
      lastMessageSender: 'Agent A',
    });
    expect(callPayload(firestore.setDoc.mock.calls).createdAt).toBeDefined();
    // A create, never a membership merge onto whatever may already be there.
    expect(firestore.setDoc.mock.calls[0][2]).toBeUndefined();
    expect(firestore.addDoc).toHaveBeenCalledTimes(1);
  });

  it.each([
    { chatId: 'dm_usr_a_usr_b', target: 'usr_b', type: 'direct_dm' },
    { chatId: 'channel_branch_01', target: 'branch_01', type: 'branch_channel' },
  ])(
    'creates a legal $type thread from the room id when the update is denied for a missing document and no threadInfo is supplied',
    async ({ chatId, target, type }) => {
      firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));


      const messageId = await chatService.sendMessage({
        chatId,
        senderId: 'usr_a',
        senderName: 'Agent A',
        senderRole: 'support',
        text: 'hello',
      });

      expect(messageId).toBe('msg_new');
      expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
      expect(firestore.setDoc).toHaveBeenCalledTimes(1);
      expect(firestore.getDoc).not.toHaveBeenCalled();
      const payload = callPayload(firestore.setDoc.mock.calls);
      expect(payload.type).toBe(type);
      expect(payload.participantIds).toEqual(expect.arrayContaining(['usr_a', target]));
      expect(payload.createdAt).toBeDefined();
      expect(payload.lastMessageText).toBe('hello');
    }
  );

  it.each([{ supplied: 'with' }, { supplied: 'without' }])(
    'attempts the create on a denied update and surfaces the ORIGINAL update error when the create is refused $supplied threadInfo',
    async ({ supplied }) => {
      // An existing document the caller may not write: the update is denied,
      // the create attempt is an update too (the hasOnly mask rejects the
      // membership fields), so nothing is written and the caller must see the
      // update's error — the true cause — not the create's.
      const denial = firestoreError('permission-denied');
      firestore.updateDoc.mockRejectedValueOnce(denial);
      firestore.setDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

      await expect(
        chatService.sendMessage({
          chatId: 'dm_usr_a_usr_b',
          senderId: 'usr_a',
          senderName: 'Agent A',
          senderRole: 'support',
          text: 'hello',
          ...(supplied === 'with'
            ? {
                threadInfo: {
                  type: 'direct_dm' as const,
                  title: 'Agent A & Agent B',
                  participantIds: ['usr_a', 'usr_b'],
                  participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
                },
              }
            : {}),
        })
      ).rejects.toBe(denial);

      expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
      expect(firestore.setDoc).toHaveBeenCalledTimes(1);
      expect(firestore.addDoc).not.toHaveBeenCalled();
    }
  );

  it('surfaces the original missing-document error when no legal thread can be built from the room id', async () => {
    const missing = firestoreError('not-found');
    firestore.updateDoc.mockRejectedValueOnce(missing);

    await expect(
      chatService.sendMessage({
        chatId: 'legacy_room',
        senderId: 'usr_a',
        senderName: 'Agent A',
        senderRole: 'support',
        text: 'hello',
      })
    ).rejects.toBe(missing);

    expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
    expect(firestore.setDoc).not.toHaveBeenCalled();
    expect(firestore.addDoc).not.toHaveBeenCalled();
  });

  it('lets a support agent reply through the membership update path with reply-metadata keys only', async () => {
    // The support uid is NOT in participantIds (the room carries the literal
    // 'support_team'); the rule admits the update through the support arm.
    // The written senderRole comes from this signed-in record, not the param.
    signInAs('usr_support', 'support', []);
    const messageId = await chatService.sendMessage({
      chatId: 'channel_branch_01',
      senderId: 'usr_support',
      senderName: 'Support Agent',
      senderRole: 'support',
      text: 'on it',
      threadInfo: {
        type: 'branch_channel',
        title: 'Surat Operations Hub',
        branchId: 'branch_01',
        branchName: 'Surat',
        participantIds: ['branch_01', 'brand_hq', 'dev_team', 'support_team'],
        participantNames: { branch_01: 'Surat', support_team: 'Support' },
      },
    });

    expect(messageId).toBe('msg_new');
    expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
    const payload = callPayload(firestore.updateDoc.mock.calls);
    expect(Object.keys(payload).sort()).toEqual(REPLY_METADATA_KEYS);
    expect(payload).not.toHaveProperty('participantIds');
    expect(firestore.setDoc).not.toHaveBeenCalled();
    expect(firestore.addDoc).toHaveBeenCalledTimes(1);
    expect(callPayload(firestore.addDoc.mock.calls)).toMatchObject({
      senderId: 'usr_support',
      senderRole: 'support',
      text: 'on it',
    });
  });
});

/**
 * Sender identity: the thread's `lastMessageSender` and the message's
 * `senderName` are written from ONE resolved value. The service never invents
 * a name from an email address; an empty claim degrades to the role label.
 */
describe('chat sender name identity contract', () => {
  it('writes the same resolved senderName to the message and lastMessageSender', async () => {
    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: '  Agent A  ',
      senderRole: 'branch_owner',
      text: 'hello',
    });

    const threadPayload = callPayload(firestore.updateDoc.mock.calls);
    const messagePayload = callPayload(firestore.addDoc.mock.calls);
    expect(messagePayload.senderName).toBe('Agent A');
    expect(threadPayload.lastMessageSender).toBe(messagePayload.senderName);
  });

  it.each([
    ['a@x.y', 'Support'],
    ['usr_a', 'Support'],
    ['550e8400-e29b-41d4-a716-446655440000', 'Support'],
    ['uid_raw_value', 'Support'],
    ['   ', 'Support'],
  ])('rejects %s in both the message and the thread reply', async (senderName, fallback) => {
    signInAs('usr_a', 'support', []);
    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName,
      senderRole: 'support',
      text: 'hello',
    });

    const threadPayload = callPayload(firestore.updateDoc.mock.calls);
    const messagePayload = callPayload(firestore.addDoc.mock.calls);
    expect(messagePayload.senderName).toBe(fallback);
    expect(threadPayload.lastMessageSender).toBe(fallback);
    expect(JSON.stringify(messagePayload.senderName)).not.toContain('@');
    expect(JSON.stringify(threadPayload.lastMessageSender)).not.toContain('@');
    expect(messagePayload.senderName).not.toBe(senderName.trim());
    expect(threadPayload.lastMessageSender).not.toBe(senderName.trim());
  });

  it('caps the shared sender identity at 120 characters', async () => {
    signInAs('usr_a', 'developer', []);
    const longName = 'Z'.repeat(200);
    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: longName,
      senderRole: 'developer',
      text: 'hello',
    });

    expect(callPayload(firestore.updateDoc.mock.calls).lastMessageSender).toBe('Z'.repeat(120));
    expect(callPayload(firestore.addDoc.mock.calls).senderName).toBe('Z'.repeat(120));
  });

  it.each([
    ['support', 'Support'],
    ['brand_owner', 'Administrator'],
    ['developer', 'Administrator'],
    ['branch_owner', 'Staff Member'],
    ['branch_staff', 'Staff Member'],
    ['regional_manager', 'Staff Member'],
    ['customer', 'Customer'],
  ] as Array<[UserRole, string]>)(
    // The fallback label is derived from the VERIFIED role: the signed-in
    // record carries `senderRole`, and the param value is ignored (new contract).
    'uses the exact %s fallback for a blank senderName in both writes',
    async (senderRole, fallback) => {
      signInAs('usr_a', senderRole, []);
      await chatService.sendMessage({
        chatId: 'dm_usr_a_usr_b',
        senderId: 'usr_a',
        senderName: '   ',
        senderRole,
        text: 'hello',
      });

      const threadPayload = callPayload(firestore.updateDoc.mock.calls);
      const messagePayload = callPayload(firestore.addDoc.mock.calls);
      expect(messagePayload.senderName).toBe(fallback);
      expect(threadPayload.lastMessageSender).toBe(fallback);
    }
  );

  it('uses the same resolved identity when a missing thread has to be created', async () => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: '  Agent A  ',
      senderRole: 'branch_owner',
      text: 'hello',
    });

    const created = callPayload(firestore.setDoc.mock.calls);
    expect(created.lastMessageSender).toBe('Agent A');
    expect(callPayload(firestore.addDoc.mock.calls).senderName).toBe('Agent A');
  });

  it('labels an unknown DM peer by role, never by raw uid, when the thread is missing', async () => {
    signInAs('usr_a', 'support', []);
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: '',
      senderRole: 'support',
      text: 'hello',
    });

    const created = callPayload(firestore.setDoc.mock.calls);
    expect(created.participantNames).toEqual({ usr_a: 'Support', usr_b: 'Customer' });
    expect(Object.values(created.participantNames as Record<string, string>)).not.toContain(
      'usr_b'
    );
    expect(created.title).toBe('Support & Customer');
    // Membership itself is unchanged: only the human-readable labels change.
    expect(created.participantIds).toEqual(['usr_a', 'usr_b']);
  });

  it.each([
    ['a@x.y', 'a@x.y'],
    ['550e8400-e29b-41d4-a716-446655440000', '550e8400-e29b-41d4-a716-446655440000'],
    ['   ', '   '],
    ['uid_raw_value', 'uid_raw_value'],
  ])('rejects an email/uid senderName (%s) in the forced fallback path', async (senderName, raw) => {
    signInAs('usr_a', 'support', []);
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName,
      senderRole: 'support',
      text: 'hello',
    });

    const created = callPayload(firestore.setDoc.mock.calls);
    expect(created.participantNames).toEqual({ usr_a: 'Support', usr_b: 'Customer' });
    expect(created.title).toBe('Support & Customer');
    const labels = Object.values(created.participantNames as Record<string, string>);
    expect(labels).not.toContain(raw);
    for (const label of labels) expect(label).not.toContain('@');

    // The rejected update and the message doc carry the same resolved identity.
    const attemptedUpdate = callPayload(firestore.updateDoc.mock.calls);
    const message = callPayload(firestore.addDoc.mock.calls);
    expect(attemptedUpdate.lastMessageSender).toBe('Support');
    expect(message.senderName).toBe('Support');
    expect(attemptedUpdate.lastMessageSender).not.toContain('@');
    expect(message.senderName).not.toContain('@');
    expect(message.senderName).not.toBe(raw);
  });

  it('labels the system participants by role, never free text or raw ids', async () => {
    signInAs('usr_a', 'branch_staff', ['branch_01']);
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.sendMessage({
      chatId: 'channel_branch_01',
      senderId: 'usr_a',
      senderName: '',
      senderRole: 'branch_staff',
      text: 'hello',
    });

    const created = callPayload(firestore.setDoc.mock.calls);
    expect(created.participantNames).toEqual({
      usr_a: 'Staff Member',
      branch_01: 'Staff Member',
      brand_hq: 'Administrator',
      dev_team: 'Administrator',
      support_team: 'Support',
    });
    expect(Object.values(created.participantNames as Record<string, string>)).not.toContain(
      'branch_01'
    );
  });

  it('applies a renamed profile to new messages only — earlier messages keep their sender name', async () => {
    const common = {
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderRole: 'branch_owner' as UserRole,
      text: 'hello',
    };
    await chatService.sendMessage({ ...common, senderName: 'Old Name' });
    await chatService.sendMessage({ ...common, senderName: 'New Name' });

    expect(callPayload(firestore.addDoc.mock.calls, 0).senderName).toBe('Old Name');
    expect(callPayload(firestore.addDoc.mock.calls, 1).senderName).toBe('New Name');
    expect(callPayload(firestore.updateDoc.mock.calls, 0).lastMessageSender).toBe('Old Name');
    expect(callPayload(firestore.updateDoc.mock.calls, 1).lastMessageSender).toBe('New Name');
  });
});

describe('getOrCreate thread write contract', () => {
  it('leaves an existing branch channel untouched — no lastMessage*/updatedAt rewrite on open', async () => {
    firestore.getDoc.mockResolvedValue({ exists: () => true, data: () => ({}) });

    await expect(
      chatService.getOrCreateBranchChannel('branch_01', 'Surat', { id: 'usr_a', name: 'Agent A' })
    ).resolves.toBe('channel_branch_01');

    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
    // No write at all: the preview and updatedAt ordering survive the open.
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it('leaves an existing direct DM untouched — no lastMessage*/updatedAt rewrite on open', async () => {
    firestore.getDoc.mockResolvedValue({ exists: () => true, data: () => ({}) });

    await expect(
      chatService.getOrCreateDirectDm(
        { id: 'usr_a', name: 'Agent A' },
        { id: 'usr_b', name: 'Agent B' }
      )
    ).resolves.toBe('dm_usr_a_usr_b');

    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it('creates a missing branch channel (probe: not-exists) with the init metadata, keeping the create payload unchanged', async () => {
    // Default getDoc double reports not-exists. Init metadata belongs ONLY here.
    await expect(
      chatService.getOrCreateBranchChannel('branch_01', 'Surat', { id: 'usr_a', name: 'Agent A' })
    ).resolves.toBe('channel_branch_01');

    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    expect(firestore.getDoc.mock.invocationCallOrder[0]).toBeLessThan(
      firestore.setDoc.mock.invocationCallOrder[0]
    );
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
        brand_hq: 'Administrator',
        dev_team: 'Administrator',
        support_team: 'Support',
      },
      lastMessageText: 'Operational channel initialized',
      lastMessageSender: 'System',
      lastMessageAt: expect.anything(),
      // Room listeners order by updatedAt; a created room must carry it.
      updatedAt: expect.anything(),
      createdAt: expect.anything(),
    });
  });

  it('creates a missing direct DM (probe: not-exists) with the init metadata, keeping the create payload unchanged', async () => {
    await expect(
      chatService.getOrCreateDirectDm(
        { id: 'usr_a', name: 'Agent A' },
        { id: 'usr_b', name: 'Agent B' }
      )
    ).resolves.toBe('dm_usr_a_usr_b');

    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    expect(callPayload(firestore.setDoc.mock.calls)).toEqual({
      id: 'dm_usr_a_usr_b',
      type: 'direct_dm',
      title: 'Agent A & Agent B',
      participantIds: ['usr_a', 'usr_b'],
      participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
      lastMessageText: 'Direct conversation initialized',
      // The DM preview is pinned to the caller's own name; 'System' is a
      // channel-create seed only and is denied on DM create.
      lastMessageSender: 'Agent A',
      lastMessageAt: expect.anything(),
      updatedAt: expect.anything(),
      createdAt: expect.anything(),
    });
  });

  it.each([
    {
      label: 'branch channel',
      run: () =>
        chatService.getOrCreateBranchChannel('branch_01', 'Surat', { id: 'usr_a', name: 'Agent A' }),
    },
    {
      label: 'direct DM',
      run: () =>
        chatService.getOrCreateDirectDm(
          { id: 'usr_a', name: 'Agent A' },
          { id: 'usr_b', name: 'Agent B' }
        ),
    },
  ])('attempts the create for a $label and surfaces the ORIGINAL probe error when the create is refused', async ({ run }) => {
    // Missing room: the probe read is denied (resource == null) and the
    // create is then refused too (existing-but-unreadable thread) — the
    // caller must see the probe's error, the first failure.
    const denial = firestoreError('permission-denied');
    firestore.getDoc.mockRejectedValueOnce(denial);
    firestore.setDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await expect(run()).rejects.toBe(denial);

    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
  });
});

describe('getOrCreate resolves caller-supplied names at the service boundary', () => {
  it('never persists an email, a uid or whitespace from a direct channel caller', async () => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateBranchChannel('branch_01', 'Surat', {
      id: 'usr_a',
      name: '  a@x.y  ',
    });

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.participantNames).toMatchObject({ usr_a: 'Staff Member' });
    expect(payload.title).toBe('Surat Operations Hub');
    expect(Object.values(payload.participantNames as Record<string, string>)).not.toContain(
      'a@x.y'
    );
    for (const value of Object.values(payload.participantNames as Record<string, string>)) {
      expect(value).not.toContain('@');
    }
  });

  it('sanitises an email-shaped branchName in branchName and title', async () => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateBranchChannel('branch_01', '  outlet@x.y  ', {
      id: 'usr_a',
      name: 'Agent A',
    });

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.branchName).toBe('branch_01');
    expect(payload.title).toBe('branch_01 Operations Hub');
    expect(JSON.stringify(payload)).not.toContain('@');
    expect(payload.participantNames).toMatchObject({ branch_01: 'branch_01' });
  });

  it.each([
    ['550e8400-e29b-41d4-a716-446655440000', 'branch_01'],
    ['uid_raw_value', 'branch_01'],
  ])('falls back to the branch id for an id-shaped branchName (%s)', async (branchName, expected) => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateBranchChannel('branch_01', branchName, {
      id: 'usr_a',
      name: 'Agent A',
    });

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.branchName).toBe(expected);
    expect(payload.title).toBe(`${expected} Operations Hub`);
    expect(JSON.stringify(payload)).not.toContain('@');
    expect(JSON.stringify(payload)).not.toContain(branchName);
  });

  it('caps an over-long human branchName at 120 characters', async () => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateBranchChannel('branch_01', 'Z'.repeat(200), {
      id: 'usr_a',
      name: 'Agent A',
    });

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.branchName).toBe('Z'.repeat(120));
    expect(payload.title).toBe(`${'Z'.repeat(120)} Operations Hub`);
    expect(JSON.stringify(payload)).not.toContain('@');
  });

  it('never persists an email, a uid or whitespace from a direct DM caller', async () => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateDirectDm(
      { id: 'usr_a', name: 'uid_raw_value' },
      { id: 'usr_b', name: '   ' }
    );

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.participantNames).toEqual({
      usr_a: 'Staff Member',
      usr_b: 'Customer',
    });
    expect(payload.title).toBe('Staff Member & Customer');
    expect(payload.participantIds).toEqual(['usr_a', 'usr_b']);
    for (const value of Object.values(payload.participantNames as Record<string, string>)) {
      expect(value).not.toContain('@');
      expect(value).not.toBe('uid_raw_value');
      expect(value).not.toBe('usr_a');
      expect(value).not.toBe('usr_b');
    }
  });

  it('honours explicitly supplied roles for caller-supplied names', async () => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateDirectDm(
      { id: 'usr_a', name: 'Stored Admin Name', role: 'brand_owner' },
      { id: 'usr_b', name: 'Stored Support Name', role: 'support' }
    );

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.participantNames).toEqual({
      usr_a: 'Stored Admin Name',
      usr_b: 'Stored Support Name',
    });
    expect(payload.title).toBe('Stored Admin Name & Stored Support Name');
  });

  it('falls back to the supplied roles when caller names are blank', async () => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateDirectDm(
      { id: 'usr_a', name: '  ', role: 'developer' },
      { id: 'usr_b', name: '', role: 'support' }
    );

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.participantNames).toEqual({ usr_a: 'Staff Member', usr_b: 'Support' });
  });

  it.each([
    '550e8400-e29b-41d4-a716-446655440000', // v4
    '1e8e8400-e29b-61d4-a716-446655440000', // v6
    '018f8400-e29b-71d4-a716-446655440000', // v7
    '00000000-0000-0000-0000-000000000000', // nil
  ])('treats a hyphenated UUID (%s) as an id, not a display name', async (name) => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateDirectDm(
      { id: 'usr_a', name },
      { id: 'usr_b', name: 'Other Person' }
    );

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.participantNames).toEqual({
      usr_a: 'Staff Member',
      usr_b: 'Other Person',
    });
    expect(payload.title).toBe('Staff Member & Other Person');
    expect(JSON.stringify(payload.participantNames)).not.toContain(name);
  });

  it.each([
    ['Venkatanarasimharaju', 'Venkatanarasimharaju'],
    ['Abcdefghij1234567890', 'Staff Member'],
  ])('applies the long-name shape rule to %s', async (name, expected) => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.getOrCreateDirectDm(
      { id: 'usr_a', name },
      { id: 'usr_b', name: 'Other Person' }
    );

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.participantNames).toEqual({ usr_a: expected, usr_b: 'Other Person' });
    expect(payload.title).toBe(`${expected} & Other Person`);
  });
});

/**
 * Only a rejection that can mean "the document does not exist" may arm the
 * create. Everything else is a transport or unknown failure: attempting a
 * setDoc then would overwrite an existing thread for a role whose update rule
 * is unmasked (brand owner / developer), resetting createdAt and clobbering
 * membership.
 */
describe('thread create is gated on a missing-document signal', () => {
  const missingDocumentSignals: Array<string | number> = [
    'permission-denied',
    'not-found',
    'failed-precondition',
    // Numeric gRPC status forms of the same three conditions.
    7,
    5,
    9,
  ];

  const transientSignals: Array<string | number> = [
    'unavailable',
    'deadline-exceeded',
    'aborted',
    // Numeric gRPC forms: 14 UNAVAILABLE, 4 DEADLINE_EXCEEDED, 10 ABORTED.
    14,
    4,
    10,
  ];

  const replyParams = {
    chatId: 'dm_usr_a_usr_b',
    senderId: 'usr_a',
    senderName: 'Agent A',
    senderRole: 'branch_owner' as UserRole,
    text: 'hello',
    threadInfo: {
      type: 'direct_dm' as const,
      title: 'Agent A & Agent B',
      participantIds: ['usr_a', 'usr_b'],
      participantNames: { usr_a: 'Agent A', usr_b: 'Agent B' },
    },
  };

  it.each(missingDocumentSignals)(
    'sendMessage attempts the create after a %s update rejection',
    async (code) => {
      firestore.updateDoc.mockRejectedValueOnce(firestoreError(code));

      await expect(chatService.sendMessage(replyParams)).resolves.toBe('msg_new');

      expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
      expect(firestore.setDoc).toHaveBeenCalledTimes(1);
      expect(firestore.addDoc).toHaveBeenCalledTimes(1);
    }
  );

  it.each(transientSignals)(
    'sendMessage rethrows a transient %s update rejection WITHOUT creating or replying',
    async (code) => {
      const failure = firestoreError(code);
      firestore.updateDoc.mockRejectedValueOnce(failure);

      await expect(chatService.sendMessage(replyParams)).rejects.toBe(failure);

      expect(firestore.updateDoc).toHaveBeenCalledTimes(1);
      // No create: a transient update failure is not evidence the thread is
      // missing, and an unmerged setDoc would overwrite it.
      expect(firestore.setDoc).not.toHaveBeenCalled();
      expect(firestore.addDoc).not.toHaveBeenCalled();
    }
  );

  it('rethrows a code-less unknown update failure without creating', async () => {
    const failure = new Error('transport exploded');
    firestore.updateDoc.mockRejectedValueOnce(failure);

    await expect(chatService.sendMessage(replyParams)).rejects.toBe(failure);

    expect(firestore.setDoc).not.toHaveBeenCalled();
    expect(firestore.addDoc).not.toHaveBeenCalled();
  });

  it.each(transientSignals)(
    'getOrCreateBranchChannel rethrows a transient %s probe rejection WITHOUT creating',
    async (code) => {
      const failure = firestoreError(code);
      firestore.getDoc.mockRejectedValueOnce(failure);

      await expect(
        chatService.getOrCreateBranchChannel('branch_01', 'Surat', {
          id: 'usr_a',
          name: 'Agent A',
        })
      ).rejects.toBe(failure);

      expect(firestore.updateDoc).not.toHaveBeenCalled();
      expect(firestore.setDoc).not.toHaveBeenCalled();
    }
  );

  it.each(transientSignals)(
    'getOrCreateDirectDm rethrows a transient %s probe rejection WITHOUT creating',
    async (code) => {
      const failure = firestoreError(code);
      firestore.getDoc.mockRejectedValueOnce(failure);

      await expect(
        chatService.getOrCreateDirectDm(
          { id: 'usr_a', name: 'Agent A' },
          { id: 'usr_b', name: 'Agent B' }
        )
      ).rejects.toBe(failure);

      expect(firestore.updateDoc).not.toHaveBeenCalled();
      expect(firestore.setDoc).not.toHaveBeenCalled();
    }
  );
});

/**
 * New verified-identity contract: `senderRole` comes from the signed-in
 * record (never the caller param), unverified senders fail closed, and a
 * branch channel may only be opened for an assigned branch.
 */
describe('verified sender identity (new contract)', () => {
  it('ignores a forged caller senderRole and writes the signed-in role', async () => {
    signInAs('usr_a', 'branch_owner', ['branch_01']);

    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: '   ',
      senderRole: 'brand_owner',
      text: 'hello',
    });

    const message = callPayload(firestore.addDoc.mock.calls);
    expect(message.senderRole).toBe('branch_owner');
    // Blank-name fallback follows the verified role, not the forged param.
    expect(message.senderName).toBe('Staff Member');
    expect(callPayload(firestore.updateDoc.mock.calls).lastMessageSender).toBe('Staff Member');
  });

  it('fails closed with no verified record instead of trusting caller senderRole', async () => {
    signedInState.user = null;
    // getDoc default (exists: false) means no admins/{uid} record either.

    await expect(
      chatService.sendMessage({
        chatId: 'dm_usr_a_usr_b',
        senderId: 'usr_a',
        senderName: 'Agent A',
        senderRole: 'brand_owner',
        text: 'hello',
      })
    ).rejects.toThrow('no verified user record');

    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).not.toHaveBeenCalled();
    expect(firestore.addDoc).not.toHaveBeenCalled();
  });

  it('refuses getOrCreateBranchChannel for a branch the signed-in user is not assigned to', async () => {
    signInAs('usr_a', 'branch_owner', ['branch_02']);

    await expect(
      chatService.getOrCreateBranchChannel('branch_01', 'Surat', { id: 'usr_a', name: 'Agent A' })
    ).rejects.toThrow("caller is not assigned to branch 'branch_01'");

    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it('refuses getOrCreateDirectDm when the signed-in caller is not a participant', async () => {
    signInAs('usr_outsider', 'branch_owner', ['branch_01']);

    await expect(
      chatService.getOrCreateDirectDm(
        { id: 'usr_a', name: 'Agent A' },
        { id: 'usr_b', name: 'Agent B' }
      )
    ).rejects.toThrow(/permission-denied: caller 'usr_outsider' is not a participant/);

    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it('fails closed for getOrCreateDirectDm with no verified caller record', async () => {
    signedInState.user = null;
    // getDoc default (exists: false): no admins/{uid} record for either id.

    await expect(
      chatService.getOrCreateDirectDm(
        { id: 'usr_a', name: 'Agent A' },
        { id: 'usr_b', name: 'Agent B' }
      )
    ).rejects.toThrow('no verified user record');

    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it.each([
    [{ id: '', name: 'Agent A' }, { id: 'usr_b', name: 'Agent B' }],
    [{ id: '  ', name: 'Agent A' }, { id: 'usr_b', name: 'Agent B' }],
    [{ id: 'usr_a', name: 'Agent A' }, { id: '', name: 'Agent B' }],
    [{ id: 'usr_a', name: 'Agent A' }, { id: 'usr_a', name: 'Agent A Again' }],
  ])('rejects invalid DM participant ids (%j)', async (userA, userB) => {
    await expect(chatService.getOrCreateDirectDm(userA, userB)).rejects.toThrow(/participant/);

    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it('creates a missing DM when the probe read is denied as missing, with init metadata', async () => {
    firestore.getDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await expect(
      chatService.getOrCreateDirectDm(
        { id: 'usr_a', name: 'Agent A' },
        { id: 'usr_b', name: 'Agent B' }
      )
    ).resolves.toBe('dm_usr_a_usr_b');

    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(callPayload(firestore.setDoc.mock.calls)).toMatchObject({
      lastMessageText: 'Direct conversation initialized',
      lastMessageSender: 'Agent A',
    });
  });
});

/**
 * Atomicity + reserved-name contract: thread metadata commits BEFORE the
 * message is written, so a thread failure reports failure with nothing
 * delivered (a retry cannot duplicate the message); and a created thread
 * never carries a reserved role label as the CALLER's participant name,
 * which the create rule (`profileNameIsReserved`) rejects.
 */
describe('sendMessage commits thread metadata before the message', () => {
  it('writes the reply update before the message on an existing thread', async () => {
    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: 'Agent A',
      senderRole: 'branch_owner',
      text: 'hello',
    });

    expect(firestore.updateDoc.mock.invocationCallOrder[0]).toBeLessThan(
      firestore.addDoc.mock.invocationCallOrder[0]
    );
  });

  it('creates a missing thread before writing the message', async () => {
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: 'Agent A',
      senderRole: 'branch_owner',
      text: 'hello',
    });

    expect(firestore.setDoc.mock.invocationCallOrder[0]).toBeLessThan(
      firestore.addDoc.mock.invocationCallOrder[0]
    );
  });

  it('sanitises a reserved caller label from a supplied threadInfo on create, keeping the message senderName', async () => {
    signInAs('usr_a', 'support', []);
    firestore.updateDoc.mockRejectedValueOnce(firestoreError('permission-denied'));

    await chatService.sendMessage({
      chatId: 'dm_usr_a_usr_b',
      senderId: 'usr_a',
      senderName: '',
      senderRole: 'support',
      text: 'hello',
      threadInfo: {
        type: 'direct_dm',
        title: 'Support & Customer',
        participantIds: ['usr_a', 'usr_b'],
        participantNames: { usr_a: 'Support', usr_b: 'Customer' },
      },
    });

    const created = callPayload(firestore.setDoc.mock.calls);
    expect(created.participantNames).toEqual({ usr_a: 'Support', usr_b: 'Customer' });
    // The message/lastMessageSender fallback label is rule-legal and unchanged.
    expect(callPayload(firestore.addDoc.mock.calls).senderName).toBe('Support');
    expect(created.lastMessageSender).toBe('Support');
  });

  it("makes only the caller's DM participant name create-safe when the caller is the second participant", async () => {
    signInAs('usr_b', 'customer', []);

    await chatService.getOrCreateDirectDm({ id: 'usr_a', name: '' }, { id: 'usr_b', name: '' });

    const payload = callPayload(firestore.setDoc.mock.calls);
    expect(payload.participantNames).toEqual({ usr_a: 'Staff Member', usr_b: 'Customer' });
    expect(payload.title).toBe('Staff Member & Customer');
  });
});
