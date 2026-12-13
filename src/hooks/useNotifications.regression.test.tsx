// @vitest-environment jsdom
/**
 * Regression tests for two useNotifications defects:
 * 1. Read flags: a doc missing `read` was counted unread by the badge
 *    (!read) but excluded from mark-all by where('read','==',false), and
 *    was cast to Notification.read === undefined. Now normalised to a
 *    boolean and mark-all filters client-side on read !== true.
 * 2. Account isolation: mutation callbacks invalidated the render-time
 *    userId; an account switch mid-flight invalidated the new account and
 *    left the initiating account stale. Now the initiating account is
 *    snapshotted via onMutate context and invalidated from there.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface StoredDoc { id: string; data: Record<string, unknown> }
interface Constraint { kind: string; field?: string; value?: unknown; count?: number }

const h = vi.hoisted(() => ({
  userHolder: { user: { id: 'staff_1' } as { id: string } | null },
  collections: new Map<string, StoredDoc[]>(),
  updates: [] as Array<{ path: string[]; data: Record<string, unknown> }>,
  updateImpl: null as null | (() => Promise<void>),
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...s: string[]) => ({ kind: 'collection', path: s }),
  doc: (_db: unknown, ...s: string[]) => ({ kind: 'doc', path: s }),
  query: (base: { path: string[] }, ...c: Constraint[]) => ({ kind: 'query', base, constraints: c }),
  orderBy: (field: string, direction: string) => ({ kind: 'orderBy', field, direction }),
  limit: (count: number) => ({ kind: 'limit', count }),
  where: (field: string, _op: string, value: unknown) => ({ kind: 'where', field, value }),
  getDocs: async (q: { base?: { path: string[] }; path?: string[]; constraints?: Constraint[] }) => {
    const path = q.base?.path ?? q.path ?? [];
    let docs = [...(h.collections.get(path.join('/')) ?? [])];
    for (const c of q.constraints ?? []) {
      if (c.kind === 'where') docs = docs.filter((d) => d.data[c.field as string] === c.value);
    }
    const lim = (q.constraints ?? []).find((c) => c.kind === 'limit');
    if (lim?.count) docs = docs.slice(0, lim.count);
    return { docs: docs.map((d) => ({ id: d.id, data: () => ({ ...d.data }), ref: { kind: 'doc', path: [...path, d.id] } })) };
  },
  updateDoc: async (ref: { path: string[] }, data: Record<string, unknown>) => {
    h.updates.push({ path: [...ref.path], data });
    if (h.updateImpl) await h.updateImpl();
  },
  writeBatch: (_db: unknown) => ({
    update: (ref: { path: string[] }, data: Record<string, unknown>) => { h.updates.push({ path: [...ref.path], data }); },
    set: (ref: { path: string[] }, data: Record<string, unknown>) => { h.updates.push({ path: [...ref.path], data }); },
    commit: async () => {},
  }),
  Timestamp: { now: () => ({ __mockTimestamp: 'now' }) },
  getAggregateFromServer: async (q: { base?: { path: string[] }; path?: string[]; constraints?: Constraint[] }) => {
    const path = q.base?.path ?? q.path ?? [];
    let docs = [...(h.collections.get(path.join('/')) ?? [])];
    for (const c of q.constraints ?? []) {
      if (c.kind === 'where') docs = docs.filter((d) => d.data[c.field as string] === c.value);
    }
    return {
      data: () => ({
        total: docs.length,
        readTotal: docs.filter((d) => d.data.read === true).length,
        count: docs.length,
      }),
    };
  },
  count: () => ({ __mockCount: true }),
}));
vi.mock('@/config/firebase', () => ({ db: { __mockDb: true } }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: h.userHolder.user }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { useNotifications } from '@/hooks/useNotifications';

type HookResult = ReturnType<typeof useNotifications>;
let latest: HookResult | null = null;
function Harness() { latest = useNotifications(); return null; }

describe('useNotifications regression — read flags & account isolation', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;

  const tree = () => (<QueryClientProvider client={client}><Harness /></QueryClientProvider>);

  async function waitSettled() {
    for (let i = 0; i < 50; i++) {
      const queries = client.getQueryCache().getAll();
      const pending = queries.some((q) => q.state.fetchStatus !== 'idle');
      const cached = queries.reduce((n, q) => n + (q.queryKey[1] === h.userHolder.user?.id && Array.isArray(q.state.data) ? q.state.data.length : 0), 0);
      if (!pending && (latest?.notifications.length ?? -1) === cached) return;
      await act(async () => { await Promise.resolve(); });
    }
    throw new Error('hook did not settle');
  }

  async function mount() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(tree()); });
    await waitSettled();
    return latest!;
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((n) => act(n));
    h.userHolder.user = { id: 'staff_1' };
    h.collections.clear(); h.updates.length = 0; h.updateImpl = null;
    latest = null;
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null; container?.remove(); container = null; client.clear(); latest = null;
    notifyManager.setNotifyFunction((n) => n());
    notifyManager.setScheduler((cb) => setTimeout(cb, 0));
  });

  const doc = (id: string, data: Record<string, unknown>): StoredDoc =>
    ({ id, data: { title: id, message: id, type: 'order', createdAt: { __mockTimestamp: id }, ...data } });

  it('normalises a missing read flag and mark-all includes that doc', async () => {
    h.collections.set('users/staff_1/notifications', [
      doc('legacy', {}), // no `read` field at all
      doc('seen', { read: true }),
      doc('fresh', { read: false }),
    ]);
    const hook = await mount();
    const legacy = hook.notifications.find((n) => n.id === 'legacy');
    expect(legacy?.read).toBe(false); // boolean, not undefined
    expect(hook.unreadCount).toBe(2);

    await act(async () => { await hook.markAllAsRead.mutateAsync(); });
    expect(h.updates.map((u) => u.path.join('/')).sort()).toEqual(
      ['users/staff_1/notifications/fresh', 'users/staff_1/notifications/legacy'].sort(),
    );
  });

  it('invalidates the initiating account when auth switches mid-flight', async () => {
    h.collections.set('users/staff_1/notifications', [doc('n1', { read: false })]);
    h.collections.set('users/staff_2/notifications', []);
    const hook = await mount();

    let release!: () => void;
    h.updateImpl = () => new Promise<void>((r) => { release = r; });
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = hook.markAsRead.mutateAsync('n1');
      pending.catch(() => {});
      await Promise.resolve();
    });

    // Switch account while the staff_1 write is still in flight.
    h.userHolder.user = { id: 'staff_2' };
    await act(async () => { root!.render(tree()); });
    await waitSettled();

    await act(async () => { release(); await pending; });

    // Write went to the initiating account...
    expect(h.updates[0]?.path).toEqual(['users', 'staff_1', 'notifications', 'n1']);
    // ...and its cache (not staff_2's) was invalidated.
    expect(client.getQueryCache().find({ queryKey: ['notifications', 'staff_1'] })?.state.isInvalidated).toBe(true);
    expect(client.getQueryCache().find({ queryKey: ['notifications', 'staff_2'] })?.state.isInvalidated).toBe(false);
  });
});
