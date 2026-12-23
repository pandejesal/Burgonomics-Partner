// @vitest-environment jsdom
/**
 * Inbox-path contract for useNotifications.
 *
 * The partner app's only inbox is `users/{uid}/notifications`: every server
 * writer (fcmClient.persistInboxDoc, fcm.service.markNotificationsRead) targets
 * that subcollection and firestore.rules denies client creates on the top-level
 * `notifications` collection. The hook used to query `collection(db,
 * 'notifications')` filtered by a `userId` field, so it read an empty
 * collection: the bell never lit and "Mark all as read" had nothing to update.
 *
 * These tests drive the REAL hook through React with the Firestore SDK faked at
 * the module boundary: `getDocs` answers from a path-keyed store, so a read of
 * the wrong collection yields an empty snapshot and the assertions below fail.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface StoredDoc {
  id: string;
  data: Record<string, unknown>;
}

interface QueryConstraint {
  kind: 'where' | 'orderBy' | 'limit';
  field?: string;
  value?: unknown;
  direction?: string;
  count?: number;
}

interface RecordedQuery {
  path: string[];
  constraints: QueryConstraint[];
}

const h = vi.hoisted(() => ({
  userHolder: { user: { id: 'staff_1' } as { id: string } | null },
  collections: new Map<string, StoredDoc[]>(),
  getDocsPaths: [] as string[][],
  queries: [] as RecordedQuery[],
  docPaths: [] as string[][],
  updates: [] as Array<{ path: string[]; data: Record<string, unknown> }>,
  // Doc ids whose updateDoc must reject not-found (deleted after the read).
  deletedIds: new Set<string>(),
}));

vi.mock('firebase/firestore', () => {
  const pathKey = (segments: string[]) => segments.join('/');

  return {
    collection: (_db: unknown, ...segments: string[]) => ({ kind: 'collection' as const, path: segments }),
    doc: (_db: unknown, ...segments: string[]) => {
      h.docPaths.push([...segments]);
      return { kind: 'doc' as const, path: segments };
    },
    query: (base: { path: string[] }, ...constraints: QueryConstraint[]) => ({
      kind: 'query' as const,
      base,
      constraints,
    }),
    where: (field: string, _operator: string, value: unknown) =>
      ({ kind: 'where' as const, field, value }) satisfies QueryConstraint,
    orderBy: (field: string, direction: string) =>
      ({ kind: 'orderBy' as const, field, direction }) satisfies QueryConstraint,
    limit: (count: number) => ({ kind: 'limit' as const, count }) satisfies QueryConstraint,
    getDocs: async (q: any) => {
      // The hook reads a query for the capped list and the raw collection for
      // mark-all's full scan; normalise both shapes.
      const basePath: string[] = q?.base?.path ?? q?.path ?? [];
      const constraints: QueryConstraint[] = q?.constraints ?? [];
      h.getDocsPaths.push([...basePath]);
      h.queries.push({ path: [...basePath], constraints });

      let docs = [...(h.collections.get(pathKey(basePath)) ?? [])];
      for (const constraint of constraints) {
        if (constraint.kind === 'where') {
          docs = docs.filter((entry) => entry.data[constraint.field as string] === constraint.value);
        }
      }
      const limitConstraint = constraints.find((constraint) => constraint.kind === 'limit');
      if (limitConstraint && typeof limitConstraint.count === 'number') {
        docs = docs.slice(0, limitConstraint.count);
      }

      return {
        docs: docs.map((entry) => ({
          id: entry.id,
          data: () => ({ ...entry.data }),
          ref: { kind: 'doc' as const, path: [...basePath, entry.id] },
        })),
      };
    },
    updateDoc: async (ref: { path: string[] }, data: Record<string, unknown>) => {
      const id = ref.path[ref.path.length - 1];
      if (h.deletedIds.has(id)) {
        throw Object.assign(new Error('No document to update'), { code: 'firebase/not-found' });
      }
      h.updates.push({ path: [...ref.path], data });
    },
    // markAllRead now writes per-doc updateDoc (allSettled); the batch stub
    // remains only so any stray batch path is recorded, never exercised.
    writeBatch: (_db: unknown) => ({
      update: (ref: { path: string[] }, data: Record<string, unknown>) => {
        h.updates.push({ path: [...ref.path], data });
      },
      set: (ref: { path: string[] }, data: Record<string, unknown>) => {
        h.updates.push({ path: [...ref.path], data });
      },
      commit: async () => {},
    }),
    Timestamp: { now: () => ({ __mockTimestamp: 'now' }) },
    getAggregateFromServer: async (q: any) => {
      const basePath: string[] = q?.base?.path ?? q?.path ?? [];
      const constraints: QueryConstraint[] = q?.constraints ?? [];
      let docs = [...(h.collections.get(pathKey(basePath)) ?? [])];
      for (const constraint of constraints) {
        if (constraint.kind === 'where') {
          docs = docs.filter((entry) => entry.data[constraint.field as string] === constraint.value);
        }
      }
      return {
        data: () => ({
          total: docs.length,
          readTotal: docs.filter((entry) => entry.data.read === true).length,
          count: docs.length,
        }),
      };
    },
    count: () => ({ __mockCount: true }),
  };
});

vi.mock('@/config/firebase', () => ({ db: { __mockDb: true } }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: h.userHolder.user }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { useNotifications } from '@/hooks/useNotifications';

type HookResult = ReturnType<typeof useNotifications>;

let latest: HookResult | null = null;

function Harness() {
  latest = useNotifications();
  return null;
}

const INBOX_PATH = ['users', 'staff_1', 'notifications'];

function seedInbox(docs: StoredDoc[]) {
  h.collections.set(INBOX_PATH.join('/'), docs);
}

function notificationDoc(id: string, read: boolean): StoredDoc {
  return {
    id,
    data: {
      // Server-written inbox shape: no `userId` field — the path is ownership.
      title: `Alert ${id}`,
      message: `Body ${id}`,
      type: 'order',
      purpose: 'operational',
      read,
      createdAt: { __mockTimestamp: id },
    },
  };
}

describe('useNotifications — inbox collection path', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    // TanStack Query's default scheduler is `setTimeout(cb, 0)`, a MACROTASK.
    // The previous harness drained only microtasks, so whether the success
    // notification (and its React update) ran before an assertion depended on
    // an unrelated timer yield — the observed ~50% failure. Schedule batches as
    // microtasks and wrap the notification in `act` so the commit is ordered
    // with the awaited fetch instead of racing it.
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((notify) => act(notify));
    h.userHolder.user = { id: 'staff_1' };
    h.collections.clear();
    h.getDocsPaths.length = 0;
    h.queries.length = 0;
    h.docPaths.length = 0;
    h.updates.length = 0;
    h.deletedIds.clear();
    latest = null;
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;
    client.clear();
    latest = null;
    // Restore the library defaults for anything else in this module graph.
    notifyManager.setNotifyFunction((notify) => notify());
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  });

  /**
   * Waits for the observable end state rather than a fixed number of ticks:
   * every query is idle AND the committed render already shows the cache's
   * rows. The old `flush(8)` was a bet on microtask depth; the probe showed
   * `status: "success"` with 1 cached row while the last committed render still
   * had `[]`, so the assertion was racing the notification batch.
   */
  async function waitForSettledCommit() {
    const signedIn = h.userHolder.user !== null;

    for (let attempt = 0; attempt < 50; attempt += 1) {
      const queries = client.getQueryCache().getAll();
      const hasQuery = queries.length > 0;
      const pending = queries.some((query) => query.state.fetchStatus !== 'idle');
      const cachedRows = queries.reduce(
        (total, query) => total + (Array.isArray(query.state.data) ? query.state.data.length : 0),
        0,
      );
      const committedRows = latest?.notifications.length ?? -1;

      if ((hasQuery || !signedIn) && !pending && committedRows === cachedRows) {
        return;
      }

      await act(async () => {
        await Promise.resolve();
      });
    }

    throw new Error(
      `useNotifications harness: query did not settle and commit; cache=${JSON.stringify(
        client.getQueryCache().getAll().map((query) => ({
          status: query.state.status,
          fetchStatus: query.state.fetchStatus,
        })),
      )} rendered=${latest?.notifications.length ?? -1}`,
    );
  }

  async function mount() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    await waitForSettledCommit();
    return latest!;
  }

  it('queries users/{uid}/notifications with the same ordering/limit and no userId filter', async () => {
    seedInbox([notificationDoc('n1', false), notificationDoc('n2', true)]);

    const hook = await mount();

    expect(hook.notifications.map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(hook.unreadCount).toBe(1);
    // Inbox documents carry no userId field; the hook must synthesise it from
    // the authenticated path so the public Notification type stays honest.
    expect(hook.notifications.every((n) => n.userId === 'staff_1')).toBe(true);

    expect(h.getDocsPaths.length).toBeGreaterThan(0);
    for (const path of h.getDocsPaths) {
      expect(path).toEqual(INBOX_PATH);
    }

    const readQuery = h.queries[0];
    expect(readQuery.path).toEqual(INBOX_PATH);
    expect(readQuery.constraints).toContainEqual({
      kind: 'orderBy',
      field: 'createdAt',
      direction: 'desc',
    });
    expect(readQuery.constraints).toContainEqual({ kind: 'limit', count: 50 });
    // A top-level `notifications` query filtered by `userId` can never match
    // this shape; the subcollection path makes the filter unnecessary.
    expect(readQuery.constraints.some((constraint) => constraint.kind === 'where')).toBe(false);
  });

  it('normalises the server type vocabulary at the read boundary and keeps targetId', async () => {
    const rawDoc = (id: string, type: string, targetId?: string): StoredDoc => ({
      id,
      data: {
        title: id,
        message: id,
        type,
        ...(targetId ? { targetId } : {}),
        read: false,
        createdAt: { __mockTimestamp: id },
      },
    });
    seedInbox([
      rawDoc('kot', 'NEW_KOT', 'ord_1'),
      rawDoc('escalation', 'TICKET_ESCALATION', 'tkt_1'),
      rawDoc('support', 'support_reply', 'tkt_2'),
      rawDoc('refund', 'REFUND_REVIEW_REQUIRED', 'ord_2'),
      rawDoc('ops', 'operational'),
      rawDoc('chat', 'chat_message', 'thread_1'),
      rawDoc('legacy_order', 'order', 'ord_3'),
      rawDoc('unknown', 'brand_new_thing'),
    ]);

    const hook = await mount();
    const byId = new Map(hook.notifications.map((n) => [n.id, n]));

    // order/kot/refund -> order
    expect(byId.get('kot')?.type).toBe('order');
    expect(byId.get('refund')?.type).toBe('order');
    expect(byId.get('legacy_order')?.type).toBe('order');
    // ticket/support -> ticket
    expect(byId.get('escalation')?.type).toBe('ticket');
    expect(byId.get('support')?.type).toBe('ticket');
    // chat/message -> chat
    expect(byId.get('chat')?.type).toBe('chat');
    // everything else -> system
    expect(byId.get('ops')?.type).toBe('system');
    expect(byId.get('unknown')?.type).toBe('system');

    // targetId survives normalisation for every row that carried one.
    expect(byId.get('kot')?.targetId).toBe('ord_1');
    expect(byId.get('escalation')?.targetId).toBe('tkt_1');
    expect(byId.get('support')?.targetId).toBe('tkt_2');
    expect(byId.get('chat')?.targetId).toBe('thread_1');
  });

  it('coerces one malformed inbox doc instead of crashing the page', async () => {
    seedInbox([
      notificationDoc('good', false),
      {
        id: 'bad',
        data: {
          // Raw server/legacy garbage: title an object, message a number,
          // targetId a number. `notificationTarget` calls `.trim()` and the page
          // renders title/message directly, so one doc used to blank the inbox.
          title: { text: 'x' },
          message: 42,
          targetId: 123,
          type: 'order',
          read: false,
          createdAt: { __mockTimestamp: 'bad' },
        },
      },
    ]);

    const hook = await mount();
    const bad = hook.notifications.find((n) => n.id === 'bad');
    expect(bad).toBeDefined();
    expect(bad!.title).toBe('');
    expect(bad!.message).toBe('');
    expect(bad!.targetId).toBeUndefined();
    // The healthy row still renders: the inbox is not collateral damage.
    expect(hook.notifications.some((n) => n.id === 'good')).toBe(true);
  });

  it('reports the whole-inbox total and cap instead of presenting the 50-row window as the inbox', async () => {
    seedInbox(
      Array.from({ length: 51 }, (_, index) => notificationDoc(`n${index}`, index % 2 === 0)),
    );

    const hook = await mount();

    expect(hook.notifications).toHaveLength(50);
    expect(hook.inboxTotal).toBe(51);
    expect(hook.inboxCapped).toBe(true);
    // 26 of 51 are read; unread comes from the server aggregate, not the window.
    expect(hook.unreadCount).toBe(25);
  });

  it('does not claim a cap when the inbox fits in the window', async () => {
    seedInbox([notificationDoc('n1', false), notificationDoc('n2', true)]);

    const hook = await mount();

    expect(hook.inboxTotal).toBe(2);
    expect(hook.inboxCapped).toBe(false);
  });

  it('marks a single notification read at users/{uid}/notifications/{id}', async () => {
    seedInbox([notificationDoc('n1', false)]);
    const hook = await mount();

    await act(async () => {
      await hook.markAsRead.mutateAsync('n1');
    });

    expect(h.docPaths).toContainEqual([...INBOX_PATH, 'n1']);
    const update = h.updates.find((entry) => entry.path.join('/') === [...INBOX_PATH, 'n1'].join('/'));
    expect(update).toBeDefined();
    expect(update!.data.read).toBe(true);
    expect(update!.data.readAt).toBeDefined();
    for (const entry of h.updates) {
      expect(entry.path.slice(0, 3)).toEqual(INBOX_PATH);
    }
  });

  it('marks all read from the owner subcollection and only touches unread docs there', async () => {
    seedInbox([notificationDoc('n1', false), notificationDoc('n2', true), notificationDoc('n3', false)]);
    const hook = await mount();

    await act(async () => {
      await hook.markAllAsRead.mutateAsync();
    });

    expect(h.getDocsPaths[h.getDocsPaths.length - 1]).toEqual(INBOX_PATH);
    expect(h.getDocsPaths.every((path) => path.join('/') === INBOX_PATH.join('/'))).toBe(true);
    expect(h.updates.map((entry) => entry.path).sort()).toEqual(
      [
        [...INBOX_PATH, 'n1'],
        [...INBOX_PATH, 'n3'],
      ].sort(),
    );
    expect(h.updates.every((entry) => entry.data.read === true)).toBe(true);
  });

  it('a doc deleted after the read fails alone (per-doc updateDoc) — the rest still mark read, honestly counted', async () => {
    seedInbox([notificationDoc('n1', false), notificationDoc('n_dead', false), notificationDoc('n3', false)]);
    h.deletedIds.add('n_dead');
    const hook = await mount();

    await act(async () => {
      await expect(hook.markAllAsRead.mutateAsync()).rejects.toThrow(
        /marked 2 of 3.*1 could not be marked read/i,
      );
    });

    // The deleted doc was attempted via updateDoc only — never recreated by
    // a set(merge) zombie — and its neighbours were still marked.
    expect(h.updates.map((e) => e.path[e.path.length - 1]).sort()).toEqual(['n1', 'n3']);
  });

  it('reports a total mark-all failure as nothing marked, never as a partial success', async () => {
    seedInbox([notificationDoc('n1', false), notificationDoc('n2', false)]);
    h.deletedIds.add('n1');
    h.deletedIds.add('n2');
    const hook = await mount();

    await act(async () => {
      await expect(hook.markAllAsRead.mutateAsync()).rejects.toThrow(
        /No notifications could be marked read: 0 of 2/i,
      );
    });
    expect(h.updates).toEqual([]);
  });

  it('cannot report "all read" from an empty top-level collection while the inbox has unread docs', async () => {
    // Top-level `notifications` is deliberately NOT seeded: no writer in the
    // product produces documents there. Only the real inbox has an unread row.
    seedInbox([notificationDoc('unread_1', false)]);

    const hook = await mount();

    expect(h.collections.has('notifications')).toBe(false);
    expect(h.getDocsPaths.length).toBeGreaterThan(0);
    expect(h.getDocsPaths.some((path) => path.join('/') === 'notifications')).toBe(false);
    expect(hook.notifications).toHaveLength(1);
    expect(hook.unreadCount).toBe(1);
  });

  it('refuses to mark read without a signed-in user and writes nothing', async () => {
    h.userHolder.user = null;
    const hook = await mount();

    expect(hook.notifications).toEqual([]);
    await act(async () => {
      await expect(hook.markAsRead.mutateAsync('n1')).rejects.toThrow(/signed in/i);
    });
    await act(async () => {
      await expect(hook.markAllAsRead.mutateAsync()).rejects.toThrow(/signed in/i);
    });
    expect(h.docPaths).toEqual([]);
    expect(h.updates).toEqual([]);
  });
});
