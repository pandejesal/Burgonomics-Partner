// @vitest-environment jsdom
/**
 * Review finding 1 (+ finding 5): the KDS re-chimed and re-armed the 10s
 * alarm on every outlet/operator scope change. The scope-change block reset
 * stream state but NOT the chime dedupe (`seenOrderIdsRef` /
 * `initialLoadDoneRef`), so every pre-existing pending ticket in the new
 * scope looked new.
 *
 * Contract pinned here: snapshot A (2 pending) primes silently; a scope
 * switch followed by snapshot B (3 pending) primes silently again; only a
 * genuinely new 4th order fires exactly one arrival cue. Demo seeds
 * (`isDemoSeed`) never cue and never count toward the alarm total.
 *
 * Harness mirrors useKDSRealtimeStream.chunking.test.tsx (mocked Firestore
 * listener, mocked kdsAudio, real hook + real orderContract).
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
  syncCalls: [] as Array<[number, { silent?: boolean } | undefined]>,
  audibleSyncCalls: [] as number[],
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
vi.mock('@/hooks/useOrders', () => ({ useOrders: () => h.ordersValue }));
vi.mock('@/utils/kdsAudio', () => ({
  playKDSArrivalCue: (hasNewOrder: boolean, pendingCount: number) => {
    h.cueCalls.push([hasNewOrder, pendingCount]);
  },
  stopRepeatingKDSAlarm: vi.fn(),
  resetKDSAlarmState: vi.fn(),
  syncKDSAlarmState: (pendingCount: number, options?: { silent?: boolean }) => {
    h.syncCalls.push([pendingCount, options]);
    // A zero-count sync only stops the loop; it can never sound. Keep the
    // audible list strictly for positive counts without { silent: true }.
    if (!options?.silent && pendingCount > 0) h.audibleSyncCalls.push(pendingCount);
  },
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
import type { User } from '@/types';

type HookResult = ReturnType<typeof useKDSRealtimeStream>;

let latest: HookResult | null = null;

function Harness() {
  latest = useKDSRealtimeStream();
  return null;
}

function orderDoc(
  id: string,
  branchId: string,
  demo = false,
  status: unknown = 'pending',
): FakeDoc {
  const createdAt = '2026-12-01T08:00:00.000Z';
  return {
    id,
    data: {
      branchId,
      status,
      paymentChannel: 'razorpay',
      createdAt,
      updatedAt: createdAt,
      store: {},
      address: {},
      totals: {},
      items: [],
      ...(demo ? { isDemoSeed: true } : {}),
    },
  };
}

function signInAs(user: Partial<User> & { id: string; role: User['role'] }) {
  useAuthStore.setState({
    user: { branchIds: [], ...user } as User,
    loading: false,
    error: null,
  });
}

function trueCues(): Array<[boolean, number]> {
  return h.cueCalls.filter(([fired]) => fired);
}

describe('useKDSRealtimeStream — scope change must not re-chime pre-existing tickets', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((notify) => act(notify));
    h.listeners.length = 0;
    h.cueCalls.length = 0;
    h.syncCalls.length = 0;
    h.audibleSyncCalls.length = 0;
    // The one-shot query is still in flight: the audio arm must wait for
    // real data (stream snapshot or settled query), never prime on an empty
    // mount, so snapshot A is the priming dataset — not a "new arrival".
    h.ordersValue = {
      orders: [],
      isLoading: true,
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

  async function deliver(index: number, docs: FakeDoc[]) {
    await act(async () => {
      h.listeners[index].onNext({
        docs: docs.map((d) => ({ id: d.id, data: () => ({ ...d.data }) })),
        size: docs.length,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it('scope switch primes silently; only a genuinely new ticket cues once; demos never cue', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['bA', 'bB'] });
    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'bA' });
    });
    await mount();
    expect(h.listeners).toHaveLength(1);

    // Snapshot A: 2 pending on bA — the priming dataset, not an arrival.
    await deliver(0, [orderDoc('o-a1', 'bA'), orderDoc('o-a2', 'bA')]);
    expect(latest?.activeOrders.map((o) => o.id).sort()).toEqual(['o-a1', 'o-a2']);
    expect(trueCues()).toHaveLength(0);
    expect(h.audibleSyncCalls).toHaveLength(0);
    expect(h.syncCalls).toContainEqual([2, { silent: true }]);

    // Scope switch with the one-shot still unsettled (production refetch is
    // in flight): the new generation must not prime on the empty fence frame.
    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'bB' });
    });
    expect(h.listeners).toHaveLength(2);

    // Snapshot B: 3 pre-existing pending on bB — prime silently, no cue, no
    // alarm sync with a sounding count.
    await deliver(1, [orderDoc('o-b1', 'bB'), orderDoc('o-b2', 'bB'), orderDoc('o-b3', 'bB')]);
    expect(latest?.activeOrders.map((o) => o.id).sort()).toEqual(['o-b1', 'o-b2', 'o-b3']);
    expect(trueCues()).toHaveLength(0);
    expect(h.audibleSyncCalls).toHaveLength(0);
    expect(h.syncCalls).toContainEqual([3, { silent: true }]);

    // A genuinely new 4th order: exactly one arrival cue with the live count.
    await deliver(1, [
      orderDoc('o-b1', 'bB'),
      orderDoc('o-b2', 'bB'),
      orderDoc('o-b3', 'bB'),
      orderDoc('o-b4', 'bB'),
    ]);
    expect(trueCues()).toHaveLength(1);
    expect(trueCues()[0]).toEqual([true, 4]);

    // A demo seed arriving alongside live tickets: no new cue, and the alarm
    // total still counts live tickets only.
    const cuesBefore = trueCues().length;
    const syncsBefore = h.syncCalls.length;
    await deliver(1, [
      orderDoc('o-b1', 'bB'),
      orderDoc('o-b2', 'bB'),
      orderDoc('o-b3', 'bB'),
      orderDoc('o-b4', 'bB'),
      orderDoc('o-demo1', 'bB', true),
    ]);
    expect(latest?.activeOrders.map((o) => o.id)).toContain('o-demo1');
    expect(trueCues()).toHaveLength(cuesBefore);
    expect(h.syncCalls.slice(syncsBefore)).toEqual([[4, undefined]]);
  });

  it('does not prime on the fenced empty frame when the one-shot is already settled', async () => {
    // Scope switch while the NEW scope's one-shot query is served from cache
    // (isLoading false): the first frame renders the EMPTY fence, and priming
    // that empty set made every pre-existing ticket in the next snapshot look
    // like an arrival (re-chime + 10s alarm).
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['bA', 'bB'] });
    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'bA' });
    });
    await mount();
    await deliver(0, [orderDoc('o-a1', 'bA')]);
    expect(trueCues()).toHaveLength(0);

    h.ordersValue = { ...h.ordersValue!, isLoading: false };
    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'bB' });
    });

    await deliver(1, [orderDoc('o-b1', 'bB'), orderDoc('o-b2', 'bB')]);
    expect(trueCues()).toHaveLength(0);
    expect(h.audibleSyncCalls).toHaveLength(0);
    expect(h.syncCalls.at(-1)).toEqual([2, { silent: true }]);
  });

  it('primes the first owned snapshot silently when a one-shot query is settled empty on mount', async () => {
    h.ordersValue = { ...h.ordersValue!, isLoading: false, orders: [] };
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['bA'] });
    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'bA' });
    });
    await mount();
    expect(h.listeners).toHaveLength(1);

    await deliver(0, [orderDoc('o-a1', 'bA'), orderDoc('o-a2', 'bA')]);
    expect(trueCues()).toHaveLength(0);
    expect(h.audibleSyncCalls).toHaveLength(0);
    expect(h.syncCalls).toContainEqual([2, { silent: true }]);

    await deliver(0, [
      orderDoc('o-a1', 'bA'),
      orderDoc('o-a2', 'bA'),
      orderDoc('o-a3', 'bA'),
    ]);
    expect(trueCues()).toHaveLength(1);
    expect(trueCues()[0]).toEqual([true, 3]);
  });

  it('chimes for a paid online order the server reports as CONFIRMED (accepted alias)', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['bA'] });
    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'bA' });
    });
    await mount();

    // Prime with one live pending ticket.
    await deliver(0, [orderDoc('o-a1', 'bA')]);
    expect(trueCues()).toHaveLength(0);

    // A paid online order arrives as delivery CONFIRMED, which the contract
    // normalizes to 'accepted'. It is a NEW ticket: audible, in the pending
    // column, and NOT already in preparing.
    await deliver(0, [
      orderDoc('o-a1', 'bA'),
      orderDoc('o-a2', 'bA', false, {
        code: 'CONFIRMED',
        label: 'Order confirmed',
        kind: 'upcoming',
        terminal: false,
      }),
    ]);
    expect(latest?.pendingOrders.map((o) => o.id).sort()).toEqual(['o-a1', 'o-a2']);
    expect(latest?.preparingOrders.map((o) => o.id)).not.toContain('o-a2');
    expect(latest?.audiblePendingCount).toBe(2);
    expect(latest?.newOrderIds).toEqual(['o-a2']);
    expect(trueCues()).toHaveLength(1);
    expect(trueCues()[0]).toEqual([true, 2]);
    expect(h.syncCalls.at(-1)).toEqual([2, undefined]);
  });

  it('clears the freshness stamp on a scope switch until the new scope delivers', async () => {
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['bA', 'bB'] });
    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'bA' });
    });
    await mount();

    // Old scope's age is real once its snapshot lands.
    await deliver(0, [orderDoc('o-a1', 'bA')]);
    expect(latest?.lastRefreshAt).toBeGreaterThan(0);
    const oldStamp = latest!.lastRefreshAt;

    // The one-shot cache still carries the old scope's read time — exactly the
    // stale timestamp a regional board would otherwise reuse after the switch.
    h.ordersValue = { ...h.ordersValue!, dataUpdatedAt: oldStamp - 60_000 };
    await act(async () => {
      useAppStore.setState({ selectedBranchId: 'bB' });
    });

    // No verified delivery for bB yet: the chip must be withheld, not show an
    // age inherited from bA (or from a one-shot read attributed to another scope).
    expect(latest?.lastRefreshAt).toBe(0);

    await deliver(1, [orderDoc('o-b1', 'bB')]);
    expect(latest?.lastRefreshAt).toBeGreaterThanOrEqual(oldStamp);
  });
});
