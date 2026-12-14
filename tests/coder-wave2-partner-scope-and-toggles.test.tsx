/**
 * Wave-2 partner scope + silent-toggle fixes (coder lane, partner app).
 *
 * One focused test per finding from
 * audit-results/polish-2026-10-14/sprint-2026-10-16/audit-partner-app.md:
 *   M4 (regional-manager scope fails closed in useTickets/useAnalytics),
 *   L1 (branch cards show configured values or an explicit "Not configured"),
 *   L4 (branch + lead toggles surface a rejected write).
 *
 * Node environment (vitest.config.ts: environment 'node'). React's useState /
 * useRef are stubbed so the hooks can be driven and the element tree inspected
 * without a DOM; each test FAILS against the pre-fix source.
 */
import React, { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  role: 'brand_owner' as string,
  cityIds: [] as string[],
  branchIds: [] as string[],
  selectedBranchId: null as string | null,
  branches: [] as any[],
  leads: [] as any[],
  queries: [] as any[],
  docs: {} as Record<string, any[]>,
  capturedQuery: null as any,
  refs: [] as { current: unknown }[],
  toggleCalls: [] as any[],
  toastErrors: [] as string[],
  registry: null as any,
  registryReads: 0,
  registryError: null as null | Error,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    // Hooks are stubbed so hook bodies and element trees can be exercised in
    // the node environment. Rendering still runs through the real renderer.
    useState: (initial: unknown) => [
      typeof initial === 'function' ? (initial as () => unknown)() : initial,
      vi.fn(),
    ],
    // Recorded so a hook's ref (e.g. useTickets' warningsRef) can be read after
    // the captured queryFn resolves.
    useRef: (initial: unknown) => {
      const ref = { current: initial };
      state.refs.push(ref);
      return ref;
    },
    // The page tree is INSPECTED, not mounted, so an effect body has no renderer
    // to run under. Stub it: the tree-shape assertions below are unaffected, and
    // the alternative (a real renderer in a node environment) is not available.
    useEffect: vi.fn(),
  };
});

vi.mock('sonner', () => ({
  toast: {
    error: (m: string) => state.toastErrors.push(m),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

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
  getDoc: vi.fn(async (ref: any) => {
    state.registryReads += 1;
    if (state.registryError) throw state.registryError;
    const data = state.registry;
    return { exists: () => data !== null, data: () => data ?? {} };
  }),
  updateDoc: vi.fn(async () => undefined),
  addDoc: vi.fn(async () => undefined),
  setDoc: vi.fn(async () => undefined),
  Timestamp: {
    now: () => ({ toMillis: () => Date.now() }),
    fromMillis: (ms: number) => ({ toMillis: () => ms }),
    fromDate: (d: Date) => ({ toMillis: () => d.getTime() }),
  },
  getDocs: vi.fn(async (q: any) => {
    state.queries.push(q);
    const rows = state.docs[q?.__collection] ?? [];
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
      cityIds: state.cityIds,
    },
  }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: state.selectedBranchId, selectedCity: null }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: state.branches,
    isLoading: false,
    createBranch: { mutateAsync: vi.fn(), isPending: false },
    broadcastLaunchAlert: { mutateAsync: vi.fn(), isPending: false },
    activateStore: { mutateAsync: vi.fn(), isPending: false },
    updateBranchSettings: { mutateAsync: vi.fn(), isPending: false },
    toggleBranchStatus: {
      isPending: false,
      mutateAsync: async (vars: any) => {
        state.toggleCalls.push(vars);
        throw new Error('permission-denied');
      },
      mutate: vi.fn(),
    },
  }),
}));

vi.mock('@/hooks/useFranchiseLeads', () => ({
  useFranchiseLeads: () => ({
    leads: state.leads,
    isLoading: false,
    updateLeadStatus: {
      isPending: false,
      mutate: (vars: any, options?: { onError?: (error: unknown) => void }) => {
        state.toggleCalls.push(vars);
        options?.onError?.(new Error('permission-denied'));
      },
    },
  }),
}));

