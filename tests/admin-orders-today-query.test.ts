import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * W4-R3-F2 — the OMS "today" KPIs must be a real, IST-day-bounded query.
 *
 * The board's live feed only carries `LIVE_STATUSES`, so both cards read 0/₹0
 * forever. This pins the replacement contract:
 *   - one listener per authorised branch chunk (the same `branchId in` shape the
 *     live board and analytics use — no new composite index),
 *   - the lower bound is IST midnight (UTC+05:30), not the device's midnight,
 *   - only Completed work counts, revenue only for Paid completions,
 *   - a full page is disclosed as truncated instead of presented as complete.
 */

const captured = vi.hoisted(() => ({
  queries: [] as Array<{
    constraints: Array<{ kind: string; field?: string; op?: string; value?: unknown; direction?: string; n?: number }>;
    next: (snapshot: unknown) => void;
    error: (err: Error) => void;
    stopped: boolean;
  }>,
  registry: [] as Array<{
    next: (snapshot: unknown) => void;
    error: (err: Error) => void;
    stopped: boolean;
  }>,
  unsubscribes: 0,
}));

const auth = vi.hoisted(() => ({
  user: { id: 'u1', role: 'branch_owner', branchIds: ['branch_a'] } as any,
  listeners: new Set<(state: any) => void>(),
}));

vi.mock('@/core/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', name })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value })),
  orderBy: vi.fn((field: string, direction: string) => ({ kind: 'orderBy', field, direction })),
  limit: vi.fn((n: number) => ({ kind: 'limit', n })),
  query: vi.fn((col: unknown, ...constraints: unknown[]) => ({ col, constraints })),
  onSnapshot: vi.fn((target: any, optionsOrNext: any, nextOrError: any, maybeError?: any) => {
    if (target?.kind === 'doc') {
      const next = typeof optionsOrNext === 'function' ? optionsOrNext : nextOrError;
      const error = typeof optionsOrNext === 'function' ? nextOrError : maybeError;
      const listener = { next, error, stopped: false };
      captured.registry.push(listener);
      return () => {
        listener.stopped = true;
      };
    }
    captured.queries.push({
      constraints: target.constraints,
      next: optionsOrNext,
      error: nextOrError,
      stopped: false,
    });
    const entry = captured.queries[captured.queries.length - 1];
    return () => {
      entry.stopped = true;
      captured.unsubscribes += 1;
    };
  }),
  getDocs: vi.fn(),
  doc: vi.fn((_db: unknown, collectionName: string, id: string) => ({
    kind: 'doc',
    collectionName,
    id,
  })),
  getDoc: vi.fn(),
  Timestamp: {
    fromDate: (date: Date) => ({ __timestamp: date.getTime() }),
    now: () => ({ __timestamp: Date.now() }),
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({ user: auth.user }),
    subscribe: (listener: (state: any) => void) => {
      auth.listeners.add(listener);
      return () => auth.listeners.delete(listener);
    },
  },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({ partnerFunctionsApi: { bumpOrderStatus: vi.fn() } }));

import { adminOrdersService, summarizeTodayCompleted } from '../src/admin/services/adminOrdersService';
import { startOfIstDay } from '../src/utils/analyticsMath';
import { getDocs } from 'firebase/firestore';

const openOrder = (id: string) => ({
  id,
  data: () => ({
    branchId: 'branch_a',
    store: { id: 'branch_a', name: 'A' },
    status: 'delivered',
    paymentStatus: 'paid',
    items: [],
    totals: { subtotal: 250, grandTotal: 250 },
    pricing: { grandTotal: 250 },
    orderType: 'takeaway',
    createdAt: Date.now(),
  }),
});

/** Minimal QuerySnapshot shape the service reads: `size` + `forEach`. */
const snapshot = (rows: Array<{ id: string; data: () => Record<string, unknown> }>, size = rows.length) => ({
  size,
  forEach: (visit: (row: { id: string; data: () => Record<string, unknown> }) => void) =>
    rows.forEach(visit),
});

