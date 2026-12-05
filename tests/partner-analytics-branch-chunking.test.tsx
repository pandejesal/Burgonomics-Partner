/**
 * Partner analytics ↔ Firestore `in` cap contract.
 *
 * `useAnalytics` used to build its `orders` reads with
 * `where('branchId', 'in', branchIds.slice(0, 10))`. Firestore's 10-value cap is
 * a PER-QUERY limit, not a licence to drop outlets: a regional manager with more
 * than ten assigned branches silently received numbers for the first ten only.
 * Every scoped `orders` read (period + monthly statement) must therefore be
 * issued once per chunk of at most ten branches and merged by document id, and a
 * chunk that saturates its page must disclose the cap instead of presenting a
 * window as the period.
 *
 * The Firebase boundary is faked; the hook body and every aggregation run for
 * real. Each test below fails against the pre-chunking source.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  role: 'brand_owner' as string,
  branchIds: [] as string[],
  selectedBranchId: null as string | null,
  queries: [] as any[],
  docs: {} as Record<string, any[]>,
  capturedQuery: null as any,
  registry: null as any,
  registryError: null as null | Error,
  /** Duplicate the first row of each chunk snapshot (alias-overlap simulation). */
  duplicateFirstRow: false,
  /** Generated rows for chunk index `capChunkIndex` (page-saturation simulation). */
  capChunkRows: 0,
  capChunkIndex: 0,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => [
      typeof initial === 'function' ? (initial as () => unknown)() : initial,
      vi.fn(),
    ],
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: vi.fn(),
  };
});

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => ({ __collection: name }),
  query: (ref: any, ...constraints: any[]) => ({
    __collection: ref?.__collection,
    constraints,
  }),
  where: (field: string, op: string, value: unknown) => ({ __where: { field, op, value } }),
  orderBy: (field: string, dir: string) => ({ __orderBy: { field, dir } }),
  limit: (n: number) => ({ __limit: n }),
  doc: (_db: unknown, name: string, id: string) => ({ __doc: `${name}/${id}` }),
  getDoc: vi.fn(async () => {
    if (state.registryError) throw state.registryError;
    const data = state.registry;
    return { exists: () => data !== null, data: () => data ?? {} };
  }),
  setDoc: vi.fn(async () => undefined),
  updateDoc: vi.fn(async () => undefined),
  addDoc: vi.fn(async () => undefined),
  Timestamp: {
    now: () => ({ toMillis: () => Date.now() }),
    fromMillis: (ms: number) => ({ toMillis: () => ms }),
    fromDate: (d: Date) => ({ toMillis: () => d.getTime() }),
  },
  getDocs: vi.fn(async (q: any) => {
    state.queries.push(q);
    const rows = rowsFor(q);
    const entries = rows.map((row: any) =>
      row && typeof row.data === 'function' ? row : { id: row.id, data: () => row }
    );
    return {
      docs: entries,
      empty: entries.length === 0,
      size: entries.length,
      forEach: (fn: (d: any) => void) => entries.forEach(fn),
    };
  }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: any) => {
    state.capturedQuery = options;
    return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
  },
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

// Identity normalisation: the analytics maths still runs on the real data.
vi.mock('@/utils/orderContract', () => ({
  normalizeOrderDoc: (id: string, data: any) => ({ id, ...data }),
  fetchAliasedStoreOrders: vi.fn(async () => []),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: {
      id: 'user_1',
      role: state.role,
      branchIds: state.branchIds,
      cityIds: [],
    },
  }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: state.selectedBranchId, selectedCity: null }),
}));

import { getDocs } from 'firebase/firestore';
import { useAnalytics } from '@/hooks/useAnalytics';

const ORDER_CAP = 2000;

const branchInOf = (q: any): string[] | undefined =>
  (q?.constraints ?? []).find(
    (c: any) => c?.__where?.field === 'branchId' && c.__where.op === 'in'
  )?.__where?.value;

const limitOf = (q: any): number | undefined =>
  (q?.constraints ?? []).find((c: any) => typeof c?.__limit === 'number')?.__limit;

/** Serve only the rows whose branch is in the query's `in` operand, up to its page bound. */
function rowsFor(q: any): any[] {
  const all: any[] = state.docs[q?.__collection] ?? [];
  const branchOperand = branchInOf(q);
  const matchingChunk = branchOperand ? chunkIndexOf(branchOperand) : -1;

  if (state.capChunkRows > 0 && matchingChunk === state.capChunkIndex && branchOperand?.length) {
    return Array.from({ length: state.capChunkRows }, (_, index) => ({
      id: `${branchOperand[0]}_cap_${index}`,
      branchId: branchOperand[0],
      paymentChannel: 'razorpay',
      total: 1,
      deliveryFee: 0,
      orderType: 'delivery',
      status: 'delivered',
      createdAt: { toMillis: () => Date.now() },
    }));
  }

  let rows = branchOperand
    ? all.filter((row) => branchOperand.includes(String(row.branchId ?? '')))
    : all;

  const pageLimit = limitOf(q);
  if (typeof pageLimit === 'number') rows = rows.slice(0, pageLimit);

  if (state.duplicateFirstRow && rows.length > 0) {
    rows = [...rows, { ...rows[0] }];
  }
  return rows;
}

