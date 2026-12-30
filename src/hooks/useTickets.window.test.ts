import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Bounded ticket window: limit(TICKETS_LIST_LIMIT) after orderBy(createdAt desc),
 * dedupe + newest-first merge sliced to TICKETS_LIST_LIMIT, and an honest
 * `ticketsWindowCapped` flag surfaced to callers.
 */

const h = vi.hoisted(() => ({
  queryFn: null as null | (() => Promise<any>),
  limitSpy: vi.fn(),
  queries: [] as any[],
  supportByCall: [] as Array<Array<{ id: string; data: () => Record<string, unknown> }>>,
  legacyByCall: [] as Array<Array<{ id: string; data: () => Record<string, unknown> }>>,
  branchIds: [] as string[],
  supportCall: 0,
  legacyCall: 0,
}));

vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: 'brand_owner', branchIds: [] } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'all' }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryFn: () => Promise<any> }) => {
    h.queryFn = opts.queryFn;
    return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
  },
  useMutation: () => ({ mutateAsync: vi.fn() }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => ({ __collection: name }),
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  query: (base: any, ...constraints: unknown[]) => ({ base, constraints }),
  where: (...args: unknown[]) => ({ __where: args }),
  orderBy: (...args: unknown[]) => ({ __orderBy: args }),
  limit: (n: number) => {
    h.limitSpy(n);
    return { __limit: n };
  },
  getDocs: async (q: any) => {
    const name = q?.__collection ?? q?.base?.__collection;
    if (name === 'branches') {
      const docs = h.branchIds.map((id) => ({ id, data: () => ({ id }) }));
      return { docs, forEach: (fn: (d: any) => void) => docs.forEach(fn) };
    }
    if (q?.constraints) h.queries.push(q);
    if (name === 'support_tickets') {
      const docs = h.supportByCall[h.supportCall++] ?? [];
      return { docs, forEach: (fn: (d: any) => void) => docs.forEach(fn) };
    }
    const docs = h.legacyByCall[h.legacyCall++] ?? [];
    return { docs, forEach: (fn: (d: any) => void) => docs.forEach(fn) };
  },
  Timestamp: {
    now: () => ({ toMillis: () => Date.now() }),
    fromMillis: (ms: number) => ({ toMillis: () => ms }),
  },
}));

import { useTickets, TICKETS_LIST_LIMIT } from './useTickets';

const ticketDoc = (id: string, createdAtMs: number, status = 'open') => ({
  id,
  data: () => ({
    title: `Ticket ${id}`,
    message: 'body',
    status,
    branchId: 'b1',
    createdAt: { toMillis: () => createdAtMs },
  }),
});

beforeEach(() => {
  vi.clearAllMocks();
  h.queryFn = null;
  h.queries = [];
  h.supportByCall = [];
  h.legacyByCall = [];
  h.branchIds = ['b1'];
  h.supportCall = 0;
  h.legacyCall = 0;
});

describe('useTickets bounded list window', () => {
  it('puts limit(500) after orderBy(createdAt desc) and after status equality filter', async () => {
    useTickets({ status: 'open' as any });
    await h.queryFn!();

    const ticketQueries = h.queries.filter((q) => q.base.__collection !== 'branches');
    expect(ticketQueries.length).toBeGreaterThan(0);
    expect(TICKETS_LIST_LIMIT).toBe(500);
    for (const q of ticketQueries) {
      const idxOrderBy = q.constraints.findIndex((c: any) => c.__orderBy);
      const idxLimit = q.constraints.findIndex((c: any) => c.__limit !== undefined);
      const idxStatus = q.constraints.findIndex((c: any) => c.__where?.[0] === 'status');
      expect(idxOrderBy).toBeGreaterThanOrEqual(0);
      expect(q.constraints[idxLimit]).toEqual({ __limit: 500 });
      expect(idxLimit).toBeGreaterThan(idxOrderBy);
      if (idxStatus !== -1) expect(idxStatus).toBeLessThan(idxOrderBy);
    }
  });

  it('merges and dedupes support_tickets + tickets beyond 500 unique rows and slices to the newest 500', async () => {
    h.branchIds = Array.from({ length: 11 }, (_, i) => `branch_${i}`);
    // support: 310 rows with timestamps 1..310; legacy: 300 new rows with timestamps 1000..1299 (plus overlap of t_0..t_9).
    h.supportByCall.push(
      Array.from({ length: 300 }, (_, i) => ticketDoc(`s_${i}`, i + 1)),
      Array.from({ length: 10 }, (_, i) => ticketDoc(`s_${300 + i}`, 300 + i + 1)),
    );
    h.legacyByCall.push(
      [
        // 10 overlap ids with support_tickets (must dedupe) + 300 unique legacy ids.
        ...Array.from({ length: 10 }, (_, i) => ticketDoc(`s_${i}`, i + 1)),
        ...Array.from({ length: 300 }, (_, i) => ticketDoc(`l_${i}`, 1000 + i)),
      ],
      [],
    );

    useTickets({ tier: 'all' });
    const res = await h.queryFn!();

    // Unique merged = 310 + 300 = 610 (10 overlapping legacy rows deduped) -> newest 500.
    expect(res.tickets).toHaveLength(500);
    expect(res.ticketsWindowCapped).toBe(true);
    expect(res.tickets[0].id).toBe('l_299');
    const timestamps = res.tickets.map((t: any) => t.createdAt.toMillis());
    for (let i = 1; i < timestamps.length; i++) {
      expect(timestamps[i]).toBeLessThanOrEqual(timestamps[i - 1]);
    }
  });

  it('returns ticketsWindowCapped=false when no chunk fills its page', async () => {
    h.supportByCall.push([ticketDoc('a', 20), ticketDoc('b', 10)]);
    h.legacyByCall.push([ticketDoc('a', 20)]);
    useTickets({ tier: 'all' });
    const res = await h.queryFn!();
    expect(res.tickets.map((t: any) => t.id)).toEqual(['a', 'b']);
    expect(res.ticketsWindowCapped ?? false).toBe(false);
  });
});