vi.mock('@/features/branches/components/BranchConfigModal', () => ({
  BranchConfigModal: () => null,
}));
vi.mock('@/components/stores/BranchSettingsModal', () => ({ BranchSettingsModal: () => null }));
vi.mock('@/components/stores/LaunchBroadcastModal', () => ({ LaunchBroadcastModal: () => null }));

// Rule C (fix wave 2026-11-20, completed): the "Go Offline" pill now makes ONE
// server call — `toggleBranchStatus` → `POST /stores/setOperatingStatus` — which
// moves the customer gate and the `branches/*` mirrors together. The L4
// assertion below is about a REJECTED status write surfacing a toast, so the
// stubbed mutation rejects; the gate semantics themselves are pinned in
// tests/useBranches-operating-gate.test.ts.
vi.mock('@/features/stores/services/storeOperatingStatus', () => ({
  applyStaffStoreStatus: vi.fn(async (input: any) => ({
    branchId: input.branchId,
    status: input.status,
    storeId: 'str_1',
    storeStatusOverride: input.status === 'closed',
  })),
  splitOperatingStatusChange: (input: any) => {
    const next = input?.settings?.acceptingOrdersStatus;
    const branchSettings: Record<string, unknown> = { ...(input?.settings ?? {}) };
    delete branchSettings.acceptingOrdersStatus;
    delete branchSettings.active;
    const current =
      input?.current?.acceptingOrdersStatus ??
      (input?.current?.active === false ? 'closed' : 'open');
    const gate =
      next === 'busy' || next === undefined || next === current ? null : { status: next };
    return { gate, branchSettings };
  },
}));

import { useTickets } from '@/hooks/useTickets';
import { useAnalytics } from '@/hooks/useAnalytics';
import { BranchesPage } from '@/pages/BranchesPage';
import { FranchiseLeadsPipeline } from '@/components/stores/FranchiseLeadsPipeline';
import { getDocs } from 'firebase/firestore';

const branch = (overrides: Record<string, unknown> = {}) => ({
  id: 'branch_nashik_01',
  name: 'Nashik Outlet',
  city: 'Nashik',
  address: 'College Road, Nashik',
  phone: '+91 90000 12345',
  active: true,
  status: 'active',
  acceptingOrdersStatus: 'open',
  coordinates: { lat: 19.99, lng: 73.78 },
  createdAt: null,
  ...overrides,
});

const lead = (overrides: Record<string, unknown> = {}) => ({
  id: 'lead_1',
  applicantName: 'Applicant One',
  phone: '+91 90000 00000',
  email: 'applicant.one@example.com',
  city: 'Vadodara',
  investmentBudget: '25L-50L',
  commercialSpace: 'searching',
  status: 'new',
  createdAt: null,
  updatedAt: null,
  ...overrides,
});

/** Queries that ask Firestore for the two hardcoded fallback cities. */
const fallbackCityQueries = () =>
  state.queries.filter((q) =>
    (q?.constraints ?? []).some(
      (c: any) =>
        c?.__where?.field === 'city' &&
        JSON.stringify(c.__where.value) === JSON.stringify(['Ahmedabad', 'Surat'])
    )
  );

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function findElement(
  node: ReactNode,
  match: (element: ReactElement<any>) => boolean
): ReactElement<any> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<any>(node)) return undefined;
  if (match(node as ReactElement<any>)) return node as ReactElement<any>;
  return findElement((node.props as any).children, match);
}

