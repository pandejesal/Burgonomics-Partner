import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Money truth for the dashboard reads:
 *  - a failed sub-read is UNAVAILABLE, never a measured zero;
 *  - a saturated page is CAPPED (a lower bound), never an exact total;
 *  - payments are attributed by capture time and refunds by settlement time.
 */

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
    Timestamp: class FakeTimestamp {},
  };
});

const session = vi.hoisted(() => ({
  user: { id: 'brand_1', role: 'brand_owner', branchIds: [] as string[] },
}));

vi.mock('@/core/config/firebase', () => ({ db: fake.db }));
vi.mock('firebase/firestore', () => ({
  collection: fake.collection,
  doc: fake.doc,
  where: fake.where,
  orderBy: fake.orderBy,
  limit: fake.limit,
  query: fake.query,
  getDocs: fake.getDocs,
  getDoc: fake.getDoc,
  Timestamp: fake.Timestamp,
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: { getState: () => ({ user: session.user }) },
}));

import { DashboardService, NEW_CUSTOMER_WINDOW_MS, summarizeCustomerRecency } from './dashboardService';
import type { BoundedRead, PaymentStats, RefundStats } from '../types';

type FakeDoc = { id: string; data: Record<string, unknown> };
type FakeConstraint = {
  kind: string;
  field?: string;
  op?: string;
  value?: unknown;
  count?: number;
};
type FakeQuery = { source: { name?: string }; constraints: FakeConstraint[] };

class ExposedDashboardService extends DashboardService {
  readOrders(storeId?: string) {
    return this.fetchOrders(storeId);
  }
  readOrdersRead(storeId?: string) {
    return this.fetchOrdersRead(storeId);
  }
  readPayments() {
    return this.fetchPayments();
  }
  readRefunds() {
    return this.fetchRefunds();
  }
  readUnmatched() {
    return Promise.all([this.fetchUnmatchedWebhookCount(), this.fetchUnmatchedPetpoojaCount()]);
  }
  readDuplicates(windowMinutes = 60) {
    return this.getDuplicatePayments(windowMinutes);
  }
  readUsers() {
    return this.fetchUsers();
  }
}

function snapshotFor(docs: FakeDoc[]) {
  return {
    size: docs.length,
    empty: docs.length === 0,
    forEach: (callback: (doc: { id: string; data: () => Record<string, unknown> }) => void) => {
      docs.forEach((doc) => callback({ id: doc.id, data: () => doc.data }));
    },
  };
}

function fieldAt(data: Record<string, unknown>, dottedPath: string): unknown {
  return dottedPath.split('.').reduce<unknown>((value, part) => {
    if (!value || typeof value !== 'object') return undefined;
    return (value as Record<string, unknown>)[part];
  }, data);
}

type Served = Record<string, FakeDoc[] | Error>;

function serve(data: Served): void {
  fake.getDocs.mockImplementation((requested: unknown) => {
    const { source, constraints } = requested as FakeQuery;
    const entry = data[source.name ?? ''] ?? [];
    if (entry instanceof Error) return Promise.reject(entry);
    const equality = constraints.filter(
      (c) => c.kind === 'where' && (c.op === '==' || c.op === 'in'),
    );
    const cap = constraints.find((c) => c.kind === 'limit');
    const matched = entry.filter((doc) =>
      equality.every((c) => {
        const actual = fieldAt(doc.data, c.field ?? '');
        if (c.op === 'in') return Array.isArray(c.value) && (c.value as unknown[]).includes(actual);
        return actual === c.value;
      }),
    );
    return Promise.resolve(snapshotFor(cap?.count === undefined ? matched : matched.slice(0, cap.count)));
  });
}

function capturedPaymentDoc(id: string, over: Record<string, unknown> = {}): FakeDoc {
  return {
    id,
    data: {
      payment: { status: 'captured', capturedAmountPaise: 5000 },
      createdAt: '2026-01-10T00:00:00.000Z',
      ...over,
    },
  };
}

let service: ExposedDashboardService;

beforeEach(() => {
  vi.clearAllMocks();
  session.user = { id: 'brand_1', role: 'brand_owner', branchIds: [] };
  serve({});
  service = new ExposedDashboardService();
});

