import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R3-03 — the outlet filter is one outlet, whichever id it is keyed by.
 *
 * A verified Delivery↔Partner link (`store_d` ↔ `branch_b` here) means the
 * storefront and the kitchen branch are the same outlet. BEFORE the fix the
 * Control Room compared the raw selection: selecting the branch hid its
 * Delivery rows from the client filter, and selecting the storefront made the
 * live alias read compute an empty store set (it passed the selection alone to
 * `deliveryStoreIdsForBranches`, which expects branch ids). Selecting either id
 * must show the union of the branch's direct orders and the linked storefront's
 * Delivery orders; an unmapped storefront stays visible only under All Outlets.
 *
 * Oracle: the rows that reach the board/table and the predicates actually sent
 * to the Firestore boundary.
 */

const h = vi.hoisted(() => ({
  user: { id: 'owner_1', role: 'brand_owner', branchIds: [] as string[] } as any,
  docs: [] as Array<{ id: string; data: Record<string, any> }>,
  listeners: [] as Array<{
    constraints: any[];
    next: (snap: any) => void;
    error: (err: Error) => void;
    stopped: boolean;
  }>,
  branchIdWheres: [] as Array<{ field: string; op: string; value: unknown }>,
  storeIdWheres: [] as Array<{ field: string; op: string; value: unknown }>,
}));

vi.mock('@/core/config/firebase', () => ({ db: {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({ user: h.user }),
    subscribe: () => () => {},
  },
}));

vi.mock('@/utils/storeBranchRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/storeBranchRegistry')>();
  const links = [
    { deliveryStoreId: 'store_d', branchId: 'branch_b', verified: true, note: 'test link' },
  ];
  const branchFor = (id: string) =>
    links.find((link) => link.verified && link.deliveryStoreId === id)?.branchId ?? null;
  const deliveryIdsFor = (branchId: string) =>
    links.filter((link) => link.verified && link.branchId === branchId).map((l) => l.deliveryStoreId);
  return {
    ...actual,
    branchIdForDeliveryStore: branchFor,
    deliveryStoreIdsForBranch: deliveryIdsFor,
    deliveryStoreIdsForBranches: (branchIds: string[]) => [
      ...new Set(branchIds.flatMap(deliveryIdsFor)),
    ],
    outletSelectionIds: (selection: string | null | undefined) =>
      actual.outletSelectionIdsForLinks(selection, links),
  };
});

vi.mock('firebase/firestore', () => {
  const time = (value: any) => {
    if (value && typeof value.toMillis === 'function') return value.toMillis();
    if (value && typeof value.toDate === 'function') return value.toDate().getTime();
    return Date.parse(String(value));
  };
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
          const delta = time(a.data[ordering.field]) - time(b.data[ordering.field]);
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
    where: (field: string, op: string, value: unknown) => {
      const predicate = { kind: 'where', field, op, value };
      if (field === 'branchId') h.branchIdWheres.push(predicate);
      if (field === 'store.id') h.storeIdWheres.push(predicate);
      return predicate;
    },
    orderBy: (field: string, direction: string) => ({ kind: 'orderBy', field, direction }),
    limit: (value: number) => ({ kind: 'limit', value }),
    query: (ref: unknown, ...constraints: unknown[]) => ({ kind: 'query', ref, constraints }),
    getDoc: vi.fn(),
    getDocs: vi.fn(async (target: any) => evaluate(target)),
    onSnapshot: (target: any, next: (snap: any) => void, error: (err: Error) => void) => {
      const listener = { constraints: target?.constraints ?? [], next, error, stopped: false };
      h.listeners.push(listener);
      try {
        next(evaluate(target));
      } catch (err) {
        error(err as Error);
      }
      return () => {
        listener.stopped = true;
      };
    },
    Timestamp: {
      fromDate: (date: Date) => ({ toMillis: () => date.getTime(), toDate: () => date }),
      now: () => ({ toMillis: () => Date.now(), toDate: () => new Date() }),
    },
  };
});

import { adminOrdersService } from './adminOrdersService';

const flush = async () => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
};

const BRANCH_ID = 'branch_b';
const DELIVERY_ID = 'store_d';
const UNMAPPED_ID = 'store_u';

const orderDoc = (
  id: string,
  data: Record<string, any>,
): { id: string; data: Record<string, any> } => ({
  id,
  data: {
    items: [],
    total: 100,
    paymentStatus: 'completed',
    orderType: 'delivery',
    createdAt: Date.UTC(2026, 11, 19, 6),
    ...data,
  },
});

