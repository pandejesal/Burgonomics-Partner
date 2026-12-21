import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Round-2 audit findings A + E on the Control Room orders service:
 *
 * A) The OMS cancel guard needs the dispatch/courier evidence that the board
 *    rows carry: toRichOrder must preserve a live booking id, delivery status,
 *    the pending-cancel record and the server's hasLiveCourierBooking flag.
 *
 * E) A regional registry that is missing/revoked resolves to NO readable
 *    outlet. That is a denied/unreadable state and must be published as such
 *    (`scopeDenied`) instead of an empty board / ₹0 KPI / empty history that
 *    reads like a quiet shift.
 */

const h = vi.hoisted(() => ({
  user: { id: 'regional_1', role: 'regional_manager', branchIds: [] as string[] } as any,
  registry: null as Record<string, any> | null,
  registryExists: false,
  registryNext: null as null | ((snap: any) => void),
  docs: [] as Array<{ id: string; data: Record<string, any> }>,
}));

vi.mock('@/core/config/firebase', () => ({ db: {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({ user: h.user }),
    subscribe: () => () => {},
  },
}));

vi.mock('firebase/firestore', () => {
  const registrySnapshot = () => ({
    exists: () => h.registryExists,
    data: () => h.registry,
    metadata: { fromCache: false, hasPendingWrites: false },
  });
  const valueAtPath = (data: Record<string, any>, path: string): unknown =>
    path.split('.').reduce<any>((acc, key) => acc?.[key], data);
  const evaluate = (target: any) => {
    const constraints: any[] = target?.constraints ?? [];
    const wheres = constraints.filter((c) => c.kind === 'where');
    const ordering = constraints.find((c) => c.kind === 'orderBy');
    let rows = h.docs.filter((row) =>
      wheres.every((c) => {
        const value = valueAtPath(row.data, String(c.field));
        if (c.op === 'in') return (c.value as unknown[]).includes(value);
        return value === c.value;
      }),
    );
    if (ordering) {
      rows = rows
        .filter((row) => row.data[ordering.field] !== undefined)
        .sort((a, b) => {
          const delta =
            Date.parse(String(a.data[ordering.field])) - Date.parse(String(b.data[ordering.field]));
          return ordering.direction === 'desc' ? -delta : delta;
        });
    }
    const cap = constraints.find((c) => c.kind === 'limit')?.value ?? Infinity;
    const docs = rows.slice(0, cap).map((row) => ({ id: row.id, data: () => row.data }));
    return {
      docs,
      size: docs.length,
      empty: docs.length === 0,
      forEach: (fn: (doc: { id: string; data: () => Record<string, any> }) => void) =>
        docs.forEach(fn),
    };
  };
  return {
    collection: (_db: unknown, path: string) => ({ kind: 'collection', path }),
    doc: (_db: unknown, path: string, id: string) => ({ kind: 'doc', collection: path, id }),
    where: (field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value }),
    orderBy: (field: string, direction: string) => ({ kind: 'orderBy', field, direction }),
    limit: (value: number) => ({ kind: 'limit', value }),
    query: (ref: unknown, ...constraints: unknown[]) => ({ kind: 'query', ref, constraints }),
    getDoc: vi.fn(async () => registrySnapshot()),
    getDocs: vi.fn(async (target: any) => evaluate(target)),
    onSnapshot: (target: any, ...args: any[]) => {
      if (target?.kind === 'doc') {
        // onSnapshot(registryDoc, { includeMetadataChanges }, next, error)
        const next = args.find((a) => typeof a === 'function');
        h.registryNext = next ?? null;
        next?.(registrySnapshot());
        return () => {
          h.registryNext = null;
        };
      }
      // onSnapshot(query, next, error)
      const [next] = args;
      next(evaluate(target));
      return () => {};
    },
    Timestamp: {
      fromDate: (date: Date) => ({ toMillis: () => date.getTime(), toDate: () => date }),
      now: () => ({ toMillis: () => Date.now(), toDate: () => new Date() }),
    },
  };
});

import {
  adminOrdersService,
  toRichOrderForTest,
  type RichOrderWithDispatchEvidence,
} from './adminOrdersService';

const flush = async () => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
};

const rawOrder = (overrides: Record<string, any> = {}) => ({
  branchId: 'branch_a',
  store: { id: 'branch_a', name: 'Kitchen' },
  items: [],
  total: 100,
  paymentStatus: 'completed',
  orderType: 'delivery',
  createdAt: Date.UTC(2026, 11, 19, 6),
  status: 'pending',
  ...overrides,
});