/** Chunk ordinal implied by the first branch id (branch_1..branch_10 => 0, branch_11.. => 1). */
function chunkIndexOf(operand: string[]): number {
  const match = /^branch_(\d+)$/.exec(operand[0] ?? '');
  if (!match) return -1;
  return Math.floor((Number(match[1]) - 1) / 10);
}

const scopedBranchIds = Array.from({ length: 23 }, (_, index) => `branch_${index + 1}`);

function orderRow(branchId: string) {
  return {
    id: `ord_${branchId}`,
    branchId,
    paymentChannel: 'razorpay',
    total: 100,
    deliveryFee: 0,
    orderType: 'delivery',
    status: 'delivered',
    items: [{ name: 'Burger', quantity: 1, price: 100 }],
    createdAt: { toMillis: () => Date.now() },
  };
}

const orderQueries = () => state.queries.filter((q) => q?.__collection === 'orders');

beforeEach(() => {
  state.role = 'brand_owner';
  state.branchIds = [];
  state.selectedBranchId = null;
  state.queries = [];
  state.docs = {};
  state.capturedQuery = null;
  state.registry = null;
  state.registryError = null;
  state.duplicateFirstRow = false;
  state.capChunkRows = 0;
  state.capChunkIndex = 0;
  vi.mocked(getDocs).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('useAnalytics branch chunking', () => {
  it('23 assigned branches: every orders read is chunked to <=10 and all rows are merged and deduped', async () => {
    state.role = 'regional_manager';
    state.registry = { role: 'regional_manager', branchIds: scopedBranchIds };
    state.docs = { orders: scopedBranchIds.map(orderRow) };
    state.duplicateFirstRow = true;

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    const queries = orderQueries();
    // Three chunks for the period read AND three for the monthly statement.
    expect(queries).toHaveLength(6);

    const operands = queries.map(branchInOf);
    for (const operand of operands) {
      expect(operand).toBeDefined();
      expect(operand!.length).toBeLessThanOrEqual(10);
    }
    expect(operands.slice(0, 3).map((operand) => operand!.length)).toEqual([10, 10, 3]);
    expect(new Set(operands.flatMap((operand) => operand!)).size).toBe(23);

    // Merged, deduped rows: one counted sale per branch, nothing dropped, the
    // duplicated document counted once.
    expect(result.totalOrders).toBe(23);
    expect(result.totalRevenue).toBe(2300);
    expect(result.branchStats).toHaveLength(23);
    expect(result.branchStats.map((row) => row.branchId).sort()).toEqual([...scopedBranchIds].sort());
    expect(result.windowCapped).toBe(false);
  });

  it('brand scope with one outlet stays a single query per read (unchanged)', async () => {
    state.role = 'brand_owner';
    state.selectedBranchId = 'branch_9';
    state.docs = { orders: [orderRow('branch_9')] };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    const queries = orderQueries();
    // One period read + one statement read, exactly as before chunking.
    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(branchInOf(q)).toEqual(['branch_9']);
    }
    expect(result.totalOrders).toBe(1);
    expect(result.windowCapped).toBe(false);
  });

  it('an empty scoped assignment issues no orders query at all', async () => {
    state.role = 'regional_manager';
    state.registry = { role: 'regional_manager', branchIds: [] };
    state.docs = { orders: [orderRow('branch_1')] };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(orderQueries()).toHaveLength(0);
    expect(result.totalOrders).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/scope not provisioned/i);
  });

  it('a chunk that saturates its page keeps an honest incomplete signal', async () => {
    state.role = 'regional_manager';
    state.registry = { role: 'regional_manager', branchIds: scopedBranchIds };
    state.docs = { orders: scopedBranchIds.map(orderRow) };
    state.capChunkRows = ORDER_CAP;
    state.capChunkIndex = 0;

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(result.windowCapped).toBe(true);
    expect(result.warnings.join(' ')).toMatch(/incomplete/i);
    // The saturated page is real data, not a silent zero: it is merged and
    // reported, flagged as a window.
    expect(result.totalOrders).toBeGreaterThan(ORDER_CAP);
  });

  it('an uncapped chunk set reports windowCapped false and no incomplete warning', async () => {
    state.role = 'regional_manager';
    state.registry = { role: 'regional_manager', branchIds: scopedBranchIds };
    state.docs = { orders: scopedBranchIds.map(orderRow) };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(result.windowCapped).toBe(false);
    expect(result.warnings.join(' ')).not.toMatch(/incomplete/i);
  });
});
