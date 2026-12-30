import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Bounded Customer 360 history: limit(100) on both customerId and userId
 * queries after orderBy(createdAt desc), dedupe + desc sort + slice to 100,
 * and `recentOrdersCapped` disclosure flag.
 */

const h = vi.hoisted(() => ({
  queryFn: null as null | (() => Promise<any>),
  limitSpy: vi.fn(),
  orderBySpy: vi.fn(),
  queries: [] as any[],
  byField: {} as Record<string, Array<{ id: string; data: () => Record<string, unknown> }>>,
}));

vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryFn: () => Promise<any> }) => {
    h.queryFn = opts.queryFn;
    return { data: undefined, isLoading: false };
  },
}));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  collection: (_db: unknown, name: string) => ({ name }),
  getDoc: async () => ({
    exists: () => true,
    id: 'cust_1',
    data: () => ({ name: 'Asha', phone: '+919999999999' }),
  }),
  query: (base: unknown, ...constraints: unknown[]) => {
    const q = { base, constraints };
    h.queries.push(q);
    return q;
  },
  where: (...args: unknown[]) => ({ __where: args }),
  orderBy: (...args: unknown[]) => {
    h.orderBySpy(...args);
    return { __orderBy: args };
  },
  limit: (n: number) => {
    h.limitSpy(n);
    return { __limit: n };
  },
  getDocs: async (q: any) => {
    const field = q.constraints.find((c: any) => c.__where)?.__where[0] as string;
    const docs = h.byField[field] ?? [];
    return { docs };
  },
}));

import { useCustomer, CUSTOMER_RECENT_ORDERS_LIMIT } from './useCustomer';

const orderDoc = (id: string, createdAtMs: number, total = 200) => ({
  id,
  data: () => ({
    customerId: 'cust_1',
    total,
    status: 'completed',
    createdAt: { toMillis: () => createdAtMs },
  }),
});

beforeEach(() => {
  vi.clearAllMocks();
  h.queryFn = null;
  h.queries = [];
  h.byField = {};
});

describe('useCustomer bounded recent order history', () => {
  it('applies limit(100) after orderBy(createdAt desc) on both alias queries and slices merged deduped orders to 100', async () => {
    // 100 customerId docs (t=1000..1099) + 60 userId docs (40 overlapping newest + 20 brand-newer t=2000..2019).
    h.byField.customerId = Array.from({ length: 100 }, (_, i) => orderDoc(`o_${i}`, 1000 + i));
    h.byField.userId = [
      ...Array.from({ length: 40 }, (_, i) => orderDoc(`o_${60 + i}`, 1060 + i)),
      ...Array.from({ length: 20 }, (_, i) => orderDoc(`u_${i}`, 2000 + i)),
    ];

    useCustomer('cust_1');
    const res = await h.queryFn!();

    expect(CUSTOMER_RECENT_ORDERS_LIMIT).toBe(100);
    expect(h.limitSpy).toHaveBeenCalledTimes(2);
    expect(h.limitSpy).toHaveBeenCalledWith(100);
    expect(h.orderBySpy).toHaveBeenCalledWith('createdAt', 'desc');
    expect(h.queries).toHaveLength(2);
    for (const q of h.queries) {
      const idxOrderBy = q.constraints.findIndex((c: any) => c.__orderBy);
      const idxLimit = q.constraints.findIndex((c: any) => c.__limit === 100);
      expect(idxOrderBy).toBeGreaterThanOrEqual(0);
      expect(idxLimit).toBeGreaterThan(idxOrderBy);
    }

    expect(res.orders).toHaveLength(100);
    expect(res.recentOrdersCapped).toBe(true);
    expect(res.orderCount).toBe(100);
    // Newest 20 are u_19..u_0 (createdAt 2019..2000); dedupe leaves 80 o_ docs for the rest.
    expect(res.orders[0].id).toBe('u_19');
    expect(res.orders[19].id).toBe('u_0');
    const ids = res.orders.map((o: any) => o.id);
    expect(new Set(ids).size).toBe(100);
    const times = res.orders.map((o: any) => o.createdAt.toMillis());
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeLessThanOrEqual(times[i - 1]);
    }
  });

  it('returns recentOrdersCapped=false and exact totals for short histories', async () => {
    h.byField.customerId = [orderDoc('o_1', 200, 300), orderDoc('o_2', 100, 150)];
    h.byField.userId = [orderDoc('o_2', 100, 150)];

    useCustomer('cust_1');
    const res = await h.queryFn!();

    expect(res.orders.map((o: any) => o.id)).toEqual(['o_1', 'o_2']);
    expect(res.orderCount).toBe(2);
    expect(res.totalSpent).toBe(450);
    expect(res.recentOrdersCapped).toBe(false);
  });
});