function dayBoundOf(constraints: Array<{ field?: string; op?: string; value?: any }>) {
  const bound = constraints.find((c) => c.field === 'createdAt' && c.op === '>=');
  expect(bound, 'the query must be bounded to the IST day').toBeTruthy();
  return Number(bound!.value.__timestamp);
}

/** Let the service's alias promise chain settle (no timers involved). */
async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

describe('summarizeTodayCompleted', () => {
  it('counts completed work and sums only Paid completions', () => {
    const summary = summarizeTodayCompleted([
      { orderStatus: 'Completed', paymentStatus: 'Paid', totals: { grandTotal: 250 } },
      { orderStatus: 'Completed', paymentStatus: 'Pending', totals: { grandTotal: 999 } },
      { orderStatus: 'Completed', paymentStatus: 'Refunded', totals: { grandTotal: 400 } },
      { orderStatus: 'Cancelled', paymentStatus: 'Paid', totals: { grandTotal: 500 } },
      { orderStatus: 'New', paymentStatus: 'Paid', totals: { grandTotal: 100 } },
    ]);
    expect(summary).toEqual({ completedCount: 3, paidRevenue: 250 });
  });

  it('ignores a non-finite total instead of producing NaN rupees', () => {
    expect(
      summarizeTodayCompleted([
        { orderStatus: 'Completed', paymentStatus: 'Paid', totals: { grandTotal: Number.NaN } },
      ]),
    ).toEqual({ completedCount: 1, paidRevenue: 0 });
  });
});

