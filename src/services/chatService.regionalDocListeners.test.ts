/**
 * Regional-manager channel reads MUST be per-document listeners on
 * `chats/channel_<branchId>`, never a collection LIST query with
 * `where('branchId', 'in', ...)`.
 *
 * Why: `firestore.rules` gates regional channel reads with
 * `chatChannelIdMatches(chatId, resource.data.branchId)`, which checks
 * `roomId == 'channel_' + branchId`. On a single-document `get`/`listen`,
 * `{chatId}` is bound by the path and `resource.data.branchId` is evaluated on
 * the fetched doc, so the rule passes. On a collection LIST `{chatId}` is an
 * unbound path variable and Firestore rejects the whole query with
 * `permission-denied` ("Chat threads failed to load").
 *
 * Calls the REAL `chatService` with only the Firebase SDK boundary mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatThread } from '@/types';

type MockRef =
  | { __kind: 'collection'; segments: string[] }
  | { __kind: 'doc'; segments: string[] }
  | { __kind: 'query'; target: unknown };

const firestore = vi.hoisted(() => ({
  collection: vi.fn((...segments: unknown[]) => ({
    __kind: 'collection',
    segments: segments.filter((s): s is string => typeof s === 'string'),
  })),
  doc: vi.fn((...args: unknown[]) => ({
    __kind: 'doc',
    segments: args.filter((a): a is string => typeof a === 'string'),
  })),
  query: vi.fn((target: unknown, ..._constraints: unknown[]) => ({ __kind: 'query', target })),
  where: vi.fn((field: unknown, op: unknown, value: unknown) => ({ __kind: 'where', field, op, value })),
  orderBy: vi.fn((field: unknown, direction: unknown) => ({ __kind: 'orderBy', field, direction })),
  limit: vi.fn((count: unknown) => ({ __kind: 'limit', count })),
  onSnapshot: vi.fn(),
  addDoc: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  getDoc: vi.fn(),
  Timestamp: {
    now: () => ({ toMillis: () => 0, toDate: () => new Date(0) }),
  },
}));

vi.mock('firebase/firestore', () => firestore);
vi.mock('@/config/firebase', () => ({ db: { __kind: 'db' } }));

const { chatService } = await import('./chatService');

interface DocListener {
  readonly docPath: string[];
  readonly isRegistry: boolean;
  readonly next: (snapshot: unknown) => void;
  readonly error: (error: unknown) => void;
  readonly unsubscribe: ReturnType<typeof vi.fn>;
}

let listeners: DocListener[] = [];

function emitRegistry(branchIds: string[], uid = 'rm_uid'): void {
  const registry = listeners.filter((l) => l.isRegistry).at(-1);
  if (!registry) throw new Error('No registry listener registered');
  registry.next({
    id: uid,
    exists: () => true,
    data: () => ({ role: 'regional_manager', branchIds }),
    metadata: { fromCache: false, hasPendingWrites: false },
  });
}

function emitChannel(branchId: string, data: Record<string, unknown> | null): void {
  const docPath = ['chats', `channel_${branchId}`];
  const listener = listeners.find(
    (l) => !l.isRegistry && l.docPath.join('/') === docPath.join('/')
  );
  if (!listener) throw new Error(`No doc listener registered for ${docPath.join('/')}`);
  listener.next({
    id: docPath[1],
    exists: () => data !== null,
    data: () => data ?? undefined,
  });
}

function channelListeners(): DocListener[] {
  return listeners.filter((l) => !l.isRegistry);
}

function startRegional(
  sessionBranchIds: string[] = [],
  callback = vi.fn<(threads: ChatThread[]) => void>(),
  onError = vi.fn<(message: string, code?: string) => void>()
) {
  const unsubscribe = chatService.subscribeToThreads(
    'rm_uid',
    'regional_manager',
    sessionBranchIds,
    callback,
    onError
  );
  return { unsubscribe, callback, onError };
}

beforeEach(() => {
  vi.clearAllMocks();
  listeners = [];
  firestore.onSnapshot.mockImplementation((...args: unknown[]) => {
    const [ref, optionsOrNext, nextOrError, maybeError] = args;
    const hasOptions = typeof optionsOrNext !== 'function';
    const next = (hasOptions ? nextOrError : optionsOrNext) as (snapshot: unknown) => void;
    const error = (hasOptions ? maybeError : nextOrError) as (err: unknown) => void;
    const docRef = ref as MockRef;
    const segments = docRef.__kind === 'doc' ? docRef.segments : [];
    const isRegistry = segments.length === 2 && segments[0] === 'admins';
    const unsubscribe = vi.fn();
    listeners.push({ docPath: segments, isRegistry, next, error, unsubscribe });
    return unsubscribe;
  });
});

describe('regional channel subscription fans out one doc listener per channel_<branchId>', () => {
  it('uses doc(db, "chats", `channel_${branchId}`) per assigned branch and NO collection query/where', () => {
    const { callback, onError } = startRegional(['forged_session_branch']);
    emitRegistry(['b1', 'b2']);

    expect(firestore.doc).toHaveBeenCalledWith(expect.anything(), 'admins', 'rm_uid');
    expect(firestore.doc).toHaveBeenCalledWith(expect.anything(), 'chats', 'channel_b1');
    expect(firestore.doc).toHaveBeenCalledWith(expect.anything(), 'chats', 'channel_b2');
    // Never a collection-level `query`/`where('branchId', 'in', ...)` for regional threads.
    expect(firestore.query).not.toHaveBeenCalled();
    expect(firestore.where).not.toHaveBeenCalled();
    expect(firestore.orderBy).not.toHaveBeenCalled();
    expect(firestore.limit).not.toHaveBeenCalled();
    // Only the registry doc + the two deterministic channel docs are listened to:
    // non-channel docs (e.g. a DM with a `branchId` field) are never fetched.
    expect(channelListeners().map((l) => l.docPath.join('/'))).toEqual([
      'chats/channel_b1',
      'chats/channel_b2',
    ]);
    expect(callback).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('delivers partial results on the first branch snapshot, merges and sorts by recency on the second', () => {
    const { callback, onError } = startRegional();
    emitRegistry(['b1', 'b2']);

    emitChannel('b1', {
      type: 'branch_channel',
      title: 'Branch B1',
      branchId: 'b1',
      updatedAt: { toMillis: () => 1000 },
      lastMessageAt: { toMillis: () => 900 },
      createdAt: { toMillis: () => 100 },
    });

    expect(callback).toHaveBeenCalledTimes(1);
    const first = callback.mock.calls[0][0];
    expect(first.map((t) => t.id)).toEqual(['channel_b1']);
    expect(first[0].title).toBe('Branch B1');
    expect(first[0].branchId).toBe('b1');

    emitChannel('b2', {
      type: 'branch_channel',
      title: 'Branch B2',
      branchId: 'b2',
      updatedAt: { toMillis: () => 2000 },
      lastMessageAt: { toMillis: () => 500 },
      createdAt: { toMillis: () => 50 },
    });

    expect(callback).toHaveBeenCalledTimes(2);
    const merged = callback.mock.calls[1][0];
    expect(merged.map((t) => t.id)).toEqual(['channel_b2', 'channel_b1']);

    // Later update to b1 overtakes b2 using the shared sortThreadsByRecency comparator
    // (`updatedAt` preferred over `lastMessageAt`).
    emitChannel('b1', {
      type: 'branch_channel',
      title: 'Branch B1',
      branchId: 'b1',
      updatedAt: { toMillis: () => 3000, toDate: () => new Date(3000) },
      lastMessageAt: { toMillis: () => 900 },
    });
    expect(callback.mock.calls[2][0].map((t) => t.id)).toEqual(['channel_b1', 'channel_b2']);

    // A thread with no updatedAt falls back to lastMessageAt like every other scope.
    emitChannel('b1', {
      type: 'branch_channel',
      title: 'Branch B1',
      branchId: 'b1',
      lastMessageAt: { toMillis: () => 1500 },
    });
    expect(callback.mock.calls[3][0].map((t) => t.id)).toEqual(['channel_b2', 'channel_b1']);
    expect(onError).not.toHaveBeenCalled();
  });

  it('excludes nonexistent (`exists: false`) and later-deleted channel docs without fake rows', () => {
    const { callback } = startRegional();
    // 3 assigned branches; only b1 and b3 have channel docs.
    emitRegistry(['b1', 'b2', 'b3']);

    emitChannel('b1', { type: 'branch_channel', title: 'B1', branchId: 'b1', updatedAt: { toMillis: () => 10 } });
    emitChannel('b2', null);
    expect(callback).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: 'channel_b1' }),
    ]);

    emitChannel('b3', { type: 'branch_channel', title: 'B3', branchId: 'b3', updatedAt: { toMillis: () => 30 } });
    expect(callback.mock.calls.at(-1)?.[0].map((t) => t.id)).toEqual(['channel_b3', 'channel_b1']);

    // b3 doc is deleted: its snapshot must drop out, not remain cached or emit a placeholder.
    emitChannel('b3', null);
    expect(callback.mock.calls.at(-1)?.[0].map((t) => t.id)).toEqual(['channel_b1']);
    for (const call of callback.mock.calls) {
      for (const thread of call[0]) {
        expect(thread.id).not.toContain('b2');
        expect(thread.id).not.toContain('undefined');
      }
    }
  });

  it('fans out all unique assigned branchIds (well past 30, no 10-value chunk cap) and dedupes duplicates', () => {
    const branchIds = Array.from({ length: 35 }, (_, i) => `branch_${i}`);
    const { callback } = startRegional();
    emitRegistry([...branchIds, 'branch_0', 'branch_1']);

    expect(channelListeners()).toHaveLength(35);
    expect(firestore.doc).toHaveBeenCalledTimes(36); // 1 registry + 35 channels
    for (const branchId of branchIds) {
      expect(firestore.doc).toHaveBeenCalledWith(expect.anything(), 'chats', `channel_${branchId}`);
    }
    // Emit the last branch (would have been silently dropped under an un-chunked 10 cap).
    emitChannel('branch_34', { type: 'branch_channel', branchId: 'branch_34', updatedAt: { toMillis: () => 34 } });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0][0].map((t) => t.id)).toEqual(['channel_branch_34']);
  });

  it('returns ONE unsubscribe that unsubscribes the registry and every per-doc listener once (idempotent)', () => {
    const { unsubscribe, callback } = startRegional();
    emitRegistry(['b1', 'b2', 'b3']);
    expect(listeners).toHaveLength(4);

    unsubscribe();
    expect(listeners.every((l) => l.unsubscribe.mock.calls.length === 1)).toBe(true);

    unsubscribe();
    expect(listeners.every((l) => l.unsubscribe.mock.calls.length === 1)).toBe(true);

    // Late snapshots after teardown must not reach the caller.
    const lateNext = listeners[1].next;
    lateNext({ id: 'channel_b1', exists: () => true, data: () => ({}) });
    expect(callback).not.toHaveBeenCalled();
  });

  it('is safe to unsubscribe BEFORE the registry snapshot arrives (creates no branch listeners)', () => {
    const { unsubscribe, callback } = startRegional();
    expect(listeners).toHaveLength(1);
    expect(listeners[0].isRegistry).toBe(true);

    unsubscribe();
    expect(listeners[0].unsubscribe).toHaveBeenCalledTimes(1);

    emitRegistry(['b1', 'b2']);
    expect(channelListeners()).toHaveLength(0);
    expect(callback).not.toHaveBeenCalled();
  });

  it('routes a per-branch listener error to onError without breaking surviving branch listeners', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { callback, onError } = startRegional();
      emitRegistry(['b1', 'b2']);

      const b2Listener = channelListeners().find((l) => l.docPath[1] === 'channel_b2');
      if (!b2Listener) throw new Error('Missing channel_b2 listener');
      b2Listener.error(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0]).toBe('Missing or insufficient permissions.');
      expect(onError.mock.calls[0][1]).toBe('permission-denied');

      // Other branch listeners still deliver and merged callback still works.
      emitChannel('b1', { type: 'branch_channel', branchId: 'b1', updatedAt: { toMillis: () => 50 } });
      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback.mock.calls[0][0].map((t) => t.id)).toEqual(['channel_b1']);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('dedupes branchIds and ignores forged session branchIds when registry resolves cleanly', () => {
    startRegional(['session_only_branch']);
    emitRegistry(['b2', 'b1', 'b2']);
    expect(channelListeners().map((l) => l.docPath.join('/')).sort()).toEqual([
      'chats/channel_b1',
      'chats/channel_b2',
    ]);
  });
});