beforeEach(() => {
  h.user = { id: 'regional_1', role: 'regional_manager', branchIds: [] };
  h.registry = null;
  h.registryExists = false;
  h.registryNext = null;
  h.docs = [];
});

describe('A) board rows carry the dispatch evidence the cancel guard reads', () => {
  it('preserves a live courier booking, delivery status and pending cancel', () => {
    const row = toRichOrderForTest(
      'ord_live',
      rawOrder({
        deliveryStatus: 'dispatched',
        dispatchStatus: 'dispatched',
        dispatchProvider: 'porter',
        dispatchOrderId: 'P-9001',
        porterOrderId: 'P-9001',
        hasLiveCourierBooking: true,
        dispatchPendingCancel: { state: 'pending', provider: 'porter' },
      }),
    ) as RichOrderWithDispatchEvidence;

    expect(row.dispatchOrderId).toBe('P-9001');
    expect(row.porterOrderId).toBe('P-9001');
    expect(row.deliveryStatus).toBe('dispatched');
    expect(row.dispatchStatus).toBe('dispatched');
    expect(row.dispatchProvider).toBe('porter');
    expect(row.hasLiveCourierBooking).toBe(true);
    expect(row.dispatchPendingCancel).toMatchObject({ state: 'pending', provider: 'porter' });
  });

  it('keeps absent evidence absent instead of inventing an empty booking', () => {
    const row = toRichOrderForTest('ord_plain', rawOrder()) as RichOrderWithDispatchEvidence;
    expect(row.dispatchOrderId).toBeUndefined();
    expect(row.deliveryStatus).toBeUndefined();
    expect(row.hasLiveCourierBooking).toBeUndefined();
    expect(row.dispatchPendingCancel).toBeUndefined();
  });
});

describe('E) a denied regional scope is published as denied, not as a quiet shift', () => {
  const liveUpdates: Array<{ rows: unknown[]; window?: Record<string, unknown> }> = [];
  const kpiUpdates: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    liveUpdates.length = 0;
    kpiUpdates.length = 0;
  });

  it('live board: missing registry publishes scopeDenied', async () => {
    const stop = adminOrdersService.listenLiveOrders(
      null,
      (rows, window) => liveUpdates.push({ rows, window }),
      vi.fn(),
    );
    await flush();
    expect(liveUpdates.at(-1)?.window).toMatchObject({ scopeDenied: true });
    expect(liveUpdates.at(-1)?.rows).toEqual([]);
    stop();
  });

  it('live board: a revoked (non-regional) registry also denies', async () => {
    h.registryExists = true;
    h.registry = { role: 'branch_owner', branchIds: ['branch_a'] };
    const stop = adminOrdersService.listenLiveOrders(
      null,
      (rows, window) => liveUpdates.push({ rows, window }),
      vi.fn(),
    );
    await flush();
    expect(liveUpdates.at(-1)?.window).toMatchObject({ scopeDenied: true });
    stop();
  });

  it('live board: a valid registry reads its branches without a denied flag', async () => {
    h.registryExists = true;
    h.registry = { role: 'regional_manager', branchIds: ['branch_a'] };
    h.docs = [
      {
        id: 'ord_1',
        data: rawOrder({ branchId: 'branch_a', status: 'pending' }),
      },
    ];
    const stop = adminOrdersService.listenLiveOrders(
      null,
      (rows, window) => liveUpdates.push({ rows, window }),
      vi.fn(),
    );
    await flush();
    expect(liveUpdates.at(-1)?.window?.scopeDenied).toBeUndefined();
    const rows = (liveUpdates.at(-1)?.rows ?? []) as Array<{ id: string }>;
    expect(rows.map((o) => o.id)).toEqual(['ord_1']);
    stop();
  });

  it('KPI read: missing registry publishes scopeDenied instead of a confident ₹0', async () => {
    const stop = adminOrdersService.listenTodayCompletedOrders(
      null,
      (stats) => kpiUpdates.push(stats as unknown as Record<string, unknown>),
      vi.fn(),
    );
    await flush();
    expect(kpiUpdates.at(-1)).toMatchObject({ scopeDenied: true });
    stop();
  });

  it('history read: missing registry returns a denied window, not an empty page', async () => {
    const page = await adminOrdersService.getHistory(null, 50);
    expect(page.scopeDenied).toBe(true);
    expect(page.rows).toEqual([]);
  });
});
