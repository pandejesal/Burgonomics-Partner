import { describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  db: { id: 'hermetic-fake-db' },
  collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', name })),
  doc: vi.fn((_db: unknown, collectionName: string, id: string) => ({ kind: 'doc', collection: collectionName, id })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value })),
  orderBy: vi.fn((field: string, direction: string) => ({ kind: 'orderBy', field, direction })),
  limit: vi.fn((count: number) => ({ kind: 'limit', count })),
  query: vi.fn((source: unknown, ...constraints: unknown[]) => ({ source, constraints })),
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  Timestamp: class FakeTimestamp {},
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
  useAuthStore: { getState: () => ({ user: { id: 'admin_1', role: 'brand_owner', branchIds: [] } }) },
}));

import { DashboardService } from './dashboardService';
import type { BoundedRead, PaymentStats, RefundStats } from '../types';

class TestService extends DashboardService {
  constructor(
    private readonly payments: PaymentStats[],
    private readonly refunds: RefundStats[],
  ) {
    super();
  }
  protected canReadBrandOnly(): boolean {
    return false;
  }
  protected async fetchPayments(): Promise<BoundedRead<PaymentStats>> {
    return { rows: this.payments, available: true, capped: false };
  }
  protected async fetchRefunds(): Promise<BoundedRead<RefundStats>> {
    return { rows: this.refunds, available: true, capped: false };
  }
}

const payment: PaymentStats = {
  id: 'pay_1', orderId: 'ord_1', amountPaise: 100000, currency: 'INR', gateway: 'RAZORPAY',
  status: 'CAPTURED', createdAt: '2026-01-02T00:00:00.000Z',
};
const refund = (id: string, status: RefundStats['status'], amountPaise: number): RefundStats => ({
  id, paymentId: 'pay_1', amountPaise, status, createdAt: '2026-01-03T00:00:00.000Z',
});

describe('getPaymentReconciliation refundedPaise (regression)', () => {
  it('counts only COMPLETED refunds, excluding PENDING and FAILED', async () => {
    const service = new TestService([payment], [
      refund('r_completed', 'COMPLETED', 30000),
      refund('r_pending', 'PENDING', 20000),
      refund('r_failed', 'FAILED', 50000),
      { ...refund('r_out_of_range', 'COMPLETED', 9999), createdAt: '2026-02-01T00:00:00.000Z' },
    ]);

    const result = await service.getPaymentReconciliation('2026-01-01', '2026-01-31');

    expect(result.refundedPaise).toBe(30000);
    expect(result.totalPaise).toBe(100000);
  });
});
