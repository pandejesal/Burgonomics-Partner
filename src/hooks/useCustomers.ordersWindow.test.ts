import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Bounded CRM order-history fan-out:
 * - each `in` chunk query carries limit(CUSTOMER_ORDER_CHUNK_LIMIT) and no
 *   composite-index-requiring `orderBy`;
 * - at most CUSTOMER_ORDER_QUERY_CONCURRENCY (8) chunk getDocs calls are in
 *   flight at once;
 * - a full chunk flags `ordersWindowCapped` so the UI never labels the
 *   bounded sample as all-time lifetime totals.
 */

const h = vi.hoisted(() => ({
  queryFn: null as null | (() => Promise<any>),
  customerCount: 10,
  limitSpy: vi.fn(),
  orderQueries: [] as any[],
  activeReads: 0,
  maxActiveReads: 0,
  pendingOrderReads: [] as Array<(snap: any) => void>,
  customOrderSnap: null as null | ((q: any) => { docs: any[] } | Promise<{ docs: any[] }>),
}));

vi.mock('@/config/firebase', () => ({ db: { __db: true } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u_brand', role: 'brand_owner', branchIds: [] } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedCity: 'all', selectedBranchId: 'all' }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryFn: () => Promise<any> }) => {
    h.queryFn = opts.queryFn;
    return { data: undefined, isLoading: false, isError: false };
  },
}));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => ({ __collection: name }),
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  getDoc: vi.fn(),
  query: (base: unknown, ...constraints: unknown[]) => ({ base, constraints }),
  where: (...args: unknown[]) => ({ __where: args }),
  orderBy: (...args: unknown[]) => ({ __orderBy: args }),
  limit: (n: number) => {
    h.limitSpy(n);
    return { __limit: n };
  },
  Timestamp: { now: () => ({ toMillis: () => 1_700_000_000_000 }) },
  getDocs: (q: any) => {
    const name = q?.base?.__collection;
    if (name === 'customers') {
      const docs = Array.from({ length: h.customerCount }, (_, i) => ({
        id: `cust_${String(i).padStart(3, '0')}`,
        data: () => ({
          name: `Customer ${i}`,
          phone: '+919000000000',
          favoriteBranchId: 'branch_1',
          totalSpend: 100,
          totalOrders: 1,
        }),
      }));
      return Promise.resolve({ docs });
    }
    h.orderQueries.push(q);
    if (h.customOrderSnap) return Promise.resolve(h.customOrderSnap(q));
    h.activeReads += 1;
    h.maxActiveReads = Math.max(h.maxActiveReads, h.activeReads);
    return new Promise((resolve) => {
      h.pendingOrderReads.push((snap) => {
        h.activeReads -= 1;
        resolve(snap);
      });
    });
  },
}));

import { useCustomers, CUSTOMER_ORDER_CHUNK_LIMIT, CUSTOMER_ORDER_QUERY_CONCURRENCY } from './useCustomers';

const emptySnap = () => ({ docs: [] as any[] });

beforeEach(() => {
  vi.clearAllMocks();
  h.queryFn = null;
  h.customerCount = 10;
  h.orderQueries = [];
  h.activeReads = 0;
  h.maxActiveReads = 0;
  h.pendingOrderReads = [];
  h.customOrderSnap = null;
});

describe('useCustomers bounded order fan-out', () => {
  it('applies limit(250) to every in-chunk query with no orderBy and keeps concurrency ≤ 8', async () => {
    h.customerCount = 130; // 13 chunks × 2 alias fields = 26 order queries
    useCustomers();
    expect(h.queryFn).toBeTypeOf('function');

    let done = false;
    const run = h.queryFn!().then((res) => {
      done = true;
      return res;
    });

    while (!done) {
      // Let the current batch of thunks start its getDocs calls.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(h.activeReads).toBeLessThanOrEqual(CUSTOMER_ORDER_QUERY_CONCURRENCY);
      const batch = h.pendingOrderReads.splice(0, h.pendingOrderReads.length);
      for (const resolveBatch of batch) resolveBatch(emptySnap());
    }
    await run;

    expect(h.orderQueries).toHaveLength(26);
    expect(h.maxActiveReads).toBe(CUSTOMER_ORDER_QUERY_CONCURRENCY); // 8
    expect(CUSTOMER_ORDER_CHUNK_LIMIT).toBe(250);
    for (const q of h.orderQueries) {
      const limits = q.constraints.filter((c: any) => c.__limit !== undefined);
      expect(limits).toEqual([{ __limit: CUSTOMER_ORDER_CHUNK_LIMIT }]);
      const orderBys = q.constraints.filter((c: any) => c.__orderBy);
      expect(orderBys).toHaveLength(0); // no composite index required
    }
  });

  it('flags ordersWindowCapped when a chunk fills its limit and counts deduped docs once', async () => {
    h.customerCount = 2;
    h.customOrderSnap = (q: any) => {
      const fieldWhere = q.constraints.find((c: any) => c.__where?.[1] === 'in');
      const field = fieldWhere.__where[0] as string;
      if (field === 'customerId') {
        // Full 250-doc page for the chunk (first two belong to our customers).
        const docs = Array.from({ length: CUSTOMER_ORDER_CHUNK_LIMIT }, (_, i) => ({
          id: `ord_${i}`,
          data: () => ({
            customerId: i < 2 ? `cust_00${i}` : 'other',
            total: 100,
            items: [],
            status: 'delivered',
            paymentChannel: 'cash',
            paymentStatus: 'completed',
          }),
        }));
        return { docs };
      }
      // userId alias returns the SAME ord_0 again — must dedupe via `seen`.
      return {
        docs: [
          {
            id: 'ord_0',
            data: () => ({
              userId: 'cust_000',
              total: 100,
              items: [],
              status: 'delivered',
              paymentChannel: 'cash',
              paymentStatus: 'completed',
            }),
          },
        ],
      };
    };

    useCustomers();
    const res = await h.queryFn!();

    expect(res.ordersWindowCapped).toBe(true);
    expect(res.lifetimeDegraded).toBe(false);
    const first = res.customers.find((c: any) => c.id === 'cust_000');
    expect(first.totalOrders).toBe(1); // ord_0 counted once despite matching both fields
  });

  it('leaves ordersWindowCapped false when every chunk returns below the bound', async () => {
    h.customerCount = 2;
    h.customOrderSnap = () => ({ docs: [] });
    useCustomers();
    const res = await h.queryFn!();
    expect(res.ordersWindowCapped).toBe(false);
  });
});
