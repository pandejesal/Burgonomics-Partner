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
  }>,
  unsubscribes: 0,
}));

vi.mock('@/core/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', name })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value })),
  orderBy: vi.fn((field: string, direction: string) => ({ kind: 'orderBy', field, direction })),
  limit: vi.fn((n: number) => ({ kind: 'limit', n })),
  query: vi.fn((col: unknown, ...constraints: unknown[]) => ({ col, constraints })),
  onSnapshot: vi.fn((q: any, next: (snapshot: unknown) => void, error: (err: Error) => void) => {
    captured.queries.push({ constraints: q.constraints, next, error });
    return () => {
      captured.unsubscribes += 1;
    };
  }),
  getDocs: vi.fn(),
  doc: vi.fn(),
  getDoc: vi.fn(),
  Timestamp: {
    fromDate: (date: Date) => ({ __timestamp: date.getTime() }),
    now: () => ({ __timestamp: Date.now() }),
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({ user: { id: 'u1', role: 'branch_owner', branchIds: ['branch_a'] } }),
    subscribe: () => () => {},
  },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({ partnerFunctionsApi: { bumpOrderStatus: vi.fn() } }));

import { adminOrdersService, summarizeTodayCompleted } from '../src/admin/services/adminOrdersService';
import { startOfIstDay } from '../src/utils/analyticsMath';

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
    vi.clearAllMocks();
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
});
