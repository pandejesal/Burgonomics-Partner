/**
 * Per-branch channel split: a paid counter-UPI walk-in is its own column, not
 * cash and not unpaid. The hook's queryFn is captured from a stubbed useQuery
 * so the real aggregation runs without a React render or a Firestore instance.
 */
import { describe, expect, it, vi } from 'vitest';
import type { AnalyticsResult } from './useAnalytics';

const { captured, order } = vi.hoisted(() => ({
  captured: { queryFn: null as null | (() => Promise<AnalyticsResult>) },
  order: (id: string, over: Record<string, unknown>) => ({
    id,
    data: {
      branchId: 'branch_a',
      branchName: 'Branch A',
      city: 'Surat',
      status: 'delivered',
      orderType: 'takeaway',
      total: 250,
      createdAt: new Date(),
      items: [{ name: 'Burger', quantity: 1, price: 250 }],
      ...over,
    },
  }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn: () => Promise<AnalyticsResult> }) => {
    captured.queryFn = options.queryFn;
    return { data: undefined, isLoading: true };
  },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'staff_1', role: 'developer' } }),
}));
vi.mock('@/stores/appStore', () => ({ useAppStore: () => ({ selectedBranchId: undefined }) }));
vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => null })),
  getDocs: vi.fn(async () => ({
    docs: [{ id: 'branch_a', data: () => ({ name: 'Branch A', city: 'Surat' }) }],
  })),
  Timestamp: { fromDate: (value: Date) => value },
}));
vi.mock('@/utils/analyticsOrders', () => ({
  fetchOrdersForBranchChunks: vi.fn(async () => ({
    docs: [
      order('ord_upi', {
        customerId: 'cust_walkin',
        paymentMethod: 'upi',
        paymentStatus: 'completed',
        total: 250,
      }),
      order('ord_cash', { customerId: 'cust_walkin', paymentMethod: 'cod', total: 100 }),
      order('ord_online', { paymentChannel: 'razorpay', total: 300 }),
    ],
    windowCapped: false,
  })),
}));
vi.mock('@/utils/orderContract', async () => {
  const actual = await vi.importActual<typeof import('@/utils/orderContract')>(
    '@/utils/orderContract',
  );
  return { ...actual, fetchAliasedStoreOrders: async () => [] };
});

import { useAnalytics } from './useAnalytics';

describe('useAnalytics branch channel columns', () => {
  it('gives a completed counter-UPI walk-in its own branch counters', async () => {
    useAnalytics('month');
    expect(captured.queryFn).not.toBeNull();

    const result = await captured.queryFn!();
    const branch = result.branchStats.find((entry) => entry.branchId === 'branch_a');
    expect(branch).toMatchObject({
      orders: 3,
      revenue: 650,
      razorpayRevenue: 300,
      razorpayOrders: 1,
      cashRevenue: 100,
      cashOrders: 1,
      cashPendingOrders: 0,
      counterUpiRevenue: 250,
      counterUpiOrders: 1,
      unpaidOrders: 0,
    });
    expect(result).toMatchObject({ counterUpiRevenue: 250, counterUpiOrders: 1 });
    expect(branch!.revenue).toBe(
      branch!.razorpayRevenue + branch!.cashRevenue + branch!.counterUpiRevenue,
    );
  });
});