beforeEach(() => {
  state.role = 'brand_owner';
  state.cityIds = [];
  state.branchIds = [];
  state.selectedBranchId = null;
  state.branches = [];
  state.leads = [];
  state.queries = [];
  state.docs = {};
  state.capturedQuery = null;
  state.refs = [];
  state.toggleCalls = [];
  state.toastErrors = [];
  state.registry = null;
  state.registryReads = 0;
  state.registryError = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('M4 - regional-manager scope fails closed on the registry', () => {
  it('useTickets: registry branchIds drive the ticket query, never a city query', async () => {
    state.role = 'regional_manager';
    state.branchIds = ['forged_session_claim'];
    state.registry = { role: 'regional_manager', branchIds: ['b1'] };
    state.docs = {
      support_tickets: [
        {
          id: 'tkt_b1',
          data: () => ({
            branchId: 'b1',
            title: 'Oven fault',
            message: 'Oven fault in outlet b1',
            status: 'open',
            createdAt: { toMillis: () => Date.now() },
            updatedAt: { toMillis: () => Date.now() },
          }),
        },
      ],
      tickets: [],
    };

    const { warnings } = useTickets({});
    const tickets = await state.capturedQuery.queryFn();

    // The session claim is ignored: the registry decides the scope.
    expect(state.registryReads).toBeGreaterThanOrEqual(1);
    expect(tickets.map((t: any) => t.id)).toContain('tkt_b1');
    const ticketQueries = state.queries.filter(
      (q) => q.__collection === 'support_tickets' || q.__collection === 'tickets'
    );
    expect(ticketQueries.length).toBeGreaterThan(0);
    for (const q of ticketQueries) {
      const branchIn = (q?.constraints ?? []).find(
        (c: any) => c?.__where?.field === 'branchId' && c.__where.op === 'in'
      );
      expect(branchIn?.__where?.value).toEqual(['b1']);
    }
    expect(fallbackCityQueries()).toHaveLength(0);
    expect(
      state.queries.some((q) =>
        (q?.constraints ?? []).some((c: any) => c?.__where?.field === 'city')
      )
    ).toBe(false);
    expect([...warnings, ...((state.refs[0]?.current as string[] | undefined) ?? [])].join(' ')).not.toMatch(
      /scope not provisioned/i
    );
  });

  it('useTickets: an empty registry scope issues no ticket query and warns honestly', async () => {
    state.role = 'regional_manager';
    state.cityIds = [];
    state.registry = { role: 'regional_manager', branchIds: [] };
    state.docs = {
      branches: [{ id: 'branch_foreign_1', data: () => ({ city: 'Surat' }) }],
      support_tickets: [],
      tickets: [],
    };

    const { warnings } = useTickets({});
    const tickets = await state.capturedQuery.queryFn();

    // useTickets returns the ref read at render time; after the (captured)
    // query resolves the hook's own warning list is the ref's current value.
    const queryWarnings = [
      ...warnings,
      ...((state.refs[0]?.current as string[] | undefined) ?? []),
    ];

    expect(fallbackCityQueries()).toHaveLength(0);
    expect(
      state.queries.filter(
        (q) => q.__collection === 'support_tickets' || q.__collection === 'tickets'
      )
    ).toHaveLength(0);
    expect(tickets).toEqual([]);
    expect(queryWarnings.join(' ')).toMatch(/scope not provisioned/i);
  });

  it('useAnalytics: registry branchIds drive the orders query, never a city query', async () => {
    state.role = 'regional_manager';
    state.branchIds = ['forged_session_claim'];
    state.registry = { role: 'regional_manager', branchIds: ['branch_surat_01'] };
    state.docs = {
      orders: [
        {
          id: 'ord_1',
          data: () => ({
            branchId: 'branch_surat_01',
            status: 'delivered',
            paymentChannel: 'razorpay',
            items: [{ name: 'Burger', quantity: 1, price: 500 }],
            total: 500,
            orderType: 'delivery',
            deliveryFee: 30,
            createdAt: { toMillis: () => Date.now() },
          }),
        },
      ],
    };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(state.registryReads).toBeGreaterThanOrEqual(1);
    expect(fallbackCityQueries()).toHaveLength(0);
    const orderQueries = state.queries.filter((q) => q.__collection === 'orders');
    expect(orderQueries.length).toBeGreaterThan(0);
    for (const q of orderQueries) {
      const branchIn = (q?.constraints ?? []).find(
        (c: any) => c?.__where?.field === 'branchId' && c.__where.op === 'in'
      );
      expect(branchIn?.__where?.value).toContain('branch_surat_01');
    }
    expect(result.totalOrders).toBeGreaterThan(0);
  });

  it('useAnalytics: an empty registry scope gets an empty, honest result', async () => {
    state.role = 'regional_manager';
    state.cityIds = [];
    state.registry = { role: 'regional_manager', branchIds: [] };
    state.docs = {
      branches: [{ id: 'branch_foreign_1', data: () => ({ name: 'Foreign Outlet', city: 'Surat' }) }],
      orders: [
        {
          id: 'ord_1',
          branchId: 'branch_foreign_1',
          total: 999,
          orderType: 'delivery',
          deliveryFee: 30,
          createdAt: { toMillis: () => Date.now() },
        },
      ],
    };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(result.totalOrders).toBe(0);
    expect(result.totalRevenue).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/scope not provisioned/i);
    expect(fallbackCityQueries()).toHaveLength(0);
    expect(state.queries.filter((q) => q.__collection === 'orders')).toHaveLength(0);
  });

  it('useAnalytics: a selection outside the registry is denied with a warning and no orders read', async () => {
    state.role = 'regional_manager';
    state.cityIds = ['Surat'];
    state.selectedBranchId = 'branch_ahmedabad_01';
    state.registry = { role: 'regional_manager', branchIds: ['branch_surat_01'] };
    state.docs = {
      branches: [{ id: 'branch_surat_01', data: () => ({ name: 'Surat Outlet', city: 'Surat' }) }],
      orders: [
        {
          id: 'ord_foreign',
          branchId: 'branch_ahmedabad_01',
          total: 500,
          orderType: 'delivery',
          deliveryFee: 30,
          createdAt: { toMillis: () => Date.now() },
        },
      ],
    };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(result.totalOrders).toBe(0);
    expect(result.totalRevenue).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/scope not provisioned/i);
    expect(state.queries.filter((q) => q.__collection === 'orders')).toHaveLength(0);
  });

  it('useAnalytics: a failed registry read is denied, never a brand-wide read', async () => {
    state.role = 'regional_manager';
    state.cityIds = ['Surat'];
    state.selectedBranchId = null;
    state.registryError = new Error('permission-denied');
    state.docs = {
      branches: [{ id: 'branch_surat_01', data: () => ({ name: 'Surat Outlet', city: 'Surat' }) }],
      orders: [
        {
          id: 'ord_1',
          branchId: 'branch_surat_01',
          total: 500,
          orderType: 'delivery',
          deliveryFee: 30,
          createdAt: { toMillis: () => Date.now() },
        },
      ],
    };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(result.totalOrders).toBe(0);
    expect(result.totalRevenue).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/could not resolve/i);
    expect(state.queries.filter((q) => q.__collection === 'orders')).toHaveLength(0);
  });

  it('useAnalytics: a registry without branchIds is denied, not read unfiltered', async () => {
    state.role = 'regional_manager';
    state.cityIds = ['Surat'];
    state.selectedBranchId = null;
    state.registry = { role: 'regional_manager' };
    state.docs = {
      branches: [],
      orders: [
        {
          id: 'ord_any',
          branchId: 'branch_any',
          total: 500,
          orderType: 'delivery',
          deliveryFee: 30,
          createdAt: { toMillis: () => Date.now() },
        },
      ],
    };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(result.totalOrders).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/scope not provisioned/i);
    expect(state.queries.filter((q) => q.__collection === 'orders')).toHaveLength(0);
  });

  it('useAnalytics: a missing composite index surfaces the error, never unordered totals', async () => {
    vi.stubEnv('DEV', false as unknown as string);
    state.role = 'brand_owner';
    state.selectedBranchId = 'branch_surat_01';
    state.docs = {
      orders: [
        {
          id: 'ord_1',
          data: () => ({
            branchId: 'branch_surat_01',
            total: 500,
            orderType: 'delivery',
            deliveryFee: 30,
            createdAt: { toMillis: () => Date.now() },
          }),
        },
      ],
    };
    vi.mocked(getDocs).mockImplementationOnce(async (q: any) => {
      state.queries.push(q);
      throw Object.assign(new Error('The query requires an index.'), {
        code: 'failed-precondition',
      });
    });

    useAnalytics('month');
    // The read failed: the hook rejects so the page shows its error+Retry
    // panel, instead of resolving zeroed KPIs from an unordered fallback.
    await expect(state.capturedQuery.queryFn()).rejects.toThrow(/index/i);
    const orderQueries = state.queries.filter((q) => q.__collection === 'orders');
    // The period query and the monthly-statement query are both ordered; no
    // unordered fallback page is ever presented as period totals.
    expect(orderQueries.length).toBeGreaterThanOrEqual(1);
    for (const q of orderQueries) {
      expect(q.constraints.some((c: any) => c.__orderBy?.field === 'createdAt')).toBe(true);
    }
  });

  it('useAnalytics: rows with an unparseable createdAt never inflate period totals', async () => {
    vi.stubEnv('DEV', false as unknown as string);
    state.role = 'brand_owner';
    state.selectedBranchId = 'branch_surat_01';
    const now = Date.now();
    state.docs = {
      orders: [
        {
          id: 'ord_valid',
          data: () => ({
            branchId: 'branch_surat_01',
            total: 500,
            paymentChannel: 'razorpay',
            orderType: 'delivery',
            deliveryFee: 30,
            createdAt: { toMillis: () => now },
          }),
        },
        {
          id: 'ord_bad_date',
          data: () => ({
            branchId: 'branch_surat_01',
            total: 900,
            orderType: 'delivery',
            deliveryFee: 30,
            createdAt: 'not-a-date',
          }),
        },
      ],
    };

    useAnalytics('month');
    const result = await state.capturedQuery.queryFn();

    expect(result.totalOrders).toBe(1);
    expect(result.totalRevenue).toBe(470); // earnings after the ₹30 courier fee (D6)
  });
});