describe('source availability: a failed read is not zero', () => {
  it('failed payments read is unavailable, not an empty ledger', async () => {
    serve({ orders: new Error('permission-denied') });

    const payments = await service.readPayments();

    expect(payments).toEqual({ rows: [], available: false, capped: false });
  });

  it('failed refunds read is unavailable, not an empty ledger', async () => {
    serve({ refunds: new Error('permission-denied') });

    const refunds = await service.readRefunds();

    expect(refunds.rows).toEqual([]);
    expect(refunds.available).toBe(false);
  });

  it('failed backlog reads are unavailable counts, not zero counts', async () => {
    serve({
      unmatched_payments: new Error('permission-denied'),
      unmatched_petpooja_orders: new Error('permission-denied'),
    });

    const [paymentsBacklog, petpoojaBacklog] = await service.readUnmatched();

    expect(paymentsBacklog).toEqual({ count: 0, available: false, capped: false });
    expect(petpoojaBacklog).toEqual({ count: 0, available: false, capped: false });
  });

  it('failed duplicate queue is unavailable, not "no duplicates"', async () => {
    serve({ payment_discrepancies: new Error('permission-denied') });

    const duplicates = await service.readDuplicates(60);

    expect(duplicates).toEqual({ rows: [], available: false, capped: false });
  });

  it('reconciliation carries per-source availability', async () => {
    serve({
      orders: new Error('orders-down'),
      refunds: new Error('refunds-down'),
    });

    const result = await service.getPaymentReconciliation('2026-01-01', '2026-01-31');

    expect(result.paymentsAvailable).toBe(false);
    expect(result.refundsAvailable).toBe(false);
    expect(result.totalPaise).toBe(0);
    expect(result.refundedPaise).toBe(0);
  });

  it('a successful empty read stays a real zero', async () => {
    serve({ orders: [], refunds: [] });

    const payments = await service.readPayments();
    const refunds = await service.readRefunds();
    const [paymentsBacklog, petpoojaBacklog] = await service.readUnmatched();
    const duplicates = await service.readDuplicates(60);

    expect(payments).toEqual({ rows: [], available: true, capped: false });
    expect(refunds).toEqual({ rows: [], available: true, capped: false });
    expect(paymentsBacklog).toEqual({ count: 0, available: true, capped: false });
    expect(petpoojaBacklog).toEqual({ count: 0, available: true, capped: false });
    expect(duplicates).toEqual({ rows: [], available: true, capped: false });
  });
});

describe('bounded reads carry their truncation flag', () => {
  it('a full 200-row payment page is capped', async () => {
    serve({
      orders: Array.from({ length: 200 }, (_, i) => capturedPaymentDoc(`ord_${i}`)),
    });

    const payments = await service.readPayments();

    expect(payments.rows).toHaveLength(200);
    expect(payments.capped).toBe(true);
  });

  it('a full 100-row refund page is capped', async () => {
    serve({
      refunds: Array.from({ length: 100 }, (_, i) => ({
        id: `ref_${i}`,
        data: {
          orderId: 'ord_1',
          amountPaise: 1000,
          status: 'COMPLETED',
          createdAt: '2026-01-10T00:00:00.000Z',
          completedAt: '2026-01-11T00:00:00.000Z',
        },
      })),
    });

    const refunds = await service.readRefunds();

    expect(refunds.rows).toHaveLength(100);
    expect(refunds.capped).toBe(true);
  });

  it('a full orders page caps the snapshot totals and the live gauges', async () => {
    serve({
      orders: Array.from({ length: 1000 }, (_, i) => ({
        id: `ord_${i}`,
        data: {
          createdAt: '2026-01-10T00:00:00.000Z',
          payment: { status: 'captured', capturedAmountPaise: 100 },
        },
      })),
    });

    const snapshot = await service.getDashboardSnapshot({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-31T00:00:00.000Z',
    });

    expect(snapshot.revenue.ordersCapped).toBe(true);
    expect(snapshot.counts.ordersCapped).toBe(true);
    expect(snapshot.counts.paymentsCapped).toBe(true);
  });

  it('reconciliation exposes capped payment/refund pages', async () => {
    serve({
      orders: Array.from({ length: 200 }, (_, i) => capturedPaymentDoc(`ord_${i}`)),
      refunds: Array.from({ length: 100 }, (_, i) => ({
        id: `ref_${i}`,
        data: {
          orderId: 'ord_0',
          amountPaise: 1000,
          status: 'COMPLETED',
          createdAt: '2026-01-10T00:00:00.000Z',
          completedAt: '2026-01-11T00:00:00.000Z',
        },
      })),
    });

    const result = await service.getPaymentReconciliation('2026-01-01', '2026-01-31');

    expect(result.paymentsCapped).toBe(true);
    expect(result.refundsCapped).toBe(true);
  });
});

