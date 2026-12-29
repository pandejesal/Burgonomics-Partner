// @vitest-environment jsdom
/**
 * KDS regression guards:
 *  1. Outbox TTL prune is serialized inside `withKdsOutboxLock` and re-reads
 *     storage inside the lock (never writes back a pre-lock snapshot).
 *  2. A cached/settled React Query one-shot seed never by itself marks
 *     `dataVerified` or arms the repeating alarm; seed adoption is age-bounded
 *     and stamps `lastRefreshAt` to `dataUpdatedAt` when a fresh seed is shown.
 *  3. A confirmed HTTP bump holds the card lock until the Firestore status echo
 *     moves past `expectedStatus` (or a 5s fallback timeout), so a rapid second
 *     tap never POSTs the stale pre-bump `expectedStatus`.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface RecordedListener {
  constraints: Array<{ kind?: string; field?: string; value?: unknown }>;
  next: (snap: {
    docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    size: number;
    metadata?: { fromCache: boolean };
  }) => void;
  error: (err: unknown) => void;
  unsubscribe: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(() => ({
  listeners: [] as Array<{
    constraints: Array<{ kind?: string; field?: string; value?: unknown }>;
    next: (snap: any) => void;
    error: (err: unknown) => void;
  }>,
  user: { id: 'staff-1', role: 'branch_staff', branchIds: ['bA'], cityIds: [] } as Record<
    string,
    unknown
  > | null,
  selectedBranchId: 'bA' as string | null,
  ordersValue: {} as Record<string, unknown>,
  mutateAsync: vi.fn(async (_args: unknown) => undefined),
  cueCalls: [] as Array<[boolean, number]>,
  syncCalls: [] as Array<[number, { silent?: boolean } | undefined]>,
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments }),
  query: (base: unknown, ...constraints: unknown[]) => ({ base, constraints }),
  where: (field: string, op: string, value: unknown) => ({
    kind: 'where',
    field,
    op,
    value,
  }),
  orderBy: (field: string, direction: string) => ({
    kind: 'orderBy',
    field,
    direction,
  }),
  limit: (count: number) => ({ kind: 'limit', count }),
  onSnapshot: (
    q: { constraints: RecordedListener['constraints'] },
    next: RecordedListener['next'],
    error?: RecordedListener['error'],
  ) => {
    const entry = {
      constraints: q.constraints,
      next,
      error: error ?? (() => {}),
      unsubscribe: vi.fn(),
    };
    h.listeners.push(entry);
    return entry.unsubscribe;
  },
}));

vi.mock('@/config/firebase', () => ({ db: { __mockDb: true } }));
vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    ...h.ordersValue,
    updateOrderStatus: { mutateAsync: h.mutateAsync },
  }),
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: h.user }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: h.selectedBranchId }),
}));
vi.mock('@/utils/orderContract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/orderContract')>()),
  fetchAliasedStoreOrders: vi.fn(async () => []),
}));
vi.mock('@/utils/kdsAudio', () => ({
  playKDSArrivalCue: (hasNew: boolean, count: number) => {
    h.cueCalls.push([hasNew, count]);
  },
  stopRepeatingKDSAlarm: vi.fn(),
  resetKDSAlarmState: vi.fn(),
  syncKDSAlarmState: (count: number, options?: { silent?: boolean }) => {
    h.syncCalls.push([count, options]);
  },
}));
vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => h.toastError(...args),
    warning: (...args: unknown[]) => h.toastWarning(...args),
    success: (...args: unknown[]) => h.toastSuccess(...args),
    info: vi.fn(),
  },
}));
vi.mock('@/core/logging/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  KDS_BUMP_ECHO_TIMEOUT_MS,
  KDS_BUMP_TTL_MS,
  KDS_SEED_CACHE_MAX_AGE_MS,
  formatKdsDataAge,
  kdsAuthScopeKey,
  useKDSRealtimeStream,
  withKdsOutboxLock,
  type PendingKdsBump,
} from '@/features/kds/hooks/useKDSRealtimeStream';
import { resolveScopedBranchIds } from '@/utils/branchScope';

const OUTBOX_KEY = 'kds-pending-bumps:v1';
const LOCK_NAME = 'kds-bump-outbox:v1';

type Stream = ReturnType<typeof useKDSRealtimeStream>;
let latest: Stream | null = null;

function Harness(): null {
  latest = useKDSRealtimeStream();
  return null;
}

function scopedKey(userId: string, role: import('@/types').UserRole, branchIds: string[], selected: string | null) {
  return kdsAuthScopeKey({
    userId,
    role,
    resolvedBranchIds: resolveScopedBranchIds({ role, branchIds }, selected),
    selectedBranchId: selected,
  });
}

function orderDoc(id: string, status: string, branchId = 'bA'): Record<string, unknown> {
  return {
    id,
    branchId,
    status,
    paymentChannel: 'razorpay',
    createdAt: new Date().toISOString(),
    store: {},
    address: {},
    totals: {},
    items: [],
  };
}

async function microFlush(turns = 20): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

describe('useKDSRealtimeStream — outbox lock, seed honesty and bump echo lock', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;
  const originalLocksDescriptor = Object.getOwnPropertyDescriptor(
    window.navigator,
    'locks',
  );

  function setLocks(value: unknown): void {
    Object.defineProperty(window.navigator, 'locks', {
      configurable: true,
      value,
    });
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.listeners.length = 0;
    h.user = { id: 'staff-1', role: 'branch_staff', branchIds: ['bA'], cityIds: [] };
    h.selectedBranchId = 'bA';
    h.mutateAsync.mockReset();
    h.mutateAsync.mockResolvedValue(undefined);
    h.cueCalls.length = 0;
    h.syncCalls.length = 0;
    h.toastError.mockReset();
    h.toastWarning.mockReset();
    h.toastSuccess.mockReset();
    window.localStorage.clear();
    latest = null;
    h.ordersValue = {
      orders: [],
      isLoading: true,
      error: null,
      ordersDataScope: null,
      dataUpdatedAt: 0,
      refetch: () => {},
      windowCapped: false,
    };
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;
    client.clear();
    vi.restoreAllMocks();
    window.localStorage.clear();
    if (originalLocksDescriptor) {
      Object.defineProperty(window.navigator, 'locks', originalLocksDescriptor);
    } else {
      delete (window.navigator as { locks?: unknown }).locks;
    }
  });

  async function mount(): Promise<void> {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
      await microFlush();
    });
  }

  async function rerender(): Promise<void> {
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
      await microFlush();
    });
  }

  async function deliverLastSnapshot(rows: Array<Record<string, unknown>>): Promise<void> {
    const listener = h.listeners[h.listeners.length - 1];
    if (!listener) throw new Error('no snapshot listener registered');
    await act(async () => {
      listener.next({
        docs: rows.map((row) => ({
          id: String(row.id),
          data: () => row,
        })),
        size: rows.length,
        metadata: { fromCache: false },
      });
      await microFlush();
    });
  }

  it('prunes TTL-expired outbox rows inside the cross-tab lock after re-reading, preserving concurrent enqueues', async () => {
    let lockTail: Promise<unknown> = Promise.resolve();
    let inLock = 0;
    const requestedLocks: string[] = [];
    const writesInLockDepth: number[] = [];

    const requestMock = vi.fn(
      (name: string, _options: unknown, callback: () => unknown) => {
        requestedLocks.push(name);
        const run = lockTail.then(async () => {
          inLock += 1;
          try {
            return await callback();
          } finally {
            inLock -= 1;
          }
        });
        lockTail = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
    );
    setLocks({ request: requestMock });

    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === OUTBOX_KEY) writesInLockDepth.push(inLock);
      originalSetItem.call(this, key, value);
    });

    // Another tab holds the outbox mutex when our drain effect starts.
    let signalBlockerHolding!: () => void;
    const blockerHolding = new Promise<void>((resolve) => {
      signalBlockerHolding = resolve;
    });
    let releaseBlocker!: () => void;
    const blockerGate = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });

    const ownScope = scopedKey('staff-1', 'branch_staff', ['bA'], 'bA');
    const expiredRow: PendingKdsBump = {
      orderId: 'expired-1',
      targetStatus: 'preparing',
      queuedAt: Date.now() - KDS_BUMP_TTL_MS - 60_000,
      scopeKey: ownScope,
    };
    const foreignFreshRow: PendingKdsBump = {
      orderId: 'foreign-fresh',
      targetStatus: 'preparing',
      queuedAt: Date.now() - 1_000,
      scopeKey: 'someone-else::branch_staff::bZ::bZ',
    };
    window.localStorage.setItem(
      OUTBOX_KEY,
      JSON.stringify([expiredRow, foreignFreshRow]),
    );
    writesInLockDepth.length = 0;
    requestedLocks.length = 0;

    // Tab B holds the lock across its read-modify-write (simulated async tab work).
    const tabBFlight = withKdsOutboxLock(async () => {
      signalBlockerHolding();
      await blockerGate;
      const raw = window.localStorage.getItem(OUTBOX_KEY);
      const parsed = raw ? (JSON.parse(raw) as PendingKdsBump[]) : [];
      const concurrentRow: PendingKdsBump = {
        orderId: 'concurrent-other-tab',
        targetStatus: 'ready',
        queuedAt: Date.now(),
        scopeKey: 'other-terminal::branch_staff::bZ::bZ',
      };
      window.localStorage.setItem(
        OUTBOX_KEY,
        JSON.stringify([...parsed, concurrentRow]),
      );
    });

    await blockerHolding;
    await mount(); // drain effect queues its prune behind Tab B's held lock

    releaseBlocker();
    await tabBFlight;
    await act(async () => {
      await microFlush(40);
    });

    const finalRaw = window.localStorage.getItem(OUTBOX_KEY);
    const finalRows = finalRaw ? (JSON.parse(finalRaw) as PendingKdsBump[]) : [];
    // Concurrent enqueue survived and foreign fresh row was kept; expired gone.
    expect(finalRows.map((r) => r.orderId)).toEqual([
      'foreign-fresh',
      'concurrent-other-tab',
    ]);
    // The prune must have gone through the cross-tab mutex and never written
    // storage outside a held lock.
    expect(requestedLocks.filter((n) => n === LOCK_NAME).length).toBeGreaterThanOrEqual(2);
    expect(writesInLockDepth.length).toBeGreaterThanOrEqual(2);
    expect(writesInLockDepth.every((depth) => depth > 0)).toBe(true);
    // Expiry was reported for exactly the 1 expired row, and nothing replayed
    // the foreign-scope rows.
    expect(h.mutateAsync).not.toHaveBeenCalled();
    expect(
      h.toastError.mock.calls.some((call) =>
        String(call[0]).includes('1 offline bump(s) expired - discarded'),
      ),
    ).toBe(true);
  });

  it('never verifies or alarms on a cached one-shot seed; age-bounds adoption and stamps dataUpdatedAt', async () => {
    const seedOrder = orderDoc('seed-ticket', 'pending');
    const resolvedBranchIds = resolveScopedBranchIds(
      { role: 'branch_staff', branchIds: ['bA'] },
      'bA',
    );
    const seedUpdatedAt = Date.now() - 15_000;

    h.ordersValue = {
      orders: [seedOrder],
      isLoading: false, // cache hit settles immediately without a network fetch
      error: null,
      ordersDataScope: {
        userId: 'staff-1',
        role: 'branch_staff',
        resolvedBranchIds,
        selectedBranchId: 'bA',
      },
      dataUpdatedAt: seedUpdatedAt,
      refetch: () => {},
      windowCapped: false,
    };

    await mount();

    // Even with a fresh cached seed shown on screen, verification and alarm
    // arming must wait for a live server snapshot.
    expect(latest!.activeOrders.map((o) => o.id)).toEqual(['seed-ticket']);
    expect(latest!.dataVerified).toBe(false);
    expect(latest!.streamStatus).toBe('connecting');
    expect(latest!.lastRefreshAt).toBe(seedUpdatedAt);
    expect(
      formatKdsDataAge(Date.now(), latest!.lastRefreshAt, false),
    ).toContain('15s');
    expect(h.syncCalls).toEqual([]);
    expect(h.cueCalls.filter(([fired]) => fired)).toEqual([]);
    expect(h.listeners.length).toBeGreaterThan(0);

    // A seed older than KDS_SEED_CACHE_MAX_AGE_MS is not adopted as makeline data.
    const staleUpdatedAt = Date.now() - KDS_SEED_CACHE_MAX_AGE_MS - 5_000;
    h.ordersValue = {
      ...h.ordersValue,
      orders: [orderDoc('too-old-seed', 'pending')],
      dataUpdatedAt: staleUpdatedAt,
    };
    // Fresh mount in a new scope selection so `streamHydratedRef` is clean.
    h.selectedBranchId = null;
    h.user = { id: 'staff-2', role: 'branch_owner', branchIds: ['bA'], cityIds: [] };
    await rerender();
    expect(latest!.activeOrders.map((o) => o.id)).not.toContain('too-old-seed');
    expect(latest!.dataVerified).toBe(false);
    expect(h.syncCalls).toEqual([]);

    // Now deliver a live server snapshot with one pending ticket: only NOW is
    // the board verified and the repeating alarm armed (silently).
    await deliverLastSnapshot([orderDoc('live-ticket', 'pending', 'bA')]);
    expect(latest!.dataVerified).toBe(true);
    expect(latest!.streamStatus).toBe('live');
    expect(latest!.lastRefreshAt).toBeGreaterThan(seedUpdatedAt);
    expect(h.syncCalls).toContainEqual([1, { silent: true }]);
    expect(h.cueCalls.filter(([fired]) => fired)).toEqual([]);
  });

  it('holds a confirmed HTTP bump lock until echo (or 5s timeout) so a rapid second tap never sends stale expectedStatus', async () => {
    vi.useFakeTimers();
    h.ordersValue = {
      orders: [],
      isLoading: false,
      error: null,
      ordersDataScope: null,
      dataUpdatedAt: 0,
      refetch: () => {},
      windowCapped: false,
    };

    await mount();
    await deliverLastSnapshot([
      orderDoc('A', 'pending'),
      orderDoc('B', 'pending'),
    ]);
    expect(latest!.activeOrders.map((o) => o.id).sort()).toEqual(['A', 'B']);

    // Confirmed HTTP bump on A: HTTP resolves, but snapshot has NOT echoed yet.
    await act(async () => {
      await latest!.bumpOrder('A', 'preparing');
      await microFlush();
    });
    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(h.mutateAsync).toHaveBeenLastCalledWith({
      orderId: 'A',
      status: 'preparing',
      expectedStatus: 'pending',
    });
    expect(latest!.bumpingIds['A']).toBe(true);

    // Rapid second tap while card still displays 'pending' must NOT POST.
    await act(async () => {
      await latest!.bumpOrder('A', 'ready');
      await latest!.bumpOrder('A', 'preparing');
      await microFlush();
    });
    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(h.toastError).not.toHaveBeenCalledWith(
      'Another terminal already moved this order — refreshing',
      expect.anything(),
    );

    // Firestore echo arrives: card unlocks and is interactive with new status.
    await deliverLastSnapshot([
      orderDoc('A', 'preparing'),
      orderDoc('B', 'pending'),
    ]);
    expect(latest!.bumpingIds['A']).toBeFalsy();

    await act(async () => {
      await latest!.bumpOrder('A', 'ready');
      await microFlush();
    });
    expect(h.mutateAsync).toHaveBeenCalledTimes(2);
    expect(h.mutateAsync).toHaveBeenLastCalledWith({
      orderId: 'A',
      status: 'ready',
      expectedStatus: 'preparing',
    });
    // Clean up A's second echo lock via echo so only B tests the timeout path.
    await deliverLastSnapshot([
      orderDoc('A', 'ready'),
      orderDoc('B', 'pending'),
    ]);
    expect(latest!.bumpingIds['A']).toBeFalsy();

    // Timeout fallback: bump B, drop echo; second tap ignored; after 5s card
    // unlocks and can bump again (sending current displayed expectedStatus).
    await act(async () => {
      await latest!.bumpOrder('B', 'preparing');
      await microFlush();
    });
    expect(latest!.bumpingIds['B']).toBe(true);
    await act(async () => {
      await latest!.bumpOrder('B', 'ready');
      await microFlush();
    });
    expect(h.mutateAsync).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(KDS_BUMP_ECHO_TIMEOUT_MS);
      await microFlush();
    });
    expect(latest!.bumpingIds['B']).toBeFalsy();

    await act(async () => {
      await latest!.bumpOrder('B', 'ready');
      await microFlush();
    });
    expect(h.mutateAsync).toHaveBeenCalledTimes(4);
    expect(h.mutateAsync).toHaveBeenLastCalledWith({
      orderId: 'B',
      status: 'ready',
      expectedStatus: 'pending',
    });
  });
});
