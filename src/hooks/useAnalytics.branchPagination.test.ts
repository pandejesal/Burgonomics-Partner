/**
 * W18-R3-05: the brand-wide outlet directory read was a single
 * `limit(100)`, so the 101st outlet's orders were filtered out in memory as if
 * the outlet did not exist. It now pages with startAfter until exhausted and
 * discloses a read that stops at the page bound.
 */
import { describe, expect, it, vi } from 'vitest';
import type { AnalyticsResult } from './useAnalytics';

const { captured, state } = vi.hoisted(() => ({
  captured: { queryFn: null as null | (() => Promise<unknown>) },
  state: {
    branchPages: [] as Array<Array<{ id: string; data: () => Record<string, unknown> }>>,
    branchQueries: [] as unknown[][],
    orderBranchIds: [] as string[][],
    orderDocs: null as null | Array<{ id: string; data: Record<string, unknown> }>,
    selectedBranchId: undefined as string | undefined,
    selectedCity: undefined as string | undefined,
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn: () => Promise<unknown> }) => {
    captured.queryFn = options.queryFn;
    return { data: undefined, isLoading: true };
  },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: 'brand_owner', branchIds: [] } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({
    selectedBranchId: state.selectedBranchId,
    selectedCity: state.selectedCity,
  }),
}));
vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ name })),
  doc: vi.fn(() => ({})),
  query: vi.fn((base: { name?: string }, ...constraints: unknown[]) => {
    if (base?.name === 'branches') state.branchQueries.push(constraints);
    return { base, constraints };
  }),
  where: vi.fn((...args: unknown[]) => ({ kind: 'where', args })),
  limit: vi.fn((n: number) => ({ kind: 'limit', n })),
  orderBy: vi.fn((...args: unknown[]) => ({ kind: 'orderBy', args })),
  startAfter: vi.fn((cursor: unknown) => ({ kind: 'startAfter', cursor })),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => null })),
  getDocs: vi.fn(async (q: { base?: { name?: string } }) => {
    if (q?.base?.name === 'branches') {
      return { docs: state.branchPages.shift() ?? [] };
    }
    return { docs: [] };
  }),
  Timestamp: { fromDate: (value: Date) => value },
}));
vi.mock('@/utils/analyticsOrders', () => ({
  fetchOrdersForBranchChunks: vi.fn(async (_db: unknown, branchIds: string[]) => {
    state.orderBranchIds.push([...branchIds]);
    return {
      docs: state.orderDocs ?? [
        {
          id: 'ord_101',
          data: {
            branchId: 'branch_101',
            status: 'delivered',
            paymentChannel: 'razorpay',
            orderType: 'delivery',
            deliveryFee: 0,
            total: 500,
            items: [{ name: 'Burger', quantity: 1, price: 500 }],
            createdAt: new Date().toISOString(),
          },
        },
      ],
      windowCapped: false,
    };
  }),
}));
vi.mock('@/utils/orderContract', async () => {
  const actual = await vi.importActual<typeof import('@/utils/orderContract')>(
    '@/utils/orderContract',
  );
  return { ...actual, fetchAliasedStoreOrders: async () => [] };
});

import { MAX_BRANCH_PAGES, useAnalytics } from './useAnalytics';

/** `count` unique branch docs starting after `start`. */
function branchDocs(start: number, count: number) {
  return Array.from({ length: count }, (_, index) => {
    const n = start + index + 1;
    return { id: `branch_${n}`, data: () => ({ name: `Outlet ${n}`, city: 'Surat' }) };
  });
}

async function run(): Promise<AnalyticsResult> {
  expect(captured.queryFn).not.toBeNull();
  return (await captured.queryFn!()) as AnalyticsResult;
}

function resetCaptured() {
  state.branchQueries = [];
  state.orderBranchIds = [];
  state.orderDocs = null;
  state.selectedBranchId = undefined;
  state.selectedCity = undefined;
}

