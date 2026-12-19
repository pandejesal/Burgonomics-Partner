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

const h = vi.hoisted(() => ({
  states: [] as unknown[],
  stateIndex: 0,
  assignedStoreIds: ['branch_a', 'branch_b'] as string[],
  updates: vi.fn(),
  listenLiveOrders: vi.fn(),
  getHistory: vi.fn(),
  /** Captured (filter, onUpdate, onError) of the day listener. */
  today: null as null | {
    filter: unknown;
    next: (stats: { completedCount: number; paidRevenue: number; truncated: boolean }) => void;
    error: (err: Error) => void;
  },
}));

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
      role: { name: 'branch_owner', permissions: [] },
      assignedStoreId: 'branch_a',
    },
    assignedStoreIds: h.assignedStoreIds,
    role: 'branch_owner',
  }),
}));

vi.mock('@/admin/dashboard/hooks/useDashboardData', () => ({
  useStores: () => ({ data: [] }),
}));

vi.mock('@/admin/services/adminOrdersService', () => ({
  adminOrdersService: {
    listenLiveOrders: h.listenLiveOrders,
    getHistory: h.getHistory,
    updateOrderStatus: h.updates,
    listenTodayCompletedOrders: vi.fn(
      (filter: unknown, next: (stats: unknown) => void, error: (err: Error) => void) => {
        h.today = { filter, next: next as never, error };
        return () => undefined;
      },
    ),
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
});