describe('listenTodayCompletedOrders', () => {
  beforeEach(() => {
    captured.queries = [];
    captured.registry = [];
    captured.unsubscribes = 0;
    auth.user = { id: 'u1', role: 'branch_owner', branchIds: ['branch_a'] };
    auth.listeners.clear();
    vi.clearAllMocks();
    vi.mocked(getDocs).mockReset();
  });

  it('merges the bounded Delivery alias page for a brand reader, keeping only in-scope rows', async () => {
    auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    const errors: Error[] = [];
    const deliveryDoc = {
      id: 'ord_delivery',
      data: () => ({
        // Delivery-shaped: store.id only, NO branchId.
        store: { id: 'demo' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal: 250 },
        orderType: 'delivery',
        createdAt: Date.now(),
      }),
    };
    const unlinkedDoc = {
      id: 'ord_unlinked',
      data: () => ({
        store: { id: 'str_other' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal: 999 },
        orderType: 'delivery',
        createdAt: Date.now(),
      }),
    };
    vi.mocked(getDocs).mockResolvedValue({ docs: [deliveryDoc, unlinkedDoc] } as never);

    adminOrdersService.listenTodayCompletedOrders(
      'demo',
      (stats) => published.push(stats),
      (err) => errors.push(err),
    );

    await vi.waitFor(() => expect(published.length).toBeGreaterThan(0));
    expect(errors).toHaveLength(0);
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
  });

  it('does not issue the brand-wide alias read for a branch_owner with a linked store', () => {
    auth.user = { id: 'u1', role: 'branch_owner', branchIds: ['demo'] };
    adminOrdersService.listenTodayCompletedOrders('demo', () => {}, () => {});

    expect(captured.queries).toHaveLength(1);
    // A branch cannot prove brand-wide access; the page discloses the
    // Delivery-linked exclusion instead of asking for a denied read.
    expect(getDocs).not.toHaveBeenCalled();
  });

  it('counts an order once when the branch chunk and the alias page overlap', async () => {
    auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    const overlapping = {
      id: 'ord_dup',
      data: () => ({
        branchId: 'demo',
        store: { id: 'demo' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal: 250 },
        createdAt: Date.now(),
      }),
    };
    vi.mocked(getDocs).mockResolvedValue({ docs: [overlapping] } as never);

    adminOrdersService.listenTodayCompletedOrders('demo', (stats) => published.push(stats), () => {});
    await flushMicrotasks();

    captured.queries[0].next(snapshot([overlapping]));

    // Same document id from both reads: one order, one revenue line.
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
  });

  it('excludes an alias doc placed before IST midnight while keeping today rows', async () => {
    auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    const aliasDoc = (id: string, createdAt: number, grandTotal: number) => ({
      id,
      data: () => ({
        store: { id: 'demo' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal },
        createdAt,
      }),
    });
    const dayStart = startOfIstDay(new Date()).getTime();
    vi.mocked(getDocs).mockResolvedValue({
      docs: [
        aliasDoc('ord_yesterday', dayStart - 1, 400),
        aliasDoc('ord_today', dayStart + 60_000, 250),
      ],
    } as never);

    adminOrdersService.listenTodayCompletedOrders('demo', (stats) => published.push(stats), () => {});
    await flushMicrotasks();

    // The chunk queries carry the day bound; the alias read does not, so the
    // merge must apply it itself or yesterday's money lands under today.
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
  });

  it('issues the alias read once per scope start and again after the IST midnight rollover', async () => {
    vi.useFakeTimers();
    try {
      // 23:59:59 IST on Dec 19 (18:29:59Z): the rollover timer fires in 2s.
      vi.setSystemTime(new Date('2026-12-19T18:29:59.000Z'));
      auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
      vi.mocked(getDocs).mockResolvedValue({ docs: [] } as never);
      const stop = adminOrdersService.listenTodayCompletedOrders('demo', () => {}, () => {});
      await flushMicrotasks();
      expect(getDocs).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      await flushMicrotasks();

      // A new IST day is a new scope start: the alias page is read again so
      // the KPI is not stuck on yesterday's set until a manual reload.
      expect(getDocs).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a duplicate registry emission of the same scope issues no extra reads', async () => {
    auth.user = { id: 'reg_1', role: 'regional_manager', branchIds: ['forged'] };
    vi.mocked(getDocs).mockResolvedValue({ docs: [] } as never);
    const stop = adminOrdersService.listenTodayCompletedOrders('all', () => {}, () => {});

    const registry = { role: 'regional_manager', branchIds: ['branch_a'] };
    registryListener().next(registrySnapshot(registry));
    expect(captured.queries).toHaveLength(1);
    await flushMicrotasks();
    // A regional cannot prove brand-wide access: no alias read is ever issued.
    expect(getDocs).not.toHaveBeenCalled();

    registryListener().next(registrySnapshot(registry));
    // Same resolved scope: the listeners (and the day window) are not rebuilt.
    expect(captured.queries).toHaveLength(1);
    expect(getDocs).not.toHaveBeenCalled();
    stop();
  });

  it('queries only today (IST) for the authorised branch, newest first and bounded', () => {
    const stop = adminOrdersService.listenTodayCompletedOrders('all', () => {}, () => {});

    expect(captured.queries).toHaveLength(1);
    const { constraints } = captured.queries[0];
    const branchTerm = constraints.find((c) => c.field === 'branchId');
    expect(branchTerm).toMatchObject({ kind: 'where', op: 'in', value: ['branch_a'] });
    expect(constraints.find((c) => c.kind === 'orderBy')).toMatchObject({
      field: 'createdAt',
      direction: 'desc',
    });
    expect(constraints.find((c) => c.kind === 'limit')?.n).toBe(500);

    // IST midnight == 18:30Z the previous UTC day.
    const expected = startOfIstDay(new Date()).getTime();
    expect(dayBoundOf(constraints)).toBe(expected);
    expect(new Date(dayBoundOf(constraints)).toISOString()).toMatch(/T18:30:00\.000Z$/);

    stop();
    expect(captured.unsubscribes).toBe(1);
  });

  it('brand-wide: follows both ordered schemas and counts a placedAt-only Delivery doc', () => {
    auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    const stop = adminOrdersService.listenTodayCompletedOrders(null, (stats) => published.push(stats), () => {});

    // createdAt AND placedAt: a Delivery doc without createdAt is invisible to
    // the createdAt feed, and a global alias read has no store ids to select.
    expect(captured.queries).toHaveLength(2);
    const orderedFields = captured.queries.map(
      (q) => q.constraints.find((c) => c.kind === 'orderBy')?.field,
    );
    expect(orderedFields).toEqual(['createdAt', 'placedAt']);
    const dayStart = startOfIstDay(new Date()).getTime();
    for (const [index, q] of captured.queries.entries()) {
      const bound = q.constraints.find((c) => c.op === '>=');
      expect(bound).toMatchObject({ kind: 'where', field: orderedFields[index], op: '>=' });
      expect(Number((bound!.value as any).__timestamp)).toBe(dayStart);
    }

    const placedAtOnly = {
      id: 'ord_delivery',
      data: () => ({
        // Delivery-shaped: store.id only, NO branchId, NO createdAt.
        store: { id: 'demo' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal: 250 },
        orderType: 'delivery',
        placedAt: Date.now(),
      }),
    };
    captured.queries[1].next(snapshot([placedAtOnly]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });

    // A full placedAt page is still a disclosed bound, never completeness.
    captured.queries[1].next(snapshot([placedAtOnly], 500));
    expect(published.at(-1)!.truncated).toBe(true);

    // Cleanup retires BOTH schema feeds, not just the createdAt one.
    stop();
    expect(captured.unsubscribes).toBe(2);
  });

  it('brand-wide: a doc carrying both timestamps is counted once across the two feeds', () => {
    auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    adminOrdersService.listenTodayCompletedOrders(null, (stats) => published.push(stats), () => {});

    const both = {
      id: 'ord_both',
      data: () => ({
        branchId: 'branch_a',
        store: { id: 'branch_a' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal: 250 },
        createdAt: Date.now(),
        placedAt: Date.now(),
      }),
    };
    captured.queries[0].next(snapshot([both]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });

    // The placedAt feed pages the same document: the createdAt copy owns it.
    captured.queries[1].next(snapshot([both]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
  });

  it('brand-wide: a placedAt-only Delivery doc from yesterday is outside the IST day', () => {
    auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    adminOrdersService.listenTodayCompletedOrders(null, (stats) => published.push(stats), () => {});

    const dayStart = startOfIstDay(new Date()).getTime();
    const deliveryDoc = (id: string, placedAt: number, grandTotal: number) => ({
      id,
      data: () => ({
        store: { id: 'demo' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal },
        placedAt,
      }),
    });
    captured.queries[1].next(snapshot([deliveryDoc('ord_yesterday', dayStart - 1, 400)]));
    expect(published.at(-1)).toEqual({ completedCount: 0, paidRevenue: 0, truncated: false });

    captured.queries[1].next(snapshot([deliveryDoc('ord_today', dayStart + 60_000, 250)]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
  });

  it('brand-wide: a non-Timestamp createdAt never hides a Delivery doc from the placedAt feed', () => {
    auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    adminOrdersService.listenTodayCompletedOrders(null, (stats) => published.push(stats), () => {});

    const dayStart = startOfIstDay(new Date()).getTime();
    const deliveryDoc = (id: string, createdAt: unknown, grandTotal: number) => ({
      id,
      data: () => ({
        store: { id: 'demo' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal },
        createdAt,
        placedAt: dayStart + 60_000,
      }),
    });

    // The createdAt feed range-serves only Timestamps: null, an ISO string and
    // a number are all silently dropped there, so the placedAt feed is their
    // ONLY read and must publish each exactly once.
    captured.queries[1].next(snapshot([deliveryDoc('ord_null', null, 250)]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });

    captured.queries[1].next(snapshot([deliveryDoc('ord_iso', '2026-12-19T18:31:00.000Z', 400)]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 400, truncated: false });

    captured.queries[1].next(snapshot([deliveryDoc('ord_number', dayStart + 60_000, 100)]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 100, truncated: false });
  });

  it('brand-wide: a Timestamp createdAt keeps the createdAt feed the sole owner', () => {
    auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    adminOrdersService.listenTodayCompletedOrders(null, (stats) => published.push(stats), () => {});

    const dayStart = startOfIstDay(new Date()).getTime();
    const deliveryDoc = (id: string, createdAtMs: number) => ({
      id,
      data: () => ({
        store: { id: 'demo' },
        status: 'delivered',
        paymentStatus: 'paid',
        items: [],
        totals: { grandTotal: 250 },
        createdAt: { toMillis: () => createdAtMs },
        placedAt: dayStart + 120_000,
      }),
    });

    // A Timestamp createdAt from YESTERDAY: the createdAt feed does not page
    // it, and the placedAt feed must not resurrect it as today's order.
    captured.queries[1].next(snapshot([deliveryDoc('ord_ts_yesterday', dayStart - 1)]));
    expect(published.at(-1)).toEqual({ completedCount: 0, paidRevenue: 0, truncated: false });

    // Today's Timestamp is owned by the createdAt feed; a duplicate placedAt
    // delivery of the same id is still one order.
    const today = deliveryDoc('ord_ts_today', dayStart + 60_000);
    captured.queries[0].next(snapshot([today]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
    captured.queries[1].next(snapshot([today]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
  });

  it('publishes completed count and paid revenue from the snapshot', () => {
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    adminOrdersService.listenTodayCompletedOrders('all', (stats) => published.push(stats), () => {});

    captured.queries[0].next(
      snapshot([
        openOrder('ord_1'),
        {
          id: 'ord_2',
          data: () => ({
            branchId: 'branch_a',
            status: 'delivered',
            paymentStatus: 'pending',
            items: [],
            totals: { grandTotal: 999 },
            orderType: 'takeaway',
            createdAt: Date.now(),
          }),
        },
      ]),
    );

    expect(published.at(-1)).toEqual({ completedCount: 2, paidRevenue: 250, truncated: false });
  });

  it('discloses a capped day page instead of claiming it is complete', () => {
    const published: Array<{ truncated: boolean }> = [];
    adminOrdersService.listenTodayCompletedOrders('all', (stats) => published.push(stats), () => {});

    captured.queries[0].next(snapshot([openOrder('ord_1')], 500));
    expect(published.at(-1)!.truncated).toBe(true);
  });

  it('surfaces a read failure instead of a phantom zero', () => {
    const errors: Error[] = [];
    adminOrdersService.listenTodayCompletedOrders('all', () => {}, (err) => errors.push(err));

    captured.queries[0].error(Object.assign(new Error('permission-denied'), { code: 'permission-denied' }));
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(/permission/i);
  });

  it('chunk read error drops the scope key so an identical registry re-emit resubscribes', () => {
    auth.user = { id: 'reg_1', role: 'regional_manager', branchIds: ['forged'] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    const errors: Error[] = [];
    adminOrdersService.listenTodayCompletedOrders(
      'all',
      (stats) => published.push(stats),
      (err) => errors.push(err),
    );
    const registry = { role: 'regional_manager', branchIds: ['branch_a'] };
    registryListener().next(registrySnapshot(registry));
    expect(captured.queries).toHaveLength(1);

    const failedQuery = captured.queries[0];
    failedQuery.next(snapshot([openOrder('ord_1')]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });

    failedQuery.error(new Error('unavailable'));
    expect(errors).toHaveLength(1);
    expect(failedQuery.stopped).toBe(true);

    // Same registry answer as before: only a reset scope key lets it rebuild.
    registryListener().next(registrySnapshot(registry));
    expect(captured.queries).toHaveLength(2);

    const afterError = published.length;
    failedQuery.next(snapshot([openOrder('ord_late')]));
    expect(published.length).toBe(afterError);

    captured.queries[1].next(snapshot([openOrder('ord_2')]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
  });

  it('regional registry: revocation tears down the chunk listeners and a late snapshot cannot republish', () => {
    auth.user = { id: 'reg_1', role: 'regional_manager', branchIds: ['forged'] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    const stop = adminOrdersService.listenTodayCompletedOrders('all', (stats) => published.push(stats), () => {});

    // The registry is the only authority: no order read before it answers.
    expect(captured.registry).toHaveLength(1);
    expect(captured.queries).toHaveLength(0);

    registryListener().next(registrySnapshot({ role: 'regional_manager', branchIds: ['branch_a'] }));
    expect(captured.queries).toHaveLength(1);
    const oldQuery = captured.queries[0];

    oldQuery.next(snapshot([openOrder('ord_1')]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });

    const unsubscribesBefore = captured.unsubscribes;
    registryListener().next(registrySnapshot({ role: 'regional_manager', branchIds: [] }));

    // The money figure is not allowed to outlive the scope that produced it.
    expect(captured.unsubscribes).toBe(unsubscribesBefore + 1);
    expect(oldQuery.stopped).toBe(true);
    expect(published.at(-1)).toEqual({ completedCount: 0, paidRevenue: 0, truncated: false, scopeDenied: true });

    const afterRevocation = published.length;
    oldQuery.next(snapshot([openOrder('ord_2')]));
    expect(published.length).toBe(afterRevocation);
    expect(published.at(-1)).toEqual({ completedCount: 0, paidRevenue: 0, truncated: false, scopeDenied: true });
    stop();
  });

  it('regional registry: a grant subscribes the new scope and its figures replace the zero', () => {
    auth.user = { id: 'reg_1', role: 'regional_manager', branchIds: [] };
    const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
    adminOrdersService.listenTodayCompletedOrders('all', (stats) => published.push(stats), () => {});

    // A cache-served registry proves nothing (same rule as readRegionalRegistry).
    registryListener().next(
      registrySnapshot({ role: 'regional_manager', branchIds: ['branch_a'] }, { fromCache: true }),
    );
    expect(captured.queries).toHaveLength(0);

    registryListener().next(
      registrySnapshot({ role: 'regional_manager', branchIds: ['branch_a', 'branch_b'] }),
    );
    expect(captured.queries).toHaveLength(1);
    expect(captured.queries[0].constraints.find((c) => c.field === 'branchId')).toMatchObject({
      op: 'in',
      value: ['branch_a', 'branch_b'],
    });

    captured.queries[0].next(snapshot([openOrder('ord_1')]));
    expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
  });

  it('midnight rollover rebuilds the day window and drops yesterday from the new caption', () => {
    vi.useFakeTimers();
    try {
      // 23:59:59 IST on Dec 19 (18:29:59Z): the rollover timer fires in 2s.
      vi.setSystemTime(new Date('2026-12-19T18:29:59.000Z'));
      const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
      const stop = adminOrdersService.listenTodayCompletedOrders(
        'all',
        (stats) => published.push(stats),
        () => {},
      );
      expect(captured.queries).toHaveLength(1);
      const oldQuery = captured.queries[0];
      oldQuery.next(snapshot([openOrder('ord_yesterday')]));
      expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });

      // 00:00:01 IST on Dec 20.
      vi.advanceTimersByTime(2_000);

      expect(oldQuery.stopped).toBe(true);
      expect(captured.queries).toHaveLength(2);
      const dayBound = dayBoundOf(captured.queries[1].constraints);
      expect(dayBound).toBe(startOfIstDay(new Date()).getTime());
      expect(new Date(dayBound).toISOString()).toBe('2026-12-19T18:30:00.000Z');

      // The page has no pending state, so the cleared figure is an explicit
      // zero - never yesterday's count under "since 12:00 am IST".
      expect(published.at(-1)).toEqual({ completedCount: 0, paidRevenue: 0, truncated: false });

      const afterRollover = published.length;
      oldQuery.next(snapshot([openOrder('ord_late')]));
      expect(published.length).toBe(afterRollover);
      expect(published.at(-1)).toEqual({ completedCount: 0, paidRevenue: 0, truncated: false });

      captured.queries[1].next(snapshot([openOrder('ord_today')]));
      expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('brand-wide: midnight rollover retires both schema feeds and rebuilds the day window', () => {
    vi.useFakeTimers();
    try {
      // 23:59:59 IST on Dec 19 (18:29:59Z): the rollover timer fires in 2s.
      vi.setSystemTime(new Date('2026-12-19T18:29:59.000Z'));
      auth.user = { id: 'u1', role: 'brand_owner', branchIds: [] };
      const stop = adminOrdersService.listenTodayCompletedOrders(null, () => {}, () => {});
      expect(captured.queries).toHaveLength(2);
      const [createdFeed, placedFeed] = captured.queries;

      vi.advanceTimersByTime(2_000);

      // The old day's feeds are torn down and both schemas re-subscribe under
      // the new IST midnight bound.
      expect(createdFeed.stopped).toBe(true);
      expect(placedFeed.stopped).toBe(true);
      expect(captured.queries).toHaveLength(4);
      for (const q of captured.queries.slice(2)) {
        const bound = q.constraints.find((c) => c.op === '>=');
        expect(Number((bound!.value as any).__timestamp)).toBe(startOfIstDay(new Date()).getTime());
      }
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a dead registry is not resurrected at midnight from its last answer', () => {
    vi.useFakeTimers();
    try {
      // 23:59:59 IST on Dec 19 (18:29:59Z): the rollover timer fires in 2s.
      vi.setSystemTime(new Date('2026-12-19T18:29:59.000Z'));
      auth.user = { id: 'reg_1', role: 'regional_manager', branchIds: ['forged'] };
      const published: Array<{ completedCount: number; paidRevenue: number; truncated: boolean }> = [];
      const errors: Error[] = [];
      adminOrdersService.listenTodayCompletedOrders(
        'all',
        (stats) => published.push(stats),
        (err) => errors.push(err),
      );

      registryListener().next(registrySnapshot({ role: 'regional_manager', branchIds: ['branch_a'] }));
      expect(captured.queries).toHaveLength(1);
      captured.queries[0].next(snapshot([openOrder('ord_1')]));
      expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });

      // The registry listener fails terminally: its last answer is no longer
      // an authority for anything.
      registryListener().error(new Error('permission-denied'));
      expect(errors).toHaveLength(1);
      expect(published.at(-1)).toEqual({ completedCount: 0, paidRevenue: 0, truncated: false });
      const afterError = published.length;
      const queriesAfterError = captured.queries.length;

      // Midnight: the old snapshot must NOT rebuild chunk listeners, and no
      // figure may republish for a scope nobody vouches for.
      vi.advanceTimersByTime(2_000);
      expect(captured.queries).toHaveLength(queriesAfterError);
      expect(published.length).toBe(afterError);

      // A fresh mount gets a fresh registry authority and reads normally.
      adminOrdersService.listenTodayCompletedOrders(
        'all',
        (stats) => published.push(stats),
        () => {},
      );
      registryListener().next(registrySnapshot({ role: 'regional_manager', branchIds: ['branch_a'] }));
      expect(captured.queries).toHaveLength(queriesAfterError + 1);
      captured.queries[captured.queries.length - 1].next(snapshot([openOrder('ord_2')]));
      expect(published.at(-1)).toEqual({ completedCount: 1, paidRevenue: 250, truncated: false });
    } finally {
      vi.useRealTimers();
    }
  });
});

const registrySnapshot = (
  data: Record<string, unknown> | null,
  options: { fromCache?: boolean; hasPendingWrites?: boolean } = {},
) => ({
  exists: () => data !== null,
  data: () => data,
  metadata: {
    fromCache: options.fromCache ?? false,
    hasPendingWrites: options.hasPendingWrites ?? false,
  },
});

const registryListener = () => {
  const listener = [...captured.registry].reverse().find((entry) => !entry.stopped);
  expect(listener, 'the regional registry listener must be subscribed').toBeTruthy();
  return listener!;
};
