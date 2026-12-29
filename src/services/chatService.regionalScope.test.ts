/**
 * Regional-manager chat read scope ↔ Firestore rules contract.
 *
 * Calls the REAL `chatService` with only the Firebase boundary faked. The
 * regional scope must come from the server-owned `admins/{uid}` registry —
 * never from session `cityIds`, a forged `branchIds` argument, or a cached
 * registry snapshot — and must read one deterministic `channel_<branchId>` doc
 * per assigned branch (rules deny a `branchId in` collection LIST for this role).
 * Message reads stay room-path listeners: once the parent is readable, no
 * client-side membership gate may block the regional caller.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatThread, UserRole } from '@/types';

type MockRef = { __ref: string };

const firestore = vi.hoisted(() => ({
  collection: vi.fn((...args: unknown[]) => ({ __ref: 'collection', path: args.join('/') })),
  doc: vi.fn((...args: unknown[]) => ({ __ref: 'doc', path: args.join('/') })),
  query: vi.fn((...args: unknown[]) => ({ __ref: 'query', path: args.join('/') })),
  where: vi.fn((field: unknown, op: unknown, value: unknown) => ({ field, op, value })),
  orderBy: vi.fn((field: unknown, direction: unknown) => ({ field, direction })),
  limit: vi.fn((count: unknown) => ({ count })),
  onSnapshot: vi.fn(),
  // Read-subscription tests: any write is a contract violation.
  addDoc: vi.fn((): void => {
    throw new Error('addDoc must not be called by a read subscription');
  }),
  setDoc: vi.fn((): void => {
    throw new Error('setDoc must not be called by a read subscription');
  }),
  updateDoc: vi.fn((): void => {
    throw new Error('updateDoc must not be called by a read subscription');
  }),
  Timestamp: {
    now: () => ({ toMillis: () => 0, toDate: () => new Date(0) }),
  },
}));

vi.mock('firebase/firestore', () => firestore);
vi.mock('@/config/firebase', () => ({ db: { __ref: 'db' } }));

const { chatService } = await import('./chatService');

interface Listener {
  readonly ref: unknown;
  readonly next: (snapshot: unknown) => void;
  readonly error?: (error: unknown) => void;
  readonly unsubscribe: ReturnType<typeof vi.fn>;
}

const listeners: Listener[] = [];

function refKind(ref: unknown): string {
  if (typeof ref === 'object' && ref !== null && '__ref' in ref) {
    const value = (ref as MockRef).__ref;
    return typeof value === 'string' ? value : '';
  }
  return '';
}

function refPath(ref: unknown): string {
  if (typeof ref === 'object' && ref !== null && 'path' in ref) {
    const value = (ref as { path?: unknown }).path;
    return typeof value === 'string' ? value : '';
  }
  return '';
}

function registryListeners(): Listener[] {
  return listeners.filter(
    (listener) => refKind(listener.ref) === 'doc' && refPath(listener.ref).includes('/admins/')
  );
}

function branchListeners(): Listener[] {
  return listeners.filter(
    (listener) => refKind(listener.ref) === 'doc' && refPath(listener.ref).includes('/chats/')
  );
}

function fireRegistry(
  data: Record<string, unknown> | null,
  metadata: { fromCache: boolean; hasPendingWrites: boolean } = {
    fromCache: false,
    hasPendingWrites: false,
  }
): void {
  const listener = registryListeners().at(-1);
  if (!listener) throw new Error('Expected an admins/{uid} registry listener');
  listener.next({ exists: () => data !== null, data: () => data, metadata });
}

function fireChannel(
  branchId: string,
  data: Record<string, unknown> | null,
  listenerIndex?: number
): void {
  const listener =
    listenerIndex !== undefined
      ? branchListeners()[listenerIndex]
      : branchListeners().find((entry) => refPath(entry.ref).endsWith(`/channel_${branchId}`));
  if (!listener) throw new Error(`Expected a channel_${branchId} doc listener`);
  listener.next({
    id: `channel_${branchId}`,
    exists: () => data !== null,
    data: () => data ?? undefined,
  });
}

function fireMessages(rows: Array<{ id: string; data: Record<string, unknown> }>): void {
  const listener = listeners.at(-1);
  if (!listener) throw new Error('Expected a messages listener');
  listener.next({ docs: rows.map((row) => ({ id: row.id, data: () => row.data })) });
}

function timestamp(millis: number): { toMillis: () => number } {
  return { toMillis: () => millis };
}

beforeEach(() => {
  vi.clearAllMocks();
  listeners.length = 0;
  firestore.onSnapshot.mockReset().mockImplementation((...args: unknown[]) => {
    const [ref, nextOrOptions, nextOrError, errorArg] = args;
    const hasOptions = typeof nextOrOptions !== 'function';
    const listener: Listener = {
      ref,
      next: (hasOptions ? nextOrError : nextOrOptions) as (snapshot: unknown) => void,
      error: (hasOptions ? errorArg : nextOrError) as ((error: unknown) => void) | undefined,
      unsubscribe: vi.fn(),
    };
    listeners.push(listener);
    return listener.unsubscribe;
  });
});

describe('subscribeToThreads regional_manager registry scope', () => {
  const branches = Array.from({ length: 12 }, (_, index) => `branch_${index + 1}`);

  it('reads admins/{uid}, subscribes one doc listener per channel_<branchId> and never filters by participant or branchId-in', () => {
    const onThreads = vi.fn<(threads: ChatThread[]) => void>();
    const onError = vi.fn<(message: string, code?: string) => void>();

    chatService.subscribeToThreads(
      'usr_regional',
      'regional_manager' as UserRole,
      // Forged/session values must never become the subscription scope.
      ['forged_session_branch'],
      onThreads,
      onError
    );

    expect(firestore.doc).toHaveBeenCalledWith(expect.anything(), 'admins', 'usr_regional');
    expect(firestore.where).not.toHaveBeenCalled();
    expect(onThreads).not.toHaveBeenCalled();

    fireRegistry({ role: 'regional_manager', branchIds: branches });

    expect(firestore.where).not.toHaveBeenCalled();
    expect(firestore.query).not.toHaveBeenCalled();
    expect(firestore.orderBy).not.toHaveBeenCalled();
    expect(firestore.limit).not.toHaveBeenCalled();
    for (const branchId of branches) {
      expect(firestore.doc).toHaveBeenCalledWith(expect.anything(), 'chats', `channel_${branchId}`);
    }
    expect(firestore.doc).not.toHaveBeenCalledWith(
      expect.anything(),
      'chats',
      expect.stringContaining('forged_session_branch')
    );
    const subscribedPaths = branchListeners().map((listener) => refPath(listener.ref).split('/chats/')[1]);
    expect(branchListeners()).toHaveLength(12);
    expect(subscribedPaths).toEqual(branches.map((branchId) => `channel_${branchId}`));
    expect(onError).not.toHaveBeenCalled();
  });

  it('also tears down the registry listener and all branch doc listeners when the returned unsubscribe is called', () => {
    const unsubscribe = chatService.subscribeToThreads(
      'usr_regional',
      'regional_manager' as UserRole,
      [],
      vi.fn(),
      vi.fn()
    );

    fireRegistry({ role: 'regional_manager', branchIds: branches });
    expect(listeners).toHaveLength(13);

    unsubscribe();
    unsubscribe();
    expect(listeners.every((listener) => listener.unsubscribe.mock.calls.length === 1)).toBe(true);
  });

  it('merges per-branch doc snapshots, excludes missing docs and sorts client-side', () => {
    const onThreads = vi.fn<(threads: ChatThread[]) => void>();
    chatService.subscribeToThreads(
      'usr_regional',
      'regional_manager' as UserRole,
      [],
      onThreads,
      vi.fn()
    );
    fireRegistry({ role: 'regional_manager', branchIds: branches });

    expect(branchListeners()).toHaveLength(12);

    // Only branch_2 has emitted so far: deliver it immediately, before other branches fire.
    fireChannel('branch_2', { branchId: 'branch_2', lastMessageAt: timestamp(200) });
    expect(onThreads).toHaveBeenCalledTimes(1);
    expect(onThreads.mock.calls[0][0].map((thread) => thread.id)).toEqual(['channel_branch_2']);

    fireChannel('branch_1', { branchId: 'branch_1', lastMessageAt: timestamp(100) });
    expect(onThreads).toHaveBeenCalledTimes(2);
    expect(onThreads.mock.calls[1][0].map((thread) => thread.id)).toEqual([
      'channel_branch_2',
      'channel_branch_1',
    ]);

    // A branch whose `channel_<branchId>` doc does not exist contributes nothing — never a fake row.
    fireChannel('branch_11', null);
    expect(onThreads.mock.calls.at(-1)?.[0].map((thread) => thread.id)).toEqual([
      'channel_branch_2',
      'channel_branch_1',
    ]);

    // Re-emitting an existing branch doc with a newer timestamp re-sorts the merged list in place.
    fireChannel('branch_1', {
      branchId: 'branch_1',
      lastMessageAt: timestamp(100),
      updatedAt: timestamp(300),
    });
    const merged = onThreads.mock.calls.at(-1)?.[0] ?? [];
    expect(merged.map((thread) => thread.id)).toEqual([
      'channel_branch_1',
      'channel_branch_2',
    ]);
    expect(new Set(merged.map((thread) => thread.id)).size).toBe(2);
    expect(merged[0].lastMessageAt?.toMillis()).toBe(100);

    // A previously present channel doc being deleted drops it from the merged list.
    fireChannel('branch_1', null);
    expect(onThreads.mock.calls.at(-1)?.[0].map((thread) => thread.id)).toEqual([
      'channel_branch_2',
    ]);
  });

  it.each([
    { label: 'a missing registry', data: null, metadata: { fromCache: false, hasPendingWrites: false } },
    {
      label: 'a cached registry',
      data: { role: 'regional_manager', branchIds: ['branch_1'] },
      metadata: { fromCache: true, hasPendingWrites: false },
    },
    {
      label: 'a pending-write registry',
      data: { role: 'regional_manager', branchIds: ['branch_1'] },
      metadata: { fromCache: false, hasPendingWrites: true },
    },
    {
      label: 'a registry with the wrong role',
      data: { role: 'support', branchIds: ['branch_1'] },
      metadata: { fromCache: false, hasPendingWrites: false },
    },
    {
      label: 'an empty registry branch scope',
      data: { role: 'regional_manager', branchIds: [] },
      metadata: { fromCache: false, hasPendingWrites: false },
    },
    {
      label: 'a registry with malformed branch ids',
      data: { role: 'regional_manager', branchIds: ['branch_1', 7] },
      metadata: { fromCache: false, hasPendingWrites: false },
    },
  ])('fails closed with an empty list and no branch listener for $label', ({ data, metadata }) => {
    const onThreads = vi.fn<(threads: ChatThread[]) => void>();
    const onError = vi.fn<(message: string, code?: string) => void>();

    chatService.subscribeToThreads(
      'usr_regional',
      'regional_manager' as UserRole,
      ['forged_session_branch'],
      onThreads,
      onError
    );
    fireRegistry(data, metadata);

    expect(onThreads).toHaveBeenCalledTimes(1);
    expect(onThreads).toHaveBeenCalledWith([]);
    expect(firestore.query).not.toHaveBeenCalled();
    expect(firestore.where).not.toHaveBeenCalled();
    expect(firestore.orderBy).not.toHaveBeenCalled();
    expect(firestore.doc).toHaveBeenCalledTimes(1);
    expect(firestore.doc).toHaveBeenCalledWith(expect.anything(), 'admins', 'usr_regional');
    expect(branchListeners()).toHaveLength(0);
    // Fail closed, but the UI must NOT be told this is a verified empty hub:
    // the registry may still be pending.
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][1]).toBe('scope_pending');
  });

  it.each([
    { role: 'brand_owner' as UserRole, limit: 30 },
    { role: 'developer' as UserRole, limit: 30 },
  ])('keeps the global $role query ordered by updatedAt', ({ role, limit: expectedLimit }) => {
    chatService.subscribeToThreads('usr_global', role, [], vi.fn(), vi.fn());

    expect(firestore.doc).not.toHaveBeenCalled();
    expect(firestore.orderBy).toHaveBeenCalledWith('updatedAt', 'desc');
    expect(firestore.orderBy).not.toHaveBeenCalledWith('lastMessageAt', expect.anything());
    expect(firestore.limit).toHaveBeenCalledWith(expectedLimit);
    expect(firestore.where).not.toHaveBeenCalled();
  });

  it('keeps the support query ordered by updatedAt', () => {
    chatService.subscribeToThreads('usr_support', 'support' as UserRole, [], vi.fn(), vi.fn());

    expect(firestore.doc).not.toHaveBeenCalled();
    expect(firestore.where).toHaveBeenCalledWith('participantIds', 'array-contains', 'support_team');
    expect(firestore.limit).toHaveBeenCalledWith(30);
    expect(firestore.orderBy).toHaveBeenCalledWith('updatedAt', 'desc');
    expect(firestore.orderBy).not.toHaveBeenCalledWith('lastMessageAt', expect.anything());
  });

  it.each(['branch_owner', 'branch_staff'] as UserRole[])(
    'keeps the %s query on uid membership unchanged',
    (role) => {
      chatService.subscribeToThreads('usr_branch', role, [], vi.fn(), vi.fn());

      expect(firestore.doc).not.toHaveBeenCalled();
      expect(firestore.where).toHaveBeenCalledWith('participantIds', 'array-contains', 'usr_branch');
      expect(firestore.limit).toHaveBeenCalledWith(50);
      expect(firestore.orderBy).toHaveBeenCalledWith('updatedAt', 'desc');
      expect(firestore.orderBy).not.toHaveBeenCalledWith('lastMessageAt', expect.anything());
    }
  );
});

describe('subscribeToMessages for a regional-visible channel', () => {
  it('subscribes by room path with no client-side membership gate and delivers messages', () => {
    const onMessages = vi.fn<(messages: ChatMessage[]) => void>();
    const onError = vi.fn<(message: string, code?: string) => void>();

    chatService.subscribeToMessages('channel_branch_1', onMessages, onError);

    expect(firestore.collection).toHaveBeenCalledWith(
      expect.anything(),
      'chats',
      'channel_branch_1',
      'messages'
    );
    expect(firestore.doc).not.toHaveBeenCalled();
    expect(firestore.where).not.toHaveBeenCalled();
    expect(firestore.orderBy).toHaveBeenCalledWith('createdAt', 'desc');
    expect(firestore.limit).toHaveBeenCalledWith(50);

    fireMessages([
      { id: 'm2', data: { chatId: 'channel_branch_1', text: 'newer' } },
      { id: 'm1', data: { chatId: 'channel_branch_1', text: 'older' } },
    ]);

    expect(onMessages).toHaveBeenCalledTimes(1);
    expect(onMessages.mock.calls[0][0].map((message) => message.id)).toEqual(['m1', 'm2']);
    expect(onError).not.toHaveBeenCalled();
  });
});
