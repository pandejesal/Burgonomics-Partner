/**
 * W4-R3-F2 — the OMS board's "today" KPIs must come from a real day-scoped
 * read, not from the live board.
 *
 * BEFORE: `completedToday` and `activeRevenue` were computed from `orders`, the
 * live feed — which the service filters to `LIVE_STATUSES` (New, Accepted,
 * Preparing, Ready, Out for Delivery). "Completed" can never appear there, and
 * a ticket leaves the feed the moment it is completed, so both cards were
 * structurally 0 / ₹0 no matter how much the kitchen finished.
 *
 * Node-env / no DOM (repo convention): the page is executed as a function with
 * a state store substituted for React's hooks, and the element tree inspected.
 */
import React, { type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    states: [] as unknown[],
    stateIndex: 0,
    role: 'branch_owner',
    assignedStoreIds: ['branch_a', 'branch_b'] as string[],
    storeDirectory: [] as Array<{ id: string; name: string }>,
    updates: vi.fn(),
    listenLiveOrders: vi.fn(),
    getHistory: vi.fn(),
    /** Captured (filter, onUpdate, onError) of the day listener. */
    today: null as null | {
      filter: unknown;
      next: (stats: {
        completedCount: number;
        paidRevenue: number;
        truncated: boolean;
        deliveryAliasExcluded?: boolean;
      }) => void;
      error: (err: Error) => void;
    },
    todayListener: null as unknown as ReturnType<typeof vi.fn>,
  };
  state.todayListener = vi.fn(
    (filter: unknown, next: (stats: unknown) => void, error: (err: Error) => void) => {
      state.today = { filter, next: next as never, error };
      return () => undefined;
    },
  );
  return state;
});

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: unknown) => {
    const index = h.stateIndex++;
    if (!(index in h.states)) {
      h.states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    }
    return [
      h.states[index],
      (value: unknown) => {
        h.states[index] =
          typeof value === 'function' ? (value as (p: unknown) => unknown)(h.states[index]) : value;
      },
    ];
  },
  useEffect: (effect: () => unknown) => {
    effect();
  },
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
  useRef: (current: unknown) => ({ current }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock('@/admin/hooks/useAdmin', () => ({
  useAdmin: () => ({
    admin: {
      id: 'u1',
      fullName: 'Owner',
      role: { name: h.role, permissions: [] },
      assignedStoreId: 'branch_a',
    },
    assignedStoreIds: h.assignedStoreIds,
    role: h.role,
  }),
}));

vi.mock('@/admin/dashboard/hooks/useDashboardData', () => ({
  useStores: () => ({ data: h.storeDirectory }),
}));

vi.mock('@/admin/services/adminOrdersService', () => ({
  adminOrdersService: {
    listenLiveOrders: h.listenLiveOrders,
    getHistory: h.getHistory,
    updateOrderStatus: h.updates,
    listenTodayCompletedOrders: h.todayListener,
  },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { releaseRefund: vi.fn(), pushOrderToPetpooja: vi.fn() },
}));

vi.mock('../src/admin/components/Headers', () => ({ PageHeader: () => null }));
vi.mock('../src/admin/components/Cards', () => ({ StatCard: () => null }));
vi.mock('../src/admin/components/Badges', () => ({ StatusBadge: () => null }));
vi.mock('../src/admin/components/Buttons', () => ({ AdminButton: () => null }));
vi.mock('motion/react', () => ({
  motion: { div: (props: any) => React.createElement('div', props) },
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
}));

import { AdminOrdersPage } from '../src/admin/pages/AdminOrdersPage';
import {
  PAYMENT_METHOD_FILTER_OPTIONS,
  PAYMENT_METHOD_LABELS,
  paymentMethodMatchesFilter,
} from '../src/utils/paymentMethodFilter';

function page() {
  h.stateIndex = 0;
  return (AdminOrdersPage as any)({ defaultTab: 'live' });
}

function findAll<T = any>(
  node: ReactNode,
  predicate: (element: ReactElement<any>) => boolean,
  out: ReactElement<any>[] = [],
): ReactElement<any>[] {
  for (const child of React.Children.toArray(node)) {
    if (!React.isValidElement<any>(child)) continue;
    if (predicate(child)) out.push(child);
    findAll(child.props.children as ReactNode, predicate, out);
  }
  return out;
}

function card(tree: ReactNode, title: string): ReactElement<any> {
  const found = findAll(tree, (el) => el.props?.title === title);
  expect(found, `stat card "${title}" must render`).toHaveLength(1);
  return found[0];
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!React.isValidElement<any>(node)) return '';
  return React.Children.toArray(node.props.children as ReactNode)
    .map((child) => textOf(child))
    .join(' ');
}

