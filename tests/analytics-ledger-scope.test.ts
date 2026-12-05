import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The `branch_monthly_fees` rule (firestore.rules:1657) is
 * `isBrandOwner() || ownsBranch(resource.data.branchId)`. A list query without
 * a `branchId` constraint is therefore denied for a branch_owner, and the old
 * catch reported that denial as `not_available_for_role` — a false statement
 * about data the role was entitled to read.
 *
 * These tests capture the Firestore constraints assembled by useAnalytics and
 * pin the scope contract: brand roles read the whole ledger, branch roles read
 * only their assigned branches (chunked at the Firestore `in` limit), nobody
 * reads with zero branches.
 */
const state = vi.hoisted(() => ({
  user: null as { id: string; role: string; branchIds: string[] } | null,
  selectedBranchId: null as string | null,
  queryFn: null as (() => Promise<any>) | null,
  ledgerConstraints: [] as unknown[][],
  ledgerDocs: [] as Record<string, unknown>[],
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn: () => Promise<any> }) => {
    state.queryFn = options.queryFn;
    return {};
  },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ user: state.user }) }));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: state.selectedBranchId, selectedCity: null }),
}));
vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: (_: unknown, name: string) => ({ name }),
  doc: (_: unknown, name: string, id: string) => ({ name, id }),
  getDoc: async () => ({ exists: () => false }),
  getDocs: async (ref: { name?: string; constraints?: unknown[] }) => {
    if (ref.name === 'branch_monthly_fees') {
      state.ledgerConstraints.push(ref.constraints ?? []);
      return {
        docs: state.ledgerDocs.map((data, index) => ({
          id: `ledger_${index}`,
          data: () => data,
        })),
      };
    }
    return { docs: [] };
  },
  query: (ref: { name?: string }, ...constraints: unknown[]) => ({
    ...ref,
    constraints,
  }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  limit: (value: number) => ({ limit: value }),
  orderBy: () => ({}),
  Timestamp: { fromDate: (date: Date) => date },
}));
vi.mock('@/utils/orderContract', async (original) => ({
  ...(await original<typeof import('@/utils/orderContract')>()),
  fetchAliasedStoreOrders: async () => [],
}));

import { useAnalytics } from '@/hooks/useAnalytics';

const branchFilter = (constraints: unknown[]): unknown =>
  constraints.find((constraint) => (constraint as { field?: string })?.field === 'branchId');

// Named as a hook because it invokes the useAnalytics hook under test.
const useLedgerQuery = () => {
  useAnalytics('month');
  return state.queryFn!();
};

beforeEach(() => {
  state.user = null;
  state.selectedBranchId = null;
  state.queryFn = null;
  state.ledgerConstraints = [];
  state.ledgerDocs = [];
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-15T10:00:00Z'));
});

describe('branch_monthly_fees reads respect the ledger rule', () => {
  it('scopes a branch_owner query to its own branch', async () => {
    state.user = { id: 'owner', role: 'branch_owner', branchIds: ['b1'] };
    try {
      await useLedgerQuery();
      expect(state.ledgerConstraints).toHaveLength(1);
      expect(branchFilter(state.ledgerConstraints[0])).toEqual({
        field: 'branchId',
        op: 'in',
        value: ['b1'],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the brand query unfiltered by branch', async () => {
    state.user = { id: 'brand', role: 'brand_owner', branchIds: [] };
    try {
      await useLedgerQuery();
      expect(state.ledgerConstraints).toHaveLength(1);
      expect(branchFilter(state.ledgerConstraints[0])).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads nothing when a non-brand global role has no branch scope', async () => {
    // support is a global selection role but NOT `isBrandOwner()` in the
    // rules: an unfiltered ledger query would be denied for this identity.
    state.user = { id: 'support', role: 'support', branchIds: [] };
    try {
      const result = await useLedgerQuery();
      expect(state.ledgerConstraints).toHaveLength(0);
      expect(result.monthlyStatements.current.available).toBe(false);
      expect(result.monthlyStatements.current.rows).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns empty analytics without a ledger query for an unassigned branch_owner', async () => {
    // The existing fail-closed scope guard returns before any ledger read.
    state.user = { id: 'owner', role: 'branch_owner', branchIds: [] };
    try {
      const result = await useLedgerQuery();
      expect(state.ledgerConstraints).toHaveLength(0);
      expect(result.monthlyStatements.current.rows).toEqual([]);
      expect(result.monthlyStatements.previous.rows).toEqual([]);
      expect(result.warnings.join(' ')).toContain('No branches are assigned');
    } finally {
      vi.useRealTimers();
    }
  });

  it('chunks a scoped read across the Firestore in-query limit', async () => {
    const branches = Array.from({ length: 12 }, (_, index) => `b${index + 1}`);
    state.user = { id: 'owner', role: 'branch_owner', branchIds: branches };
    try {
      await useLedgerQuery();
      expect(state.ledgerConstraints).toHaveLength(2);
      expect(branchFilter(state.ledgerConstraints[0])).toEqual({
        field: 'branchId',
        op: 'in',
        value: branches.slice(0, 10),
      });
      expect(branchFilter(state.ledgerConstraints[1])).toEqual({
        field: 'branchId',
        op: 'in',
        value: branches.slice(10),
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
