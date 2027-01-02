// @vitest-environment jsdom
/**
 * Regression coverage for three KDS live-stream defects:
 *  1. A burst primary snapshot whose alias `getDocs` rejects used to publish
 *     direct-only rows and mark the scope verified — wiping visible Delivery
 *     tickets. The board must fall back to last known good aliased docs and
 *     disclose the degraded merge (`aliasStoreDegraded`, no fresh stamp).
 *  2. A `online` reconnect must resubscribe a listener that errored BEFORE
 *     `streamHydrated` (where the watchdog never runs) with a clean per-feed
 *     failure map, without blanking retained orders.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
}

interface RecordedListener {
  onNext: (snap: {
    docs: Array<{ id: string; data: () => Record<string, unknown> }>;
    size: number;
    metadata?: { fromCache: boolean };
  }) => void;
  onError: (err: unknown) => void;
  unsubscribe: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(() => ({
  listeners: [] as RecordedListener[],
  aliasImpl: (async () => []) as () => Promise<
    Array<{ id: string; data: Record<string, unknown> }>
  >,
  ordersValue: null as unknown,
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments }),
  query: (base: unknown, ...constraints: unknown[]) => ({ base, constraints }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  orderBy: (field: string, direction: string) => ({ field, direction }),
  limit: (count: number) => ({ count }),
  onSnapshot: (
    _q: unknown,
    onNext: RecordedListener['onNext'],
    onError?: RecordedListener['onError'],
  ) => {
    const unsubscribe = vi.fn();
    h.listeners.push({
      onNext,
      onError: onError ?? (() => {}),
      unsubscribe,
    });
    return unsubscribe;
  },
}));

vi.mock('@/config/firebase', () => ({ db: { __mockDb: true } }));
vi.mock('@/utils/orderContract', async (original) => ({
  ...(await original<typeof import('@/utils/orderContract')>()),
  fetchAliasedStoreOrders: () => h.aliasImpl(),
}));
vi.mock('@/hooks/useOrders', () => ({ useOrders: () => h.ordersValue }));
vi.mock('@/utils/kdsAudio', () => ({
  playKDSArrivalCue: vi.fn(),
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
import type { User } from '@/types';

type HookResult = ReturnType<typeof useKDSRealtimeStream>;
let latest: HookResult | null = null;

function Harness() {
  latest = useKDSRealtimeStream();
  return (
    <ul data-testid="board">
      {latest.activeOrders.map((o) => (
        <li key={o.id} data-order-id={o.id}>
          {o.id}
        </li>
      ))}
    </ul>
  );
}

function orderDoc(
  id: string,
  branchId: string,
  overrides: Record<string, unknown> = {},
): FakeDoc {
  const createdAt = '2026-12-30T08:00:00.000Z';
  return {
    id,
    data: {
      branchId,
      status: 'pending',
      paymentMethod: 'razorpay',
      paymentChannel: 'razorpay',
      createdAt,
      updatedAt: createdAt,
      store: {},
      address: {},
      totals: {},
      items: [],
      ...overrides,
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

describe('useKDSRealtimeStream — alias fallback retention & online reconnect', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((notify) => act(notify));
    h.listeners.length = 0;
    h.aliasImpl = async () => [];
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
    vi.restoreAllMocks();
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
        metadata: { fromCache: false },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function renderedOrderIds(): string[] {
    return Array.from(container!.querySelectorAll('li[data-order-id]'))
      .map((el) => el.getAttribute('data-order-id'))
      .filter((id): id is string => id !== null)
      .sort();
  }

  it('single-chunk: an alias getDocs rejection keeps last-known-good aliased Delivery orders on screen and marks the read degraded', async () => {
    // b01 is not a registry Delivery-linked branch, so hasScopedDeliveryFeed is
    // false and there is exactly ONE primary listener. branch_owner (unlike the
    // global brand_owner) scopes to its branchIds array.
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: ['b01'] });
    const aliasedDelivery = orderDoc('delivery_alias_1', 'b01', {
      store: { id: 'str_901' },
      orderType: 'delivery',
    });
    h.aliasImpl = async () => [
      { id: aliasedDelivery.id, data: aliasedDelivery.data },
    ];
    await mount();

    await deliver(0, [orderDoc('direct_1', 'b01')]);

    expect(renderedOrderIds()).toEqual(['delivery_alias_1', 'direct_1']);
    expect(latest?.aliasStoreDegraded).toBe(false);
    expect(latest?.dataVerified).toBe(true);
    expect(latest?.streamStatus).toBe('live');
    const verifiedRefreshAt = latest?.lastRefreshAt ?? 0;
    expect(verifiedRefreshAt).toBeGreaterThan(0);

    // Burst next snapshot: primary direct feed updates, alias `getDocs` rejects.
    h.aliasImpl = async () => {
      throw Object.assign(new Error('Missing or insufficient permissions'), {
        code: 'permission-denied',
      });
    };
    await deliver(0, [orderDoc('direct_1', 'b01'), orderDoc('direct_2', 'b01')]);

    // The aliased Delivery ticket was NOT wiped by the direct-only fallback, and
    // genuinely new direct tickets still arrive.
    expect(renderedOrderIds()).toEqual([
      'delivery_alias_1',
      'direct_1',
      'direct_2',
    ]);
    // Honest degraded disclosure, and no fresh-verification timestamp stamped.
    expect(latest?.aliasStoreDegraded).toBe(true);
    expect(latest?.lastRefreshAt).toBe(verifiedRefreshAt);

    // A later successful alias read clears the degraded flag and refreshes the
    // retained alias page.
    h.aliasImpl = async () => [];
    await deliver(0, [orderDoc('direct_1', 'b01'), orderDoc('direct_2', 'b01')]);
    expect(latest?.aliasStoreDegraded).toBe(false);
  });

  it('multi-chunk: a burst alias rejection keeps last-known-good aliased Delivery orders alongside chunk rows', async () => {
    const branchIds23 = Array.from(
      { length: 23 },
      (_, i) => `c${String(i).padStart(2, '0')}`,
    );
    signInAs({ id: 'owner_1', role: 'branch_owner', branchIds: branchIds23 });
    const aliasedDelivery = orderDoc('delivery_chunk_alias', 'c00', {
      store: { id: 'str_902' },
    });
    h.aliasImpl = async () => [
      { id: aliasedDelivery.id, data: aliasedDelivery.data },
    ];
    await mount();
    expect(h.listeners).toHaveLength(3);

    await deliver(0, [orderDoc('c_doc_0', 'c00')]);
    await deliver(1, [orderDoc('c_doc_1', 'c10')]);
    await deliver(2, [orderDoc('c_doc_2', 'c20')]);
    expect(renderedOrderIds()).toEqual([
      'c_doc_0',
      'c_doc_1',
      'c_doc_2',
      'delivery_chunk_alias',
    ]);

    h.aliasImpl = async () => {
      throw new Error('offline');
    };
    await deliver(0, [
      orderDoc('c_doc_0', 'c00'),
      orderDoc('c_doc_0_new', 'c00'),
    ]);

    expect(renderedOrderIds()).toEqual([
      'c_doc_0',
      'c_doc_0_new',
      'c_doc_1',
      'c_doc_2',
      'delivery_chunk_alias',
    ]);
    expect(latest?.aliasStoreDegraded).toBe(true);
  });

  it('resubscribes on window `online` after a failure BEFORE streamHydrated, with a clean failure map', async () => {
    signInAs({ id: 'staff_1', role: 'branch_staff', branchIds: ['b01'] });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await mount();

    expect(h.listeners).toHaveLength(1);
    expect(latest?.streamStatus).toBe('connecting');

    // Terminal Firestore error before any snapshot: latches this generation.
    await act(async () => {
      h.listeners[0].onError(
        Object.assign(new Error('network unavailable'), { code: 'unavailable' }),
      );
    });
    expect(latest?.streamStatus).toBe('live_unavailable');
    expect(latest?.streamError).not.toBeNull();

    // Reconnect: window `online` tears down the dead generation and subscribes a
    // fresh listener instead of sitting broken until manual refresh.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(h.listeners).toHaveLength(2);
    expect(h.listeners[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(latest?.streamError).toBeNull();

    // The new generation is NOT poisoned by the old generation's feedFailures.
    await deliver(1, [orderDoc('after_reconnect', 'b01')]);
    expect(latest?.streamStatus).toBe('live');
    expect(renderedOrderIds()).toEqual(['after_reconnect']);
  });

  it('online reconnect preserves live orders on screen, ignores navigator.onLine === false and throttles storms', async () => {
    signInAs({ id: 'staff_1', role: 'branch_staff', branchIds: ['b01'] });
    const onLineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await mount();
    await deliver(0, [orderDoc('kept_1', 'b01')]);
    expect(latest?.streamStatus).toBe('live');
    expect(renderedOrderIds()).toEqual(['kept_1']);

    onLineSpy.mockReturnValue(false);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(h.listeners).toHaveLength(1);

    onLineSpy.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(h.listeners).toHaveLength(2);
    expect(h.listeners[0].unsubscribe).toHaveBeenCalledTimes(1);
    // Board was NOT reset to blank while the new generation re-subscribes.
    expect(renderedOrderIds()).toEqual(['kept_1']);

    // A second `online` within 5s is throttled (no listener churn storm).
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(h.listeners).toHaveLength(2);

    // The resubscribed listener still delivers updates normally.
    await deliver(1, [orderDoc('kept_1', 'b01'), orderDoc('kept_2', 'b01')]);
    expect(latest?.streamStatus).toBe('live');
    expect(renderedOrderIds()).toEqual(['kept_1', 'kept_2']);
  });

  it('scoped: a fromCache snapshot after refresh() keeps dataVerified and rendered tickets instead of blanking to error', async () => {
    signInAs({ id: 'staff_1', role: 'branch_staff', branchIds: ['b01'] });
    await mount();

    await deliver(0, [orderDoc('live_1', 'b01')]);
    expect(latest?.dataVerified).toBe(true);
    expect(latest?.streamStatus).toBe('live');
    expect(renderedOrderIds()).toEqual(['live_1']);

    // Simulate watchdog / manual refresh / 409 conflict resubscribe.
    await act(async () => {
      latest?.refresh();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(h.listeners).toHaveLength(2);

    // Resubscribed listener emits a cached initial snapshot first.
    await act(async () => {
      h.listeners[1].onNext({
        docs: [],
        size: 0,
        metadata: { fromCache: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Verified tickets and dataVerified MUST persist; streamStatus reports connecting,
    // never live_unavailable / unverified error state.
    expect(latest?.dataVerified).toBe(true);
    expect(latest?.streamStatus).toBe('connecting');
    expect(renderedOrderIds()).toEqual(['live_1']);

    // Once the server snapshot lands, stream returns to live.
    await deliver(1, [orderDoc('live_1', 'b01'), orderDoc('live_2', 'b01')]);
    expect(latest?.dataVerified).toBe(true);
    expect(latest?.streamStatus).toBe('live');
    expect(renderedOrderIds()).toEqual(['live_1', 'live_2']);
  });

  it('global: a fromCache snapshot after refresh() keeps dataVerified and rendered tickets without poisoning retained pages', async () => {
    signInAs({ id: 'owner_1', role: 'brand_owner', branchIds: [] });
    await mount();

    // Global scope subscribes primary (createdAt, listener 0) + delivery (placedAt, listener 1).
    expect(h.listeners).toHaveLength(2);
    await deliver(0, [orderDoc('global_direct_1', 'b01')]);
    await deliver(1, [
      {
        id: 'global_del_1',
        data: {
          ...orderDoc('global_del_1', 'b01').data,
          createdAt: undefined,
          placedAt: '2026-12-30T08:01:00.000Z',
        },
      },
    ]);
    expect(latest?.dataVerified).toBe(true);
    expect(latest?.streamStatus).toBe('live');
    expect(renderedOrderIds()).toEqual(['global_del_1', 'global_direct_1']);

    await act(async () => {
      latest?.refresh();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(h.listeners).toHaveLength(4);

    // Resubscribed primary emits a stale cached empty snapshot.
    await act(async () => {
      h.listeners[2].onNext({
        docs: [],
        size: 0,
        metadata: { fromCache: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(latest?.dataVerified).toBe(true);
    expect(latest?.streamStatus).toBe('connecting');
    expect(renderedOrderIds()).toEqual(['global_del_1', 'global_direct_1']);

    // Server snapshots arrive on both feeds and restore live.
    await deliver(2, [orderDoc('global_direct_1', 'b01')]);
    await deliver(3, [
      {
        id: 'global_del_1',
        data: {
          ...orderDoc('global_del_1', 'b01').data,
          createdAt: undefined,
          placedAt: '2026-12-30T08:01:00.000Z',
        },
      },
    ]);
    expect(latest?.dataVerified).toBe(true);
    expect(latest?.streamStatus).toBe('live');
    expect(renderedOrderIds()).toEqual(['global_del_1', 'global_direct_1']);
  });
});