describe('AdminOrdersPage — today KPIs read a day-scoped source (W4-R3-F2)', () => {
  beforeEach(() => {
    h.states = [];
    h.stateIndex = 0;
    h.today = null;
    h.role = 'branch_owner';
    h.assignedStoreIds = ['branch_a', 'branch_b'];
    h.storeDirectory = [];
    vi.clearAllMocks();
    h.getHistory.mockResolvedValue({ rows: [], truncated: false });
    h.listenLiveOrders.mockReturnValue(() => undefined);
  });

  it('labels the KPI as placed-today, never claiming every completion of the day', () => {
    page();
    h.today!.next({ completedCount: 1, paidRevenue: 100, truncated: false });

    const tree = page();
    const completed = card(tree, 'Completed Orders (Placed Today)');
    // A ticket placed before IST midnight and completed after it is outside
    // this createdAt-anchored window: the title must not say "(Today)".
    expect(completed.props.title).not.toMatch(/\(Today\)/);
    expect(completed.props.subtext).toMatch(/Placed & completed since 12:00 am IST/);
    expect(card(tree, 'Paid Revenue (Placed Today)').props.subtext).toMatch(
      /placed since 12:00 am IST/i,
    );
  });

  it('does not claim 0 before the day query has answered', () => {
    const tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe('—');
    expect(card(tree, 'Paid Revenue (Placed Today)').props.value).toBe('—');
  });

  it('renders the completed count and paid revenue the day listener publishes', () => {
    page();
    expect(h.today, 'the board must subscribe to the day listener').not.toBeNull();
    // A scoped owner with no outlet filter → read the whole assigned scope.
    expect(h.today!.filter).toBe(null);

    h.today!.next({ completedCount: 7, paidRevenue: 4200, truncated: false });

    const tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe(7);
    expect(card(tree, 'Paid Revenue (Placed Today)').props.value).toBe('₹4,200');
    // Honest window caption: an IST business day, not "all time".
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).toMatch(/12:00 am IST/);
    expect(card(tree, 'Paid Revenue (Placed Today)').props.subtext).toMatch(/Completed & paid/i);
  });

  it('updates without a reload when a ticket is completed (live listener pushes)', () => {
    page();
    h.today!.next({ completedCount: 1, paidRevenue: 105, truncated: false });
    expect(card(page(), 'Completed Orders (Placed Today)').props.value).toBe(1);

    // Same listener instance fires again when the next ticket completes.
    h.today!.next({ completedCount: 2, paidRevenue: 210, truncated: false });
    expect(card(page(), 'Completed Orders (Placed Today)').props.value).toBe(2);
    expect(card(page(), 'Paid Revenue (Placed Today)').props.value).toBe('₹210');
  });

  it('says the window may be incomplete when the day page filled up', () => {
    page();
    h.today!.next({ completedCount: 500, paidRevenue: 90000, truncated: true });
    expect(card(page(), 'Completed Orders (Placed Today)').props.subtext).toMatch(/may be missing/);
  });

  it('reports a failed read as unavailable instead of zero', () => {
    page();
    h.today!.error(new Error('permission-denied'));

    const tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe('—');
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).toBe(
      "Today's completed orders and revenue could not be read.",
    );
  });

  it('offers a Retry that re-runs the same day read and restores the figures', () => {
    page();
    h.today!.error(new Error('permission-denied'));
    let tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe('—');

    const callsBefore = h.todayListener.mock.calls.length;
    const retry = findAll(
      tree,
      (el) => el.type === 'button' && textOf(el).includes('Retry'),
    )[0];
    expect(retry, 'a failed KPI read must offer Retry').toBeTruthy();

    retry.props.onClick();
    tree = page();
    expect(h.todayListener.mock.calls.length).toBeGreaterThan(callsBefore);
    // Same outlet filter as the failed read: Retry is not a filter reset.
    expect(h.todayListener.mock.calls.at(-1)![0]).toBe(null);

    h.today!.next({ completedCount: 3, paidRevenue: 300, truncated: false });
    expect(card(page(), 'Completed Orders (Placed Today)').props.value).toBe(3);
    expect(card(page(), 'Paid Revenue (Placed Today)').props.value).toBe('₹300');
  });

  it('discloses Delivery-linked exclusion when a scoped role has a linked store', () => {
    h.assignedStoreIds = ['demo'];

    const tree = page();

    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).toMatch(
      /Delivery-linked orders are not counted/i,
    );
    expect(card(tree, 'Paid Revenue (Placed Today)').props.subtext).toMatch(
      /Delivery-linked orders are not counted/i,
    );
  });

  it('regional caption follows the registry-resolved scope, never login-time session claims', () => {
    h.role = 'regional_manager';
    // Session claims (login-time branchIds) say there is no linked outlet ...
    h.assignedStoreIds = ['branch_a'];
    page();
    // ... but the day listener resolved a linked outlet from admins/{uid}.
    h.today!.next({
      completedCount: 2,
      paidRevenue: 300,
      truncated: false,
      deliveryAliasExcluded: true,
    });
    let tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).toMatch(
      /Delivery-linked orders are not counted/i,
    );

    // The registry later drops the link: the stale session claim must not keep
    // the exclusion notice on.
    h.today!.next({ completedCount: 2, paidRevenue: 300, truncated: false });
    tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).not.toMatch(
      /Delivery-linked/,
    );
  });

  it('regional caption does not guess from session claims before the day listener answers', () => {
    h.role = 'regional_manager';
    h.assignedStoreIds = ['demo'];

    // Only the live registry may prove a regional link; the session claim is
    // not an authority for this role.
    const tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).not.toMatch(
      /Delivery-linked/,
    );
  });

  it('offers only assigned outlets to a scoped role', () => {
    h.assignedStoreIds = ['branch_a'];
    h.storeDirectory = [
      { id: 'branch_a', name: 'Assigned Outlet' },
      { id: 'branch_b', name: 'Someone Else' },
    ];

    const tree = page();
    const select = findAll(
      tree,
      (el) => el.type === 'select' && textOf(el).includes('ALL STORES OUTLETS'),
    )[0];
    const values = findAll(select.props.children as ReactNode, (el) => el.type === 'option').map(
      (option) => option.props.value,
    );

    expect(values).toContain('branch_a');
    // An unassigned option made the table filter to a store the KPI read
    // ignores; it must not be selectable at all.
    expect(values).not.toContain('branch_b');
  });

  it('drops the previous outlet’s KPI error when the outlet filter changes', () => {
    page();
    h.today!.error(new Error('permission-denied'));
    expect(card(page(), 'Completed Orders (Placed Today)').props.subtext).toBe(
      "Today's completed orders and revenue could not be read.",
    );

    // Narrow the outlet filter: the failed read belonged to the old filter.
    const storeSelect = findAll(
      page(),
      (el) => el.type === 'select' && textOf(el).includes('ALL STORES OUTLETS'),
    )[0];
    expect(storeSelect, 'live board must offer the outlet filter').toBeTruthy();
    storeSelect.props.onChange({ target: { value: 'branch_b' } });

    let tree = page();
    expect(h.today!.filter).toBe('branch_b');
    // The old filter's error must not be attributed to the new one: until
    // branch_b answers, the caption is neutral and the figure is absent.
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe('—');
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).toBe(
      'Placed & completed since 12:00 am IST',
    );
    expect(card(tree, 'Paid Revenue (Placed Today)').props.value).toBe('—');
    expect(card(tree, 'Paid Revenue (Placed Today)').props.subtext).toBe(
      'Completed & paid, placed since 12:00 am IST',
    );

    // branch_b's OWN failure is the one that surfaces under branch_b.
    h.today!.error(new Error('unavailable'));
    tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe('—');
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).toBe(
      "Today's completed orders and revenue could not be read.",
    );

    // And branch_b's recovery replaces the error with its own figure.
    h.today!.next({ completedCount: 3, paidRevenue: 300, truncated: false });
    tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe(3);
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).toBe(
      'Placed & completed since 12:00 am IST',
    );
  });

  it('never shows the previous outlet’s totals under a new outlet filter', () => {
    page();
    h.today!.next({ completedCount: 9, paidRevenue: 900, truncated: false });
    expect(card(page(), 'Completed Orders (Placed Today)').props.value).toBe(9);

    // Narrow the outlet filter: the old figure belonged to the whole scope.
    const storeSelect = findAll(
      page(),
      (el) => el.type === 'select' && textOf(el).includes('ALL STORES OUTLETS'),
    )[0];
    expect(storeSelect, 'live board must offer the outlet filter').toBeTruthy();
    storeSelect.props.onChange({ target: { value: 'branch_b' } });

    // Re-render so the listener effect re-runs with the narrowed filter.
    const tree = page();
    expect(h.today!.filter).toBe('branch_b');
    // The whole-scope figure is hidden until the narrowed read answers.
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe('—');

    h.today!.next({ completedCount: 2, paidRevenue: 200, truncated: false });
    expect(card(page(), 'Completed Orders (Placed Today)').props.value).toBe(2);
  });

  it('drops a stale money figure when the scope listener reports a revocation', () => {
    page();
    h.today!.next({ completedCount: 9, paidRevenue: 900, truncated: false });
    expect(card(page(), 'Paid Revenue (Placed Today)').props.value).toBe('₹900');

    // The service follows admins/{uid}: a revoked assignment publishes zeros.
    h.today!.next({ completedCount: 0, paidRevenue: 0, truncated: false });

    const tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe(0);
    expect(card(tree, 'Paid Revenue (Placed Today)').props.value).toBe('₹0');
  });

  it('shows the newly granted scope’s figures after a revocation zero', () => {
    page();
    h.today!.next({ completedCount: 0, paidRevenue: 0, truncated: false });
    // A grant re-subscribes new chunks; their snapshot replaces the zero.
    h.today!.next({ completedCount: 4, paidRevenue: 640, truncated: false });

    const tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.value).toBe(4);
    expect(card(tree, 'Paid Revenue (Placed Today)').props.value).toBe('₹640');
  });

  it('discloses a capped day page on BOTH money cards, and on neither when complete', () => {
    page();
    h.today!.next({ completedCount: 500, paidRevenue: 90000, truncated: true });

    let tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).toMatch(/may be missing/);
    // The revenue total is cut by the same page bound: it must say so too.
    expect(card(tree, 'Paid Revenue (Placed Today)').props.subtext).toMatch(/may be missing/);

    h.today!.next({ completedCount: 1, paidRevenue: 100, truncated: false });
    tree = page();
    expect(card(tree, 'Completed Orders (Placed Today)').props.subtext).not.toMatch(/may be missing/);
    expect(card(tree, 'Paid Revenue (Placed Today)').props.subtext).not.toMatch(/may be missing/);
  });

  it('offers every payment method the board can render, and never calls online net banking', () => {
    const tree = page();
    const select = findAll(
      tree,
      (el) => el.type === 'select' && textOf(el).includes('ALL PAYMENT METHODS'),
    )[0];
    expect(select, 'the board must offer the payment filter').toBeTruthy();

    const options = findAll(select.props.children, (el) => el.type === 'option');
    const values = options.map((option) => option.props.value);
    expect(values).toEqual(['all', ...PAYMENT_METHOD_FILTER_OPTIONS.map((option) => option.value)]);

    const textOfOption = (value: string) =>
      textOf(options.find((option) => option.props.value === value));

    // `online` is the Razorpay/gateway bucket; the old label called it NET BANKING.
    expect(textOfOption('online')).not.toMatch(/NET BANKING/i);
    expect(textOfOption('online')).toMatch(/ONLINE PAYMENT/i);
    expect(textOfOption('cash')).toMatch(/CASH ON DELIVERY/i);

    // Every method a row can carry is reachable through some option.
    for (const method of Object.keys(PAYMENT_METHOD_LABELS)) {
      expect(
        values.some((value) => value !== 'all' && paymentMethodMatchesFilter(method, value)),
        `payment method ${method} must be filterable`,
      ).toBe(true);
    }
    // Cash groups both cash tenders; an UPI row never matches the cash option.
    expect(paymentMethodMatchesFilter('cod', 'cash')).toBe(true);
    expect(paymentMethodMatchesFilter('cash', 'cash')).toBe(true);
    expect(paymentMethodMatchesFilter('upi', 'cash')).toBe(false);
  });
});