const fixtures = {
  branch: orderDoc('ord_branch', {
    branchId: BRANCH_ID,
    store: { id: BRANCH_ID, name: 'Kitchen' },
    createdAt: Date.UTC(2026, 11, 19, 8),
  }),
  delivery: orderDoc('ord_delivery', {
    store: { id: DELIVERY_ID, name: 'Storefront' },
    createdAt: Date.UTC(2026, 11, 19, 9),
  }),
  unmapped: orderDoc('ord_unmapped', {
    store: { id: UNMAPPED_ID, name: 'Unmapped' },
    createdAt: Date.UTC(2026, 11, 19, 10),
  }),
};

const historyFixtures = () => {
  h.docs = [
    { ...fixtures.branch, data: { ...fixtures.branch.data, status: 'delivered' } },
    { ...fixtures.delivery, data: { ...fixtures.delivery.data, status: 'delivered' } },
    { ...fixtures.unmapped, data: { ...fixtures.unmapped.data, status: 'delivered' } },
  ];
};

const liveFixtures = () => {
  h.docs = [
    { ...fixtures.branch, data: { ...fixtures.branch.data, status: 'pending' } },
    { ...fixtures.delivery, data: { ...fixtures.delivery.data, status: 'pending' } },
    { ...fixtures.unmapped, data: { ...fixtures.unmapped.data, status: 'pending' } },
  ];
};

const ids = (result: { rows: Array<{ id: string }> } | Array<{ id: string }>) =>
  ('rows' in result ? result.rows : result).map((row) => row.id).sort();

beforeEach(() => {
  h.user = { id: 'owner_1', role: 'brand_owner', branchIds: [] };
  h.docs = [];
  h.listeners = [];
  h.branchIdWheres = [];
  h.storeIdWheres = [];
});

describe('Control Room history — outlet selection identity', () => {
  it('selecting the branch shows the union of branch orders and its linked Delivery orders', async () => {
    historyFixtures();
    const page = await adminOrdersService.getHistory(BRANCH_ID, 50);

    expect(ids(page)).toEqual(['ord_branch', 'ord_delivery']);
    // The alias read was asked for the Delivery storefront, not the branch.
    expect(h.storeIdWheres.at(-1)?.value).toEqual([DELIVERY_ID]);
    // Both sides of the link were paged directly.
    expect(h.branchIdWheres.at(-1)?.value).toEqual(expect.arrayContaining([BRANCH_ID]));
  });

  it('selecting the Delivery storefront shows the same union', async () => {
    historyFixtures();
    const page = await adminOrdersService.getHistory(DELIVERY_ID, 50);

    expect(ids(page)).toEqual(['ord_branch', 'ord_delivery']);
    expect(h.storeIdWheres.at(-1)?.value).toEqual([DELIVERY_ID]);
    // The mapped Partner branch is paged too, or its own orders would vanish.
    expect(h.branchIdWheres.at(-1)?.value).toEqual(expect.arrayContaining([BRANCH_ID]));
  });

  it('shows an unmapped Delivery storefront only under All Outlets', async () => {
    historyFixtures();
    expect(ids(await adminOrdersService.getHistory(BRANCH_ID, 50))).not.toContain('ord_unmapped');
    expect(ids(await adminOrdersService.getHistory(DELIVERY_ID, 50))).not.toContain('ord_unmapped');
    expect(ids(await adminOrdersService.getHistory(null, 50))).toContain('ord_unmapped');
  });
});

describe('Control Room live board — outlet selection identity', () => {
  const lastLiveIds = (next: { mock: { calls: any[][] } }): string[] =>
    (next.mock.calls.at(-1)?.[0] ?? []).map((order: any) => order.id).sort();

  it('selecting the branch keeps linked Delivery tickets and hides unmapped ones', async () => {
    liveFixtures();
    const next = vi.fn();
    const stop = adminOrdersService.listenLiveOrders(BRANCH_ID, next, vi.fn());
    await flush();

    expect(lastLiveIds(next)).toEqual(['ord_branch', 'ord_delivery']);
    expect(h.storeIdWheres.at(-1)?.value).toEqual([DELIVERY_ID]);
    stop();
  });

  it('selecting the Delivery storefront keeps the branch tickets too', async () => {
    liveFixtures();
    const next = vi.fn();
    const stop = adminOrdersService.listenLiveOrders(DELIVERY_ID, next, vi.fn());
    await flush();

    expect(lastLiveIds(next)).toEqual(['ord_branch', 'ord_delivery']);
    expect(h.storeIdWheres.at(-1)?.value).toEqual([DELIVERY_ID]);
    stop();
  });
});