describe('period attribution uses settlement timestamps', () => {
  it('a payment is attributed to its capture/verification time, not order creation', async () => {
    serve({
      orders: [
        {
          id: 'ord_late_capture',
          data: {
            createdAt: '2026-01-10T00:00:00.000Z',
            payment: {
              status: 'captured',
              capturedAmountPaise: 4500,
              verifiedAt: '2026-02-03T00:00:00.000Z',
            },
          },
        },
      ],
    });

    const january = await service.getPaymentReconciliation(
      '2026-01-01T00:00:00.000Z',
      '2026-01-31T23:59:59.999Z',
    );
    const february = await service.getPaymentReconciliation(
      '2026-02-01T00:00:00.000Z',
      '2026-02-28T23:59:59.999Z',
    );

    expect(january.totalPaise).toBe(0);
    expect(february.totalPaise).toBe(4500);
  });

  it('a refund is attributed to completedAt and carried through the read', async () => {
    serve({
      refunds: [
        {
          id: 'ref_1',
          data: {
            orderId: 'ord_1',
            amountPaise: 3000,
            status: 'COMPLETED',
            createdAt: '2026-01-20T00:00:00.000Z',
            completedAt: '2026-02-05T00:00:00.000Z',
          },
        },
      ],
    });

    const refunds = await service.readRefunds();
    expect(refunds.rows[0].completedAt).toBe('2026-02-05T00:00:00.000Z');

    const january = await service.getPaymentReconciliation(
      '2026-01-01T00:00:00.000Z',
      '2026-01-31T23:59:59.999Z',
    );
    const february = await service.getPaymentReconciliation(
      '2026-02-01T00:00:00.000Z',
      '2026-02-28T23:59:59.999Z',
    );

    expect(january.refundedPaise).toBe(0);
    expect(february.refundedPaise).toBe(3000);
  });
});

/**
 * Narrow subclass: no Firestore, only the reads the snapshot/series consume.
 * Base `fetchOrders` delegates to `fetchOrdersRead`, so overriding the latter
 * feeds both the snapshot and the series.
 */
class SnapshotSeriesService extends DashboardService {
  constructor(private readonly orders: any[]) {
    super();
  }
  protected async fetchOrdersRead(): Promise<{ orders: any[]; capped: boolean }> {
    return { orders: this.orders, capped: false };
  }
  protected async fetchPayments(): Promise<BoundedRead<PaymentStats>> {
    return { rows: [], available: true, capped: false };
  }
  protected async fetchRefunds(): Promise<BoundedRead<RefundStats>> {
    return { rows: [], available: true, capped: false };
  }
  protected async fetchUnmatchedWebhookCount() {
    return { count: 0, available: true, capped: false };
  }
  protected async fetchUnmatchedPetpoojaCount() {
    return { count: 0, available: true, capped: false };
  }
  async getStores() {
    return [];
  }
}

describe('revenue series agrees with the snapshot KPI', () => {  const orders = [
    {
      id: 'ord_a',
      createdAt: '2026-01-01T10:00:00.000Z',
      paymentChannel: 'razorpay',
      status: 'delivered',
      total: 1000,
      refundedTotalPaise: 20000,
    },
    {
      // 2026-01-01T19:00Z is 2026-01-02 00:30 IST: the IST bucket, not UTC's.
      id: 'ord_b',
      createdAt: '2026-01-01T19:00:00.000Z',
      paymentChannel: 'razorpay',
      status: 'delivered',
      total: 500,
    },
  ];

  it('sums the same net figure per counted order and buckets by IST day', async () => {
    const seriesService = new SnapshotSeriesService(orders);
    const params = {
      from: '2025-12-31T18:30:00.000Z', // 2026-01-01 00:00 IST
      to: '2026-01-02T18:29:59.999Z', // 2026-01-02 23:59:59 IST
    };

    const snapshot = await seriesService.getDashboardSnapshot(params);
    const series = await seriesService.getRevenueSeries({ ...params, granularity: 'day' });
    const orderSeries = await seriesService.getOrderSeries({ ...params, granularity: 'day' });

    expect(snapshot.revenue.totalRevenuePaise).toBe(130000); // (₹1000-₹200) + ₹500
    expect(series).toEqual([
      { bucket: '2026-01-01', value: 80000 },
      { bucket: '2026-01-02', value: 50000 },
    ]);
    expect(series.reduce((sum, point) => sum + point.value, 0)).toBe(
      snapshot.revenue.totalRevenuePaise,
    );
    expect(orderSeries).toEqual([
      { bucket: '2026-01-01', value: 1 },
      { bucket: '2026-01-02', value: 1 },
    ]);
  });
});

