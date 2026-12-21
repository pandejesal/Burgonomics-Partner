/**
 * W4-R3-F3 / F4 — the board's audit trail must name the real actor and must not
 * claim work that never happened.
 *
 * F3: accepting an order appended "Accepted order and pushed to kitchen
 * printer", but `bumpStatus` does no print/POS push. Only cash/walk-in orders
 * queue a KOT on accept, and the order's own Petpooja panel is the print truth.
 *
 * F4: the bulk accept/cancel paths recorded the literal actor "Bulk Operations
 * Panel" — no operator identity in the audit trail — and bulk accept fired
 * every write without awaiting, so nothing could report an aggregate result.
 */
import React, { type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  states: [] as unknown[],
  stateIndex: 0,
  updates: vi.fn(),
  listenLiveOrders: vi.fn(),
  getHistory: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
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
    success: h.toastSuccess,
    error: h.toastError,
    info: h.toastInfo,
    warning: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock('@/admin/hooks/useAdmin', () => ({
  useAdmin: () => ({
    admin: {
      id: 'u1',
      fullName: 'Asha Manager',
      role: { name: 'branch_owner', permissions: [] },
      assignedStoreId: 'branch_a',
    },
    assignedStoreIds: ['branch_a'],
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
    listenTodayCompletedOrders: vi.fn(() => () => undefined),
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

import { AdminOrdersPage, BULK_CANCEL_LABEL } from '../src/admin/pages/AdminOrdersPage';

const ACTOR = 'Asha Manager (branch_owner)';

const order = (overrides: Record<string, unknown>) =>
  ({
    id: 'ord_1',
    orderStatus: 'New',
    paymentStatus: 'Paid',
    fulfillment: 'delivery',
    store: { id: 'branch_a', name: 'A' },
    address: {},
    items: [],
    totals: {
      subtotal: 0,
      grandTotal: 100,
      tax: 0,
      deliveryCharge: 0,
      packagingCharge: 0,
      discount: 0,
    },
    payment: { method: 'online', label: 'Online' },
    petpoojaStatus: 'Pending',
    placedAt: new Date().toISOString(),
    timeline: [],
    ...overrides,
  }) as any;

function page(tab: 'live' | 'history' = 'history') {
  h.stateIndex = 0;
  return (AdminOrdersPage as any)({ defaultTab: tab });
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

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!React.isValidElement<any>(node)) return '';
  return React.Children.toArray(node.props.children as ReactNode)
    .map((child) => textOf(child))
    .join(' ');
}

function findTable(tree: ReactNode): ReactElement<any> {
  const table = findAll(tree, (el) => Array.isArray(el.props?.bulkActions))[0];
  expect(table, 'history table must render').toBeTruthy();
  return table;
}

describe('AdminOrdersPage — bulk accept names the operator and reports one result (F4)', () => {
  beforeEach(() => {
    h.states = [];
    h.stateIndex = 0;
    vi.clearAllMocks();
    h.getHistory.mockResolvedValue({ rows: [], truncated: false });
    h.listenLiveOrders.mockReturnValue(() => undefined);
    h.updates.mockResolvedValue(undefined);
  });

  it('writes every accepted order with the signed-in operator as actor', async () => {
    const table = findTable(page());
    const accept = table.props.bulkActions.find(
      (a: { label: string }) => a.label === 'Bulk Accept Incoming',
    );
    expect(accept).toBeTruthy();

    await accept.onClick([
      order({ id: 'ord_a', orderStatus: 'New' }),
      order({ id: 'ord_b', orderStatus: 'New' }),
      // Already in progress: must not be written again.
      order({ id: 'ord_c', orderStatus: 'Preparing' }),
    ]);

    expect(h.updates).toHaveBeenCalledTimes(2);
    for (const call of h.updates.mock.calls) {
      expect(call[1]).toBe('Accepted');
      expect(call[2]).toMatchObject({ actor: ACTOR });
      // F3: the timeline says what the server actually did.
      expect(call[2].description).toBe(`Accepted by ${ACTOR}`);
      expect(call[2].description).not.toMatch(/printer|push/i);
    }
    expect(h.updates).toHaveBeenCalledWith(
      'ord_a',
      'Accepted',
      expect.objectContaining({ actor: ACTOR }),
      undefined,
    );
    expect(h.toastSuccess).toHaveBeenCalledWith('2 orders accepted.');
  });

  it('awaits the fan-out and reports a partial result honestly', async () => {
    h.updates.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 500 }));

    const table = findTable(page());
    const accept = table.props.bulkActions.find(
      (a: { label: string }) => a.label === 'Bulk Accept Incoming',
    );
    await accept.onClick([
      order({ id: 'ord_a', orderStatus: 'New' }),
      order({ id: 'ord_b', orderStatus: 'New' }),
    ]);

    expect(h.toastSuccess).toHaveBeenCalledWith(
      '1 order accepted, 1 failed — the board shows what is still New.',
    );
    // The failure was still reported to the operator per order.
    expect(h.toastError).toHaveBeenCalledWith(
      'Status update failed — order unchanged',
      expect.anything(),
    );
  });

  it('bulk cancel writes the operator identity too', async () => {
    const table = findTable(page());
    const cancel = table.props.bulkActions.find(
      (a: { label: string }) => a.label === BULK_CANCEL_LABEL,
    );
    cancel.onClick([order({ id: 'ord_paid', orderStatus: 'New' })]);

    const dialog = findAll(
      page(),
      (el) => el.props?.confirmLabel === 'Cancel orders — no refund',
    )[0];
    h.getHistory.mockResolvedValueOnce({
      rows: [order({ id: 'ord_paid', orderStatus: 'New' })],
      truncated: false,
    });
    await dialog.props.onConfirm();

    expect(h.updates).toHaveBeenCalledWith(
      'ord_paid',
      'Cancelled',
      expect.objectContaining({ actor: ACTOR }),
      undefined,
    );
  });
});

describe('AdminOrdersPage — acceptance never claims a print (F3)', () => {
  beforeEach(() => {
    h.states = [];
    h.stateIndex = 0;
    vi.clearAllMocks();
    h.getHistory.mockResolvedValue({ rows: [], truncated: false });
    h.listenLiveOrders.mockReturnValue(() => undefined);
    h.updates.mockResolvedValue(undefined);
  });

  it('logs "Accepted by <operator>" and the confirm copy stops promising a print', async () => {
    const table = findTable(page());
    table.props.onRowClick(order({ id: 'ord_new', orderStatus: 'New' }));

    const acceptButton = findAll(
      page(),
      (el) => el.type === 'button' && textOf(el).includes('Accept Order'),
    )[0];
    expect(acceptButton, 'drawer must offer Accept Order for a New order').toBeTruthy();
    acceptButton.props.onClick();

    const dialog = findAll(
      page(),
      (el) => el.props?.title === 'Accept Incoming Order?',
    )[0];
    expect(dialog).toBeTruthy();
    expect(String(dialog.props.description)).not.toMatch(/print the kitchen receipt/i);
    expect(String(dialog.props.description)).toMatch(/kitchen queue/i);
    // Online prepaid: accept does not queue a KOT, so the button must not
    // promise a print.
    expect(dialog.props.confirmLabel).toBe('Accept Order');

    await dialog.props.onConfirm();

    expect(h.updates).toHaveBeenCalledTimes(1);
    const [, status, timeline] = h.updates.mock.calls[0];
    expect(status).toBe('Accepted');
    expect(timeline).toMatchObject({
      actor: ACTOR,
      description: `Accepted by ${ACTOR}`,
    });
    expect(String(timeline.description)).not.toMatch(/printer|pushed|print/i);
  });

  it('keeps Print & Accept only for a cash order where accept actually queues a KOT', () => {
    const table = findTable(page());
    table.props.onRowClick(
      order({
        id: 'ord_cash',
        orderStatus: 'New',
        payment: { method: 'cod', label: 'Cash on Delivery' },
      }),
    );

    const acceptButton = findAll(
      page(),
      (el) => el.type === 'button' && textOf(el).includes('Accept Order'),
    )[0];
    expect(acceptButton, 'drawer must offer Accept Order for a New cash order').toBeTruthy();
    acceptButton.props.onClick();

    const dialog = findAll(
      page(),
      (el) => el.props?.title === 'Accept Incoming Order?',
    )[0];
    expect(dialog).toBeTruthy();
    expect(dialog.props.confirmLabel).toBe('Print & Accept');
  });
});
