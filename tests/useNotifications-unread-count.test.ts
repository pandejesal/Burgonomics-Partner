import { beforeEach, describe, expect, it, vi } from 'vitest';

// 50-doc display list (40 unread) vs 80-doc inbox (16 read => 64 unread):
// the badge must show the server total markAllAsRead acts on, not 40.
const state = vi.hoisted(() => ({
  queries: [] as Array<{ queryKey: unknown[]; queryFn: () => Promise<unknown> }>,
  aggregateCalls: [] as unknown[],
  batchSets: [] as Array<{ ref: unknown; data: unknown; options: unknown }>,
  invalidations: [] as unknown[][],
  countQueryError: false,
  list: Array.from({ length: 50 }, (_, i) => ({
    id: `n${i}`,
    read: i < 10,
  })),
  markAllDocs: [
    { data: () => ({ read: false }), ref: { id: 'r1' } },
    { data: () => ({}), ref: { id: 'r2' } },
    { data: () => ({ read: true }), ref: { id: 'r3' } },
  ],
}));

vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'uid_1' } }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  query: (...constraints: unknown[]) => ({ constraints }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  orderBy: vi.fn(),
  limit: vi.fn(),
  getDocs: async () => ({ docs: state.markAllDocs }),
  doc: vi.fn(),
  updateDoc: vi.fn(async () => undefined),
  writeBatch: () => ({
    set: (ref: unknown, data: unknown, options: unknown) => {
      state.batchSets.push({ ref, data, options });
    },
    commit: vi.fn(async () => undefined),
  }),
  Timestamp: { now: () => ({ __ts: 'now' }) },
  count: () => ({ agg: 'count' }),
  getAggregateFromServer: async (q: { constraints?: Array<{ field?: string }> }) => {
    state.aggregateCalls.push(q);
    const isReadQuery = q?.constraints?.some((c) => c?.field === 'read') ?? false;
    return { data: () => (isReadQuery ? { readTotal: 16 } : { total: 80 }) };
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: {
    queryKey: unknown[];
    queryFn: () => Promise<unknown>;
  }) => {
    state.queries.push(options);
    const isCountQuery = options.queryKey[0] === 'notifications-unread-count';
    return {
      data: isCountQuery
        ? state.countQueryError
          ? undefined
          : { total: 80, unread: 64 }
        : state.list,
      isLoading: false,
      isError: isCountQuery ? state.countQueryError : false,
      error: isCountQuery && state.countQueryError ? new Error('aggregate unavailable') : null,
    };
  },
  useQueryClient: () => ({
    invalidateQueries: ({ queryKey }: { queryKey: unknown[] }) => {
      state.invalidations.push(queryKey);
    },
  }),
  useMutation: (options: {
    mutationFn: (vars: never) => Promise<unknown>;
    onMutate?: () => Promise<unknown>;
    onSuccess?: (...args: never[]) => void;
    onSettled?: (...args: never[]) => void;
  }) => ({
    mutateAsync: async (vars: never) => {
      const context = options.onMutate ? await options.onMutate() : undefined;
      const result = await options.mutationFn(vars);
      options.onSuccess?.(result as never, vars, context as never);
      options.onSettled?.(result as never, null as never, vars, context as never);
      return result;
    },
    mutate: vi.fn(),
    isPending: false,
  }),
}));

import { updateDoc } from 'firebase/firestore';
import { useNotifications } from '@/hooks/useNotifications';

beforeEach(() => {
  state.queries.length = 0;
  state.aggregateCalls.length = 0;
  state.batchSets.length = 0;
  state.invalidations.length = 0;
  state.countQueryError = false;
  vi.mocked(updateDoc).mockClear();
});

describe('useNotifications unreadCount — server count, capped list aside', () => {
  it('badge uses the server count (64), not the 40 unread in the 50-doc list', () => {
    const hook = useNotifications();
    expect(hook.unreadCount).toBe(64);
    expect(hook.unreadCountDegraded).toBe(false);
    expect(hook.inboxTotal).toBe(80);
    expect(hook.inboxCapped).toBe(true);
  });

  it('flags the badge as degraded when the aggregate rejects, instead of presenting the list count as the total', () => {
    state.countQueryError = true;
    const hook = useNotifications();
    // The 50-doc window holds 40 unread rows; that is only a lower bound.
    expect(hook.unreadCount).toBe(40);
    expect(hook.unreadCountDegraded).toBe(true);
    expect(hook.inboxTotal).toBeUndefined();
    expect(hook.inboxCapped).toBe(false);
  });

  it('count queryFn computes total − read===true via getAggregateFromServer', async () => {
    useNotifications();
    const countQuery = state.queries.find(
      (q) => q.queryKey[0] === 'notifications-unread-count',
    );
    await expect(countQuery?.queryFn()).resolves.toEqual({ total: 80, unread: 64 });
    expect(state.aggregateCalls).toHaveLength(2);
    expect(
      state.aggregateCalls.some((q) =>
        (q as { constraints?: Array<{ field?: string; op?: string; value?: unknown }> })
          .constraints?.some(
            (c) => c?.field === 'read' && c?.op === '==' && c?.value === true,
          ),
      ),
    ).toBe(true);
  });

  it('markAllAsRead updates unread docs per-document (no zombie create) and invalidates the count', async () => {
    const { markAllAsRead } = useNotifications();
    await markAllAsRead.mutateAsync(undefined as never);
    // Per-doc updateDoc (never batch set-merge, which recreates deleted docs
    // as {read,readAt} zombies). Missing-`read` doc (r2) is marked too; read
    // doc (r3) is skipped.
    const calls = vi.mocked(updateDoc).mock.calls;
    expect(calls.map((c) => (c[0] as { id?: string })?.id)).toEqual(['r1', 'r2']);
    expect(calls.every((c) => (c[1] as { read?: boolean })?.read === true)).toBe(true);
    expect(state.batchSets).toHaveLength(0);
    expect(state.invalidations).toContainEqual(['notifications', 'uid_1']);
    expect(state.invalidations).toContainEqual([
      'notifications-unread-count',
      'uid_1',
    ]);
  });
});