describe('L1 — branch cards show configured values or say they are unset', () => {
  it('renders Not configured instead of the 7 km / 5.0% defaults', () => {
    state.branches = [branch()];
    const html = renderToStaticMarkup(<BranchesPage />);

    expect(html).not.toContain('7 km');
    expect(html).not.toContain('5.0% Escrow Cut');
    expect(html).toContain('Not configured');
  });

  it('renders the recorded geofence but never a directory fee (commercial terms are brand-only secrets)', () => {
    // A legacy `monthlyFee` left on the branch directory must not render: the
    // fee badge is sourced from `branch_secrets` for brand roles only.
    state.branches = [branch({ deliveryRadiusKm: 9.5, monthlyFee: 6000 })];
    const html = renderToStaticMarkup(<BranchesPage />);

    expect(html).toContain('9.5 km Geofence');
    expect(html).not.toContain('₹6,000');
    expect(html).not.toContain('6,000');
    expect(html).not.toContain('Not configured');
  });
});

describe('L4 — branch and lead toggles surface a failed write', () => {
  it('raises a toast when the outlet status write is rejected', async () => {
    // Rule C: the pill now awaits the ONE server call, whose rejection is what
    // the operator must see. The ASSERTION is unchanged: a rejected outlet
    // status write surfaces a toast naming the outlet.
    state.branches = [branch()];
    const tree = BranchesPage({});

    const toggle = findElement(
      tree,
      (element) => element.type === 'button' && textOf(element.props.children).includes('Go Offline')
    );
    expect(toggle).toBeDefined();

    await toggle!.props.onClick();

    expect(state.toggleCalls).toEqual([{ branchId: 'branch_nashik_01', active: false }]);
    expect(state.toastErrors.some((m) => /Could not update Nashik Outlet/.test(m))).toBe(true);
  });

  it('raises a toast when a franchise lead status write is rejected', () => {
    state.leads = [lead()];
    const tree = FranchiseLeadsPipeline({ onConvertToBranch: vi.fn() });

    const select = findElement(tree, (element) => element.type === 'select');
    expect(select).toBeDefined();

    select!.props.onChange({ target: { value: 'approved' } });

    expect(state.toggleCalls).toEqual([{ leadId: 'lead_1', status: 'approved' }]);
    expect(state.toastErrors.some((m) => /Could not update Applicant One/.test(m))).toBe(true);
  });
});