describe('order read ordering', () => {
  it('the brand-wide orders query is explicitly newest-first', async () => {
    serve({ orders: [] });

    await service.readOrders();

    expect(fake.orderBy).toHaveBeenCalledWith('createdAt', 'desc');
    const built = fake.query.mock.results[0].value as FakeQuery;
    expect(built.constraints).toContainEqual({
      kind: 'orderBy',
      field: 'createdAt',
      direction: 'desc',
    });
  });
});

/**
 * W11-R3-F13: an undated row must not be stamped with the read time. The old
 * `data.createdAt || new Date()` put it in today's bucket and inflated the 24h
 * payment count.
 */
describe('undated ledger rows are not stamped with the read time', () => {
  it('a captured payment with no recorded time keeps null timestamps and is not counted in the last 24h', async () => {
    serve({
      orders: [
        {
          id: 'ord_undated',
          data: { payment: { status: 'captured', capturedAmountPaise: 5000 } },
        },
      ],
    });

    const payments = await service.readPayments();
    expect(payments.rows).toHaveLength(1);
    expect(payments.rows[0].createdAt).toBeNull();
    expect(payments.rows[0].capturedAt).toBeNull();
    expect(payments.undatedCount).toBe(1);

    const counts = await service.getLiveCounts();
    expect(counts.paymentsCapturedLast24h).toBe(0);
    expect(counts.paymentsUndatedCount).toBe(1);
  });

  it('an undated refund keeps a null createdAt instead of "now"', async () => {
    serve({ refunds: [{ id: 'ref_1', data: { status: 'PENDING', amountPaise: 1000 } }] });

    const refunds = await service.readRefunds();
    expect(refunds.rows).toHaveLength(1);
    expect(refunds.rows[0].createdAt).toBeNull();
    expect(refunds.undatedCount).toBe(1);
  });
});

/**
 * W11-R3-F5: narrowing the payment ledger to one outlet intersects it with the
 * order-id set, so when that order read is capped the narrowed payment count is
 * a lower bound too.
 */
class CappedOrdersService extends ExposedDashboardService {
  protected async fetchOrdersRead(): Promise<{ orders: any[]; capped: boolean }> {
    return { orders: [{ id: 'ord_1' }], capped: true };
  }
  protected async fetchPayments(): Promise<BoundedRead<PaymentStats>> {
    const at = new Date().toISOString();
    return {
      rows: [
        {
          id: 'ord_1',
          orderId: 'ord_1',
          amountPaise: 100,
          currency: 'INR',
          gateway: 'RAZORPAY',
          status: 'CAPTURED',
          capturedAt: at,
          createdAt: at,
        },
      ],
      available: true,
      capped: false,
    };
  }
}

describe('store-narrowed payment cap (W11-R3-F5)', () => {
  it('inherits the orders cap when the ledger is narrowed by store', async () => {
    const counts = await new CappedOrdersService().getLiveCounts('store_1');
    expect(counts.ordersCapped).toBe(true);
    expect(counts.paymentsCapped).toBe(true);
  });

  it('does not claim a payments cap for the un-narrowed brand-wide read', async () => {
    const counts = await new CappedOrdersService().getLiveCounts();
    expect(counts.ordersCapped).toBe(true);
    expect(counts.paymentsCapped).toBe(false);
  });
});

/** W11-R3-F9: the cohort boundary is account age, not purchase behaviour. */
describe('customer recency cohorts', () => {
  const now = Date.parse('2026-12-18T12:00:00.000Z');
  const cutoff = now - NEW_CUSTOMER_WINDOW_MS;

  it('includes an account exactly seven days old and excludes one a millisecond older', () => {
    const summary = summarizeCustomerRecency(
      [
        { createdAt: new Date(cutoff).toISOString() },
        { createdAt: new Date(cutoff - 1).toISOString() },
        { createdAt: new Date(now).toISOString() },
      ],
      now,
    );
    expect(summary.newCustomers).toBe(2);
    expect(summary.returningCustomers).toBe(1);
    expect(summary.totalActive).toBe(3);
    // Every account was dated: no gap to disclose.
    expect(summary.undatedAccounts).toBeUndefined();
  });

  it('does not classify an undated account as returning', () => {
    const summary = summarizeCustomerRecency([{ createdAt: undefined }], now);
    expect(summary.newCustomers).toBe(0);
    expect(summary.returningCustomers).toBe(0);
    expect(summary.totalActive).toBe(1);
    // It is in neither cohort but still in the total: the count is disclosed.
    expect(summary.undatedAccounts).toBe(1);
  });
});

