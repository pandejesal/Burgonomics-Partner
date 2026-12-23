// @vitest-environment jsdom
/**
 * KDS chunked scoped stream contract.
 *
 * `useKDSRealtimeStream` subscribed to `orders` with a single
 * `where('branchId', 'in', scopeBranchIds.slice(0, 10))`, so a scoped operator
 * assigned >10 outlets silently watched only the first ten. The scoped
 * non-regional path must fan out to one onSnapshot per <=10-branch chunk
 * (shared chunkOrderBranchIds contract), merge snapshots into a single
 * doc-id-keyed map, chime exactly once per new ticket, and fence generations:
 * a scope change unsubscribes ALL chunk listeners and late callbacks from the
 * previous generation are ignored.
 *
 * The regional path is owned by useOrders (already chunked) and must stay
 * listener-free here; 0/1-chunk scopes keep the single-listener behaviour.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
}

interface RecordedListener {
  constraints: Array<{ kind: string; field?: string; value?: unknown }>;
  onNext: (snap: {
    docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    size: number;
  }) => void;
  onError: (err: unknown) => void;
  unsubscribe: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(() => ({
  listeners: [] as RecordedListener[],
  cueCalls: [] as Array<[boolean, number]>,
  aliasPages: [] as Array<Array<{ id: string; data: Record<string, unknown> }>>,
  /** Number of upcoming alias reads that reject (consumed one per read). */
  aliasErrors: 0,
  ordersValue: null as null | {
    orders: unknown[];
    isLoading: boolean;
    error: unknown;
    updateOrderStatus: null;
    ordersDataScope: unknown;
    dataUpdatedAt: number;
    refetch: () => void;
    windowCapped: boolean;
  },
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments }),
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments }),
  getDoc: async () => ({ exists: () => false, data: () => null }),
  getDocs: async () => ({ docs: [] }),
  query: (base: unknown, ...constraints: unknown[]) => ({ base, constraints }),
  where: (field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value }),
  orderBy: (field: string, direction: string) => ({ kind: 'orderBy', field, direction }),
  limit: (count: number) => ({ kind: 'limit', count }),
  onSnapshot: (
    q: { constraints: RecordedListener['constraints'] },
    onNext: RecordedListener['onNext'],
    onError?: RecordedListener['onError'],
  ) => {
    const unsubscribe = vi.fn();
    h.listeners.push({
      constraints: q.constraints,
      onNext,
      onError: onError ?? (() => {}),
      unsubscribe,
    });
    return unsubscribe;
  },
}));