describe('useAnalytics — brand-wide outlet directory pagination', () => {
  it('includes the 101st outlet instead of silently dropping it', async () => {
    state.branchPages = [branchDocs(0, 100), branchDocs(100, 1)];
    resetCaptured();
    useAnalytics('month');

    const result = await run();

    // Two pages: the second one continues after the first page's last doc.
    expect(state.branchQueries).toHaveLength(2);
    expect(
      state.branchQueries[1].some((c) => (c as { kind?: string })?.kind === 'startAfter'),
    ).toBe(true);
    // The order read is scoped to every outlet, including the 101st.
    expect(state.orderBranchIds[0]).toContain('branch_101');
    expect(result.branchStats.map((branch) => branch.branchId)).toContain('branch_101');
    expect(result.warnings.join(' ')).not.toMatch(/truncated/i);
  });

  it('discloses a directory read that stops at the page bound', async () => {
    state.branchPages = Array.from({ length: MAX_BRANCH_PAGES }, (_, page) =>
      branchDocs(page * 100, 100),
    );
    resetCaptured();
    useAnalytics('month');

    const result = await run();

    expect(state.branchQueries).toHaveLength(MAX_BRANCH_PAGES);
    expect(result.warnings.join(' ')).toMatch(/truncated at 1000 outlets/i);
  });

  it('keeps an outlet city empty when the branch document records none', async () => {
    state.branchPages = [
      [{ id: 'branch_101', data: () => ({ name: 'Outlet 101' }) }],
    ];
    resetCaptured();
    state.orderDocs = [
      {
        id: 'ord_cityless',
        data: {
          branchId: 'branch_101',
          status: 'delivered',
          paymentChannel: 'razorpay',
          orderType: 'delivery',
          deliveryFee: 0,
          total: 500,
          items: [{ name: 'Burger', quantity: 1, price: 500 }],
          createdAt: new Date().toISOString(),
        },
      },
    ];
    useAnalytics('month');

    const result = await run();
    const branch = result.branchStats.find((entry) => entry.branchId === 'branch_101');
    expect(branch?.city).toBe('');
  });

  it('never names a seeded demo outlet that the branch directory did not return', async () => {
    state.branchPages = [];
    resetCaptured();
    // A selected outlet narrows the scope without a branch-document read, so
    // branchMeta stays empty: the row must fall back to the real id, not a
    // hardcoded Surat/Ahmedabad seed.
    state.selectedBranchId = 'branch_surat_01';
    state.orderDocs = [
      {
        id: 'ord_seed_probe',
        data: {
          branchId: 'branch_surat_01',
          status: 'delivered',
          paymentChannel: 'razorpay',
          orderType: 'delivery',
          deliveryFee: 0,
          total: 500,
          items: [{ name: 'Burger', quantity: 1, price: 500 }],
          createdAt: new Date().toISOString(),
        },
      },
    ];
    useAnalytics('month');

    const result = await run();
    const branch = result.branchStats.find((entry) => entry.branchId === 'branch_surat_01');
    expect(branch?.branchName).toBe('branch_surat_01');
    expect(branch?.city).toBe('');
    expect(result.branchStats.map((entry) => entry.branchName)).not.toContain('Surat Adajan Outlet');
    expect(result.branchStats.map((entry) => entry.branchName)).not.toContain(
      'Ahmedabad SG Highway Flagship',
    );
  });

  /**
   * W20-R3-05: `selectedCity` was destructured and put in the query key but
   * never applied, so changing city refetched the same brand-wide numbers.
   * It now narrows the resolved branch set (branch docs carry the city).
   */
  it('narrows the outlet read to the selected city', async () => {
    state.branchPages = [
      [
        { id: 'branch_surat', data: () => ({ name: 'Surat', city: 'Surat' }) },
        { id: 'branch_ahmedabad', data: () => ({ name: 'Ahmedabad', city: 'Ahmedabad' }) },
      ],
    ];
    resetCaptured();
    state.selectedCity = 'Surat';
    // The chunk helper is mocked to return both outlets' orders: the scope
    // filter, not the helper, must drop the non-matching city.
    state.orderDocs = ['branch_surat', 'branch_ahmedabad'].map((branchId) => ({
      id: `ord_${branchId}`,
      data: {
        branchId,
        status: 'delivered',
        paymentChannel: 'razorpay',
        orderType: 'delivery',
        deliveryFee: 0,
        total: 500,
        items: [{ name: 'Burger', quantity: 1, price: 500 }],
        createdAt: new Date().toISOString(),
      },
    }));
    useAnalytics('month');

    const result = await run();

    expect(state.orderBranchIds[0]).toEqual(['branch_surat']);
    expect(result.branchStats.map((entry) => entry.branchId)).toEqual(['branch_surat']);
  });

  it('returns an explicitly empty report for a city with no outlet instead of reading brand-wide', async () => {
    state.branchPages = [
      [{ id: 'branch_ahmedabad', data: () => ({ name: 'Ahmedabad', city: 'Ahmedabad' }) }],
    ];
    resetCaptured();
    state.selectedCity = 'Surat';
    useAnalytics('month');

    const result = await run();

    // A zero-match city filter must never fall through to the unfiltered
    // all-outlets read that `branchIds.length === 0` otherwise means.
    expect(state.orderBranchIds).toHaveLength(0);
    expect(result.branchStats).toEqual([]);
    expect(result.totalOrders).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/Surat/);
  });
});