/**
 * W12-R3-F1/F2: the `users` collection mixes customers and staff, and the read
 * is bounded. Counts must cover customer accounts only, and a failed or capped
 * read must never look like an exact customer total.
 */
describe('customer directory: customer-only, bounded, never a fake zero', () => {
  const NOW = Date.parse('2026-12-18T12:00:00.000Z');
  const RANGE = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-18T00:00:00.000Z' };

  it('excludes staff roles from the read, the totals and the cohorts', async () => {
    serve({
      users: [
        { id: 'cust_1', data: { role: 'customer', createdAt: '2026-12-17T00:00:00.000Z' } },
        // Legacy customer doc: no role field at all.
        { id: 'cust_2', data: { createdAt: '2026-01-01T00:00:00.000Z' } },
        { id: 'staff_1', data: { role: 'brand_owner', createdAt: '2026-12-17T00:00:00.000Z' } },
        { id: 'staff_2', data: { role: 'branch_staff', createdAt: '2026-12-17T00:00:00.000Z' } },
        { id: 'staff_3', data: { role: 'support', createdAt: '2026-12-17T00:00:00.000Z' } },
      ],
    });

    const read = await service.readUsers();

    expect(read.available).toBe(true);
    expect(read.rows.map((row) => row.id)).toEqual(['cust_1', 'cust_2']);
    const cohorts = summarizeCustomerRecency(read.rows, NOW);
    expect(cohorts.totalActive).toBe(2);
    expect(cohorts.newCustomers).toBe(1);
    expect(cohorts.returningCustomers).toBe(1);

    // `getAnalyticsSummary` reads the wall clock for the new-customer window;
    // pin it to the fixture "now" so the expectation cannot rot with the
    // calendar (this suite failed deterministically once 2026-12-17 aged past
    // the 7-day window).
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      const summary = await service.getAnalyticsSummary(RANGE);
      expect(summary.customers).toEqual({ newCustomers: 1, returningCustomers: 1, totalActive: 2 });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('ignores staff docs even when the raw collection is summarized directly', () => {
    const cohorts = summarizeCustomerRecency(
      [
        { role: 'customer', createdAt: new Date(NOW).toISOString() },
        { role: 'developer', createdAt: new Date(NOW).toISOString() },
        { role: 'regional_manager', createdAt: new Date(NOW).toISOString() },
      ],
      NOW,
    );
    expect(cohorts.totalActive).toBe(1);
    expect(cohorts.newCustomers).toBe(1);
  });

  it('a rejected users read is unavailable, never zero customers', async () => {
    serve({ users: new Error('permission-denied') });

    const read = await service.readUsers();
    expect(read).toEqual({ rows: [], available: false, capped: false });

    const summary = await service.getAnalyticsSummary(RANGE);
    expect(summary.customersAvailable).toBe(false);
    expect(summary.customers).toEqual({ newCustomers: 0, returningCustomers: 0, totalActive: 0 });
  });

  it('a full 500-row page is capped, so customer counts are a lower bound', async () => {
    serve({
      users: Array.from({ length: 500 }, (_, index) => ({
        id: `cust_${index}`,
        data: { role: 'customer', createdAt: '2026-01-01T00:00:00.000Z' },
      })),
    });

    const read = await service.readUsers();
    expect(read.rows).toHaveLength(500);
    expect(read.capped).toBe(true);

    const summary = await service.getAnalyticsSummary(RANGE);
    expect(summary.customersAvailable).toBe(true);
    expect(summary.customersCapped).toBe(true);
    expect(summary.customers.totalActive).toBe(500);
  });
});

/** W12-R3-F5: AOV must equal the revenue card's basis, not post-fee earnings. */
describe('average order value basis', () => {
  it('divides the invoiced value before courier fee by counted orders', async () => {
    const orders = [
      {
        id: 'ord_aov',
        createdAt: '2026-01-10T10:00:00.000Z',
        paymentChannel: 'razorpay',
        status: 'delivered',
        total: 1000,
        deliveryFee: 100,
      },
    ];
    const snapshot = await new SnapshotSeriesService(orders).getDashboardSnapshot({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-31T00:00:00.000Z',
    });

    expect(snapshot.revenue.totalRevenuePaise).toBe(100000);
    expect(snapshot.revenue.orderCount).toBe(1);
    // ₹1000 invoiced; the post-courier-earnings figure would be ₹900.
    expect(snapshot.revenue.aov).toBe(100000);
  });
});