vi.mock('@/config/firebase', () => ({ db: { __mockDb: true } }));
// The alias read is the only external read the chunked path makes besides the
// chunk listeners; queue its pages per call so the cap re-evaluation is
// provable (a full page then a short one).
vi.mock('@/utils/orderContract', async (original) => ({
  ...await original<typeof import('@/utils/orderContract')>(),
  fetchAliasedStoreOrders: async () => {
    if (h.aliasErrors > 0) {
      h.aliasErrors -= 1;
      throw new Error('permission-denied');
    }
    return h.aliasPages.shift() ?? [];
  },
}));
vi.mock('@/hooks/useOrders', () => ({ useOrders: () => h.ordersValue }));
vi.mock('@/utils/kdsAudio', () => ({
  playKDSArrivalCue: (hasNewOrder: boolean, pendingCount: number) => {
    h.cueCalls.push([hasNewOrder, pendingCount]);
  },
  stopRepeatingKDSAlarm: vi.fn(),
  resetKDSAlarmState: vi.fn(),
  syncKDSAlarmState: vi.fn(),
}));
vi.mock('@/core/logging/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { useKDSRealtimeStream } from '@/features/kds/hooks/useKDSRealtimeStream';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { OPEN_ORDER_PAGE_SIZE } from '@/utils/orderWindow';
import type { User } from '@/types';

type HookResult = ReturnType<typeof useKDSRealtimeStream>;

let latest: HookResult | null = null;

function Harness() {
  latest = useKDSRealtimeStream();
  return null;
}

const branchIds23 = Array.from({ length: 23 }, (_, i) => `b${String(i).padStart(2, '0')}`);

function orderDoc(id: string, branchId: string): FakeDoc {
  const createdAt = '2026-12-01T08:00:00.000Z';
  return {
    id,
    data: {
      branchId,
      status: 'pending',
      paymentChannel: 'razorpay',
      createdAt,
      updatedAt: createdAt,
      store: {},
      address: {},
      totals: {},
      items: [],
    },
  };
}

function branchIdChunkOf(listener: RecordedListener): string[] {
  const constraint = listener.constraints.find(
    (c) => c.kind === 'where' && c.field === 'branchId',
  );
  return [...(constraint?.value as string[])];
}

function signInAs(user: Partial<User> & { id: string; role: User['role'] }) {
  useAuthStore.setState({
    user: { branchIds: [], ...user } as User,
    loading: false,
    error: null,
  });
}

describe('useKDSRealtimeStream — scoped branch chunking', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((notify) => act(notify));
    h.listeners.length = 0;
    h.cueCalls.length = 0;
    h.aliasPages.length = 0;
    h.aliasErrors = 0;
    h.ordersValue = {
      orders: [],
      isLoading: false,
      error: null,
      updateOrderStatus: null,
      ordersDataScope: null,
      dataUpdatedAt: 0,
      refetch: () => {},
      windowCapped: false,
    };
    latest = null;
    useAuthStore.setState({ user: null, loading: false, error: null });
    useAppStore.setState({ selectedBranchId: null });
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;
    client.clear();
    latest = null;
    notifyManager.setNotifyFunction((notify) => notify());
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  });

  async function mount() {
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
  }

  /** Re-render the same root after a mocked input changed. */
  async function rerender() {
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
  }

  async function deliver(index: number, docs: FakeDoc[]) {
    await act(async () => {
      h.listeners[index].onNext({
        docs: docs.map((d) => ({ id: d.id, data: () => ({ ...d.data }) })),
        size: docs.length,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it('23 outlets -> 3 listeners with 10/10/3 branch chunks covering every outlet', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: branchIds23 });
    await mount();

    expect(h.listeners).toHaveLength(3);
    const chunkSizes = h.listeners.map((l) => branchIdChunkOf(l).length);
    expect(chunkSizes).toEqual([10, 10, 3]);
    const watched = h.listeners.flatMap(branchIdChunkOf).sort();
    expect(watched).toEqual([...branchIds23].sort());
    // W27-R3: the whole 23-outlet scope is queried in chunks, so the stream
    // must report the branch dimension as COMPLETE (the old `regional`-only
    // answer told every branch role its scope was truncated).
    expect(latest?.readsCompleteScope).toBe(true);
  });

  it('merges chunk snapshots into one deduped makeline only once every chunk delivers', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: branchIds23 });
    await mount();

    await deliver(0, [orderDoc('o-a', 'b00')]);
    // Partial merge must not publish: the outlets behind chunks 1-2 would
    // briefly vanish from the makeline.
    expect(latest?.activeOrders ?? []).toHaveLength(0);

    await deliver(1, [orderDoc('o-b', 'b10')]);
    await deliver(2, [orderDoc('o-c', 'b20')]);

    const ids = (latest?.activeOrders ?? []).map((o) => o.id).sort();
    expect(ids).toEqual(['o-a', 'o-b', 'o-c']);
  });

  it('does not double-chime when the same order arrives via two chunks', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: branchIds23 });
    await mount();
    await deliver(0, []);
    await deliver(1, []);
    await deliver(2, []);
    h.cueCalls.length = 0;

    await deliver(0, [orderDoc('o-new', 'b00')]);
    // The same ticket re-surfaces in chunk 1 (alias/direct overlap across
    // pages): the merged map dedupes by id, so the cue must not fire again.
    await deliver(1, [orderDoc('o-new', 'b00')]);

    const trueCues = h.cueCalls.filter(([fired]) => fired);
    expect(trueCues).toHaveLength(1);
    expect((latest?.activeOrders ?? []).filter((o) => o.id === 'o-new')).toHaveLength(1);
  });

  it('re-evaluates the alias page cap instead of latching it: full page flags the window, a later short page clears it', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: branchIds23 });
    await mount();

    const aliasDoc = (id: string) => ({ id, data: orderDoc(id, 'b00').data });
    const fullPage = (prefix: string) =>
      Array.from({ length: OPEN_ORDER_PAGE_SIZE }, (_, index) => aliasDoc(`${prefix}_${index}`));

    // A FULL alias page is a disclosed bound: the makeline notice stays on.
    h.aliasPages.push(fullPage('alias_full'));
    await deliver(0, []);
    expect(latest?.windowCapped).toBe(true);
    expect(latest?.windowTruncationNotice).toMatch(/at most 500 orders/);

    // Still full: the notice must stay on.
    h.aliasPages.push(fullPage('alias_full_again'));
    await deliver(0, []);
    expect(latest?.windowCapped).toBe(true);

    // A SHORT alias page proves the aliased set fits: the one-way latch used
    // to keep the notice on forever after a single busy snapshot.
    h.aliasPages.push([aliasDoc('alias_short')]);
    await deliver(0, []);
    expect(latest?.windowCapped).toBe(false);
    expect(latest?.windowTruncationNotice).toBeNull();
  });

  it('scope change tears down all chunk listeners and ignores their late callbacks', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: branchIds23 });
    await mount();
    await deliver(0, [orderDoc('o-a', 'b00')]);
    await deliver(1, []);
    await deliver(2, []);

    const firstGeneration = [...h.listeners];
    expect(firstGeneration).toHaveLength(3);

    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'b00' });
    });

    // One new single-chunk listener; every old chunk listener torn down.
    expect(h.listeners).toHaveLength(4);
    for (const old of firstGeneration) {
      expect(old.unsubscribe).toHaveBeenCalledTimes(1);
    }

    // A late callback from the previous generation must not publish.
    await deliver(0, [orderDoc('o-late', 'b05')]);
    expect((latest?.activeOrders ?? []).map((o) => o.id)).not.toContain('o-late');
  });

  it('a <=10-outlet scope keeps a single listener', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['b00', 'b01', 'b02'] });
    await mount();

    expect(h.listeners).toHaveLength(1);
    expect(branchIdChunkOf(h.listeners[0]).sort()).toEqual(['b00', 'b01', 'b02']);

    await deliver(0, [orderDoc('o-a', 'b01')]);
    expect((latest?.activeOrders ?? []).map((o) => o.id)).toEqual(['o-a']);
  });

  it('a stale selected outlet outside the assignment does not empty the board', async () => {
    // A persisted selection from a previous assignment (or a forged one) is
    // CLAMPED for the Firestore read. The display filter used to compare rows
    // to the RAW selection, so this terminal delivered tickets and then
    // filtered every one of them out - a silent empty kitchen that still
    // claimed "Makeline Live", with no outlet picker to correct it.
    signInAs({ id: 'staff_1', role: 'branch_staff', branchIds: ['b00'] });
    useAppStore.setState({ selectedBranchId: 'b99' });
    await mount();

    await deliver(0, [orderDoc('o-a', 'b00')]);
    expect((latest?.activeOrders ?? []).map((o) => o.id)).toEqual(['o-a']);
  });

  it('chunked path: a rejected alias merge is disclosed, keeps direct rows, and clears on success', async () => {
    // >10 assigned branches is the multi-chunk scope (a scoped role owns it;
    // the alias read is injected as failing here to exercise the merge catch).
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: branchIds23 });
    await mount();

    // Every chunk snapshot issues one alias read; reject all three so the
    // degraded state is still true once the full merge publishes.
    h.aliasErrors = 3;
    await deliver(0, [orderDoc('o-a', 'b00')]);
    await deliver(1, [orderDoc('o-b', 'b10')]);
    await deliver(2, [orderDoc('o-c', 'b20')]);

    expect(latest?.aliasStoreDegraded).toBe(true);
    // The direct rows are genuine data and must never be dropped by the
    // failed alias read.
    expect((latest?.activeOrders ?? []).map((o) => o.id).sort()).toEqual(['o-a', 'o-b', 'o-c']);

    h.aliasPages.push([{ id: 'o-alias', data: orderDoc('o-alias', 'b00').data }]);
    await deliver(0, [orderDoc('o-a', 'b00')]);

    expect(latest?.aliasStoreDegraded).toBe(false);
    expect((latest?.activeOrders ?? []).map((o) => o.id)).toContain('o-alias');
  });

  it('single-listener path: a rejected alias merge is disclosed and clears on the next success', async () => {
    // Brand reader on one selected outlet: the alias read is genuinely issued
    // for this role, so its failure is the production-shaped case.
    signInAs({ id: 'owner_1', role: 'brand_owner', branchIds: [] });
    useAppStore.setState({ selectedBranchId: 'b00' });
    await mount();

    h.aliasErrors = 1;
    await deliver(0, [orderDoc('o-a', 'b00')]);

    expect(latest?.aliasStoreDegraded).toBe(true);
    expect((latest?.activeOrders ?? []).map((o) => o.id)).toEqual(['o-a']);

    await deliver(0, [orderDoc('o-a', 'b00')]);
    expect(latest?.aliasStoreDegraded).toBe(false);
    expect((latest?.activeOrders ?? []).map((o) => o.id)).toEqual(['o-a']);
  });

  it('an empty scope starts no listener and shows no orders', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: [] });
    await mount();

    expect(h.listeners).toHaveLength(0);
    expect(latest?.activeOrders ?? []).toHaveLength(0);
  });

  it('Delivery alias exclusion follows the readable scope, not the role alone', async () => {
    // A branch_owner on a linked outlet cannot issue the alias read: disclose.
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['demo'] });
    await mount();
    expect(latest?.deliveryAliasExcluded).toBe(true);

    // An unlinked outlet has nothing to exclude.
    await act(async () => {
      signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['branch_surat_01'] });
    });
    expect(latest?.deliveryAliasExcluded).toBe(false);

    // A brand reader can issue the alias read itself, even on that outlet.
    await act(async () => {
      signInAs({ id: 'owner_1', role: 'brand_owner', branchIds: [] });
      useAppStore.setState({ selectedBranchId: 'demo' });
    });
    expect(latest?.deliveryAliasExcluded).toBe(false);
  });

  it('regional Delivery alias exclusion waits for the registry and clears when it drops the link', async () => {
    signInAs({ id: 'rm_1', role: 'regional_manager', branchIds: ['demo'] });
    await mount();
    // Session claims are not the registry: no verified scope yet, no caption.
    expect(latest?.deliveryAliasExcluded).toBe(false);

    const regionalValue = (branchIds: string[]) => ({
      orders: [],
      isLoading: false,
      error: null,
      updateOrderStatus: null,
      ordersDataScope: {
        userId: 'rm_1',
        role: 'regional_manager',
        resolvedBranchIds: branchIds,
        selectedBranchId: null,
      },
      dataUpdatedAt: 0,
      refetch: () => {},
      windowCapped: false,
    });
    h.ordersValue = regionalValue(['demo']);
    await rerender();
    expect(latest?.deliveryAliasExcluded).toBe(true);

    // Registry revokes the assignment: the caption must clear with it.
    h.ordersValue = regionalValue([]);
    await rerender();
    expect(latest?.deliveryAliasExcluded).toBe(false);
  });

  it('regional path is unchanged: the hook starts no listener of its own', async () => {
    const resolvedBranchIds = ['r1'];
    signInAs({ id: 'rm_1', role: 'regional_manager', branchIds: Array.from({ length: 23 }, (_, i) => `r${i}`) });
    h.ordersValue = {
      orders: [],
      isLoading: false,
      error: null,
      updateOrderStatus: null,
      ordersDataScope: {
        userId: 'rm_1',
        role: 'regional_manager',
        resolvedBranchIds,
        selectedBranchId: null,
      },
      dataUpdatedAt: 0,
      refetch: () => {},
      windowCapped: false,
    };
    await mount();

    expect(h.listeners).toHaveLength(0);
    expect(latest?.readsCompleteScope).toBe(true);
  });
});
