/**
 * Regional scope + users-gate contract (PARTNER scope lane).
 *
 * - Tickets/analytics regional reads come from the server-confirmed
 *   `admins/{uid}` registry (`branchIds`), never from session `cityIds`.
 * - `/users` is brand-only: the rules gate `users` reads on
 *   isUser/isAdmin, so support and regional_manager must not be offered the
 *   route, the service must issue no `users` query for them, and Customer
 *   Insights must render its unavailable state instead of zero KPIs.
 * - A denied `users` read is an honest empty, never the dev seed roster.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({
  role: null as string | null,
  branchIds: [] as string[],
}));

const fake = vi.hoisted(() => {
  const db = { id: 'hermetic-fake-db' };
  return {
    db,
    collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', name })),
    doc: vi.fn((_db: unknown, collectionName: string, id: string) => ({
      kind: 'doc',
      collection: collectionName,
      id,
    })),
    where: vi.fn((field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value })),
    orderBy: vi.fn((field: string, direction: string) => ({ kind: 'orderBy', field, direction })),
    limit: vi.fn((count: number) => ({ kind: 'limit', count })),
    query: vi.fn((source: unknown, ...constraints: unknown[]) => ({ source, constraints })),
    getDocs: vi.fn(),
    getDoc: vi.fn(),
    updateDoc: vi.fn(),
    // useUsers builds its DEV-only seed roster at module scope (build-time
    // DEV ternary, round-1 idiom): the mock must provide the Timestamp
    // surface the module evaluates on import.
    Timestamp: class FakeTimestamp {
      static now() {
        return { seconds: 1 };
      }
      static fromMillis(ms: number) {
        return { seconds: Math.floor(ms / 1000) };
      }
      static fromDate(d: Date) {
        return { seconds: d.getTime() / 1000 };
      }
    },
  };
});

const summaryState = vi.hoisted(() => ({
  value: null as null | {
    data: unknown;
    isLoading: boolean;
    isError: boolean;
    refetch: () => void;
  },
}));

const usersQueryState = vi.hoisted(() => ({
  queryFn: null as null | (() => Promise<unknown[]>),
}));

vi.mock('@/core/config/firebase', () => ({ db: fake.db }));
vi.mock('@/config/firebase', () => ({ db: fake.db }));

vi.mock('firebase/firestore', () => ({
  collection: fake.collection,
  doc: fake.doc,
  where: fake.where,
  orderBy: fake.orderBy,
  limit: fake.limit,
  query: fake.query,
  getDocs: fake.getDocs,
  getDoc: fake.getDoc,
  updateDoc: fake.updateDoc,
  Timestamp: fake.Timestamp,
}));

vi.mock('@/stores/authStore', () => {
  const currentUser = () =>
    session.role ? { id: 'op_1', role: session.role, branchIds: session.branchIds } : null;
  const useAuthStore = Object.assign(() => ({ user: currentUser() }), {
    getState: () => ({ user: currentUser() }),
  });
  return { useAuthStore };
});

vi.mock('@/admin/dashboard/hooks/useDashboardData', () => ({
  useAnalyticsSummary: () => summaryState.value,
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn: () => Promise<unknown[]> }) => {
    usersQueryState.queryFn = options.queryFn;
    return { data: undefined, isLoading: false, error: null };
  },
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

import { canAccessRoute, rolesForRoute } from '@/core/auth/routePolicy';
import { navItems } from '@/hooks/useNavigation';
import { DashboardService } from '@/admin/dashboard/services/dashboardService';
import { CustomerInsights } from '@/admin/dashboard/components/widgets/CustomerInsights';
import { useUsers } from '@/hooks/useUsers';

class ExposedDashboardService extends DashboardService {
  readUsers() {
    return this.fetchUsers();
  }
}

function collectionNames(): string[] {
  return fake.collection.mock.calls.map((call) => String(call[1]));
}

const RANGE = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-31T00:00:00.000Z' };

function renderInsights(): string {
  return renderToStaticMarkup(<CustomerInsights dateRange={RANGE} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  session.role = null;
  session.branchIds = [];
  summaryState.value = null;
  usersQueryState.queryFn = null;
  fake.getDocs.mockResolvedValue({ docs: [], size: 0, empty: true, forEach: () => {} });
});

describe('/users route gate matches the Firestore read gate', () => {
  it('denies support and regional_manager, keeps brand roles', () => {
    expect(canAccessRoute('support', '/users')).toBe(false);
    expect(canAccessRoute('support', '/users/u1')).toBe(false);
    expect(canAccessRoute('regional_manager', '/users')).toBe(false);
    expect(canAccessRoute('regional_manager', '/users/u1')).toBe(false);
    expect(canAccessRoute('brand_owner', '/users')).toBe(true);
    expect(canAccessRoute('developer', '/users')).toBe(true);
  });

  it('leaves the pre-existing denials untouched', () => {
    expect(canAccessRoute('branch_owner', '/users')).toBe(false);
    expect(canAccessRoute('branch_staff', '/users')).toBe(false);
    expect(canAccessRoute('customer', '/users')).toBe(false);
  });

  it('derives navigation from the same policy', () => {
    expect(rolesForRoute('/users')).toEqual(['brand_owner', 'developer']);
    const nav = navItems.find((item) => item.path === '/users');
    expect(nav).toBeDefined();
    expect(nav!.roles).toEqual(rolesForRoute('/users'));
  });
});

describe('dashboardService.fetchUsers role gate', () => {
  it('issues zero queries for support and returns an honest unavailable read', async () => {
    session.role = 'support';
    const service = new ExposedDashboardService();

    const users = await service.readUsers();

    expect(users).toEqual({ rows: [], available: false, capped: false });
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(collectionNames()).not.toContain('users');
  });

  it('issues zero queries for regional_manager and returns an honest unavailable read', async () => {
    session.role = 'regional_manager';
    session.branchIds = ['b1'];
    const service = new ExposedDashboardService();

    const users = await service.readUsers();

    expect(users).toEqual({ rows: [], available: false, capped: false });
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(collectionNames()).not.toContain('users');
  });

  it('brand_owner keeps the bounded users query', async () => {
    session.role = 'brand_owner';
    fake.getDocs.mockResolvedValue({
      docs: [{ id: 'u1', data: () => ({ name: 'Aarav' }) }],
      size: 1,
      empty: false,
      forEach: (fn: (d: { id: string; data: () => unknown }) => void) =>
        fn({ id: 'u1', data: () => ({ name: 'Aarav' }) }),
    });
    const service = new ExposedDashboardService();

    const users = await service.readUsers();

    expect(users.rows).toHaveLength(1);
    expect(users.available).toBe(true);
    expect(collectionNames()).toContain('users');
  });

  it('marks customers unavailable for support instead of zero KPIs', async () => {
    session.role = 'support';
    const service = new ExposedDashboardService();

    const summary = await service.getAnalyticsSummary(RANGE);

    expect(summary.customersAvailable).toBe(false);
    expect(summary.customers).toEqual({ newCustomers: 0, returningCustomers: 0, totalActive: 0 });
    expect(collectionNames()).not.toContain('users');
  });

  it('marks customers available for brand_owner', async () => {
    session.role = 'brand_owner';
    const service = new ExposedDashboardService();

    const summary = await service.getAnalyticsSummary(RANGE);

    expect(summary.customersAvailable).toBe(true);
  });
});

describe('CustomerInsights unavailable state', () => {
  const loaded = (customersAvailable: boolean) => {
    summaryState.value = {
      data: {
        revenue: { totalRevenuePaise: 0, netRevenuePaise: 0, refundsPaise: 0, orderCount: 0, aov: 0 },
        statusBreakdown: [],
        topProducts: [],
        customers: { newCustomers: 0, returningCustomers: 0, totalActive: 0 },
        customersAvailable,
        offerRedemptions: 0,
      },
      isLoading: false,
      isError: false,
      refetch: () => {},
    };
  };

  it('renders the unavailable state for regional_manager instead of zeros', () => {
    session.role = 'regional_manager';
    loaded(false);

    const html = renderInsights();

    expect(html).toMatch(/not available for your role/i);
    expect(html).not.toMatch(/68\.4%/);
  });

  it('renders the unavailable state for support instead of zeros', () => {
    session.role = 'support';
    loaded(false);

    const html = renderInsights();

    expect(html).toMatch(/not available for your role/i);
  });

  it('keeps the cohort numbers for brand_owner', () => {
    session.role = 'brand_owner';
    loaded(true);

    const html = renderInsights();

    expect(html).not.toMatch(/not available for your role/i);
    expect(html).toContain('Customer Cohorts');
  });
});

describe('useUsers denied read is an honest empty, never a roster', () => {
  it('returns [] in DEV on permission-denied (no demo roster)', async () => {
    vi.stubEnv('DEV', true as unknown as string);
    session.role = 'regional_manager';
    fake.getDocs.mockRejectedValue(
      Object.assign(new Error('denied'), { code: 'permission-denied' })
    );
    try {
      useUsers();
      const users = (await usersQueryState.queryFn!()) as Array<{ name?: string }>;

      expect(users).toEqual([]);
      expect(users.some((u) => String(u.name ?? '').startsWith('[DEMO]'))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
