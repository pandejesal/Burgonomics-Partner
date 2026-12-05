import { describe, expect, it, vi } from 'vitest';

/**
 * Analytics must never read the retired `branch_monthly_fees` ledger.
 *
 * The ₹2,500/month flat branch fee is RETIRED: franchise settlement lives on
 * the server's `branch_settlements` statements and is read through
 * `useSettlements`, never through analytics. This test drives the real
 * `useAnalytics` query body with the Firebase boundary faked and records every
 * collection it touches, so re-introducing a ledger read fails here.
 */
const state = vi.hoisted(() => ({
  queryFn: null as null | (() => Promise<any>),
  collections: [] as string[],
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn: () => Promise<any> }) => {
    state.queryFn = options.queryFn;
    return {};
  },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'owner', role: 'brand_owner', branchIds: [] } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: null, selectedCity: null }),
}));
vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => {
    state.collections.push(name);
    return { name };
  },
  doc: (_db: unknown, name: string, id: string) => ({ name, id }),
  getDoc: async () => ({ exists: () => false }),
  getDocs: async () => ({ docs: [] }),
  query: (ref: unknown) => ref,
  where: () => ({}),
  limit: () => ({}),
  orderBy: () => ({}),
  Timestamp: { fromDate: (date: Date) => date },
}));
vi.mock('@/utils/orderContract', async (original) => ({
  ...(await original<typeof import('@/utils/orderContract')>()),
  fetchAliasedStoreOrders: async () => [],
}));

import { useAnalytics } from '@/hooks/useAnalytics';

describe('useAnalytics — retired flat-fee ledger', () => {
  it('never queries branch_monthly_fees and returns no monthly statement block', async () => {
    useAnalytics('month');
    const result = await state.queryFn!();

    expect(state.collections).not.toContain('branch_monthly_fees');
    expect(state.collections).toContain('orders');
    expect(result).not.toHaveProperty('monthlyStatements');
  });
});
