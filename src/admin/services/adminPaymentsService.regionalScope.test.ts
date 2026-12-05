import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regional data-scope for the live payments ledger (PARTNER data-scope lane).
 *
 * `listenLiveTransactions` derives its rows from `orders`. The old unfiltered
 * subscription was denied for every non-brand role (rules are not filters),
 * so scoped callers now subscribe once per branch chunk and a branchless
 * session gets an empty ledger with no listener at all.
 */

const fake = vi.hoisted(() => {
  const db = { id: 'hermetic-fake-db' };
  return {
    db,
    collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', name })),
    where: vi.fn((field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value })),
    orderBy: vi.fn((field: string, direction: string) => ({ kind: 'orderBy', field, direction })),
    limit: vi.fn((count: number) => ({ kind: 'limit', count })),
    query: vi.fn((source: unknown, ...constraints: unknown[]) => ({ source, constraints })),
    onSnapshot: vi.fn(),
  };
});

const session = vi.hoisted(() => ({
  user: null as null | { role: string; branchIds: string[] },
}));

vi.mock('@/core/config/firebase', () => ({ db: fake.db }));
vi.mock('firebase/firestore', () => ({
  collection: fake.collection,
  where: fake.where,
  orderBy: fake.orderBy,
  limit: fake.limit,
  query: fake.query,
  onSnapshot: fake.onSnapshot,
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: { getState: () => ({ user: session.user }) },
}));

import { adminPaymentsService } from './adminPaymentsService';

type FakeConstraint = { kind: string; field?: string; op?: string; value?: unknown; count?: number };
type FakeQuery = { source: unknown; constraints: FakeConstraint[] };
type SnapshotDoc = { id: string; data: () => Record<string, unknown> };

function snapshotFor(docs: SnapshotDoc[]) {
  return {
    forEach: (callback: (doc: SnapshotDoc) => void) => {
      docs.forEach((doc) => callback(doc));
    },
  };
}

function capturedOrder(id: string, branchId: string, createdAt: string): SnapshotDoc {
  return {
    id,
    data: () => ({
      branchId,
      payment: {
        status: 'completed',
        capturedAmountPaise: 50000,
        razorpayPaymentId: 'pay_test_001',
        verifiedAt: createdAt,
      },
      createdAt,
    }),
  };
}

/** Snapshot callbacks captured per onSnapshot subscription, in call order. */
function snapshotCallbacks(): Array<(snap: unknown) => void> {
  return fake.onSnapshot.mock.calls.map((call) => call[1] as (snap: unknown) => void);
}

function subscribedQueries(): FakeQuery[] {
  return fake.onSnapshot.mock.calls.map((call) => call[0] as unknown as FakeQuery);
}

function expectAllBranchScoped(queries: FakeQuery[], expected: string[]): void {
  expect(queries.length).toBeGreaterThan(0);
  for (const q of queries) {
    const wheres = q.constraints.filter((c) => c.kind === 'where');
    expect(wheres.length).toBeGreaterThan(0);
    for (const w of wheres) {
      expect(w.field).toBe('branchId');
      expect(w.op).toBe('in');
    }
    expect(wheres.map((w) => w.value)).toContainEqual(expected);
  }
}

describe('adminPaymentsService.listenLiveTransactions regional scoping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.user = null;
    fake.onSnapshot.mockImplementation(() => () => {});
  });

  it('regional_manager: every subscription carries branchId in the assignment, never unfiltered', () => {
    session.user = { role: 'regional_manager', branchIds: ['b1', 'b2'] };
    const received: unknown[][] = [];

    adminPaymentsService.listenLiveTransactions(
      (txns) => received.push(txns),
      () => {},
      200,
    );

    const queries = subscribedQueries();
    expect(fake.onSnapshot).toHaveBeenCalledTimes(1);
    expectAllBranchScoped(queries, ['b1', 'b2']);
    // No orderBy: no (branchId, createdAt) composite index exists, newest-first
    // is restored client-side instead.
    expect(fake.orderBy).toHaveBeenCalledTimes(0);
    expect(received).toEqual([[]]);
  });

  it('regional_manager: live rows arrive through the branch-scoped subscription', () => {
    session.user = { role: 'regional_manager', branchIds: ['b1', 'b2'] };
    const received: Array<Array<{ orderId: string }>> = [];

    adminPaymentsService.listenLiveTransactions(
      (txns) => received.push(txns as Array<{ orderId: string }>),
      () => {},
      200,
    );

    snapshotCallbacks()[0](
      snapshotFor([capturedOrder('ord_b1', 'b1', '2026-01-02T00:00:00.000Z')]),
    );

    expect(received.length).toBeGreaterThanOrEqual(2);
    const latest = received[received.length - 1];
    expect(latest.map((t) => t.orderId)).toEqual(['ord_b1']);
  });

  it('regional_manager with zero branches: no listener, empty ledger (fail closed)', () => {
    session.user = { role: 'regional_manager', branchIds: [] };
    const received: unknown[][] = [];

    const unsubscribe = adminPaymentsService.listenLiveTransactions(
      (txns) => received.push(txns),
      () => {},
      200,
    );

    expect(received).toEqual([[]]);
    expect(fake.onSnapshot).toHaveBeenCalledTimes(0);
    expect(() => unsubscribe()).not.toThrow();
  });

  it('chunks past the Firestore in cap: one subscription per chunk', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `branch_${i}`);
    session.user = { role: 'branch_owner', branchIds: twelve };

    adminPaymentsService.listenLiveTransactions(
      () => {},
      () => {},
      200,
    );

    const queries = subscribedQueries();
    expect(queries).toHaveLength(2);
    expectAllBranchScoped([queries[0]], twelve.slice(0, 10));
    expectAllBranchScoped([queries[1]], twelve.slice(10));
  });

  it('brand_owner: keeps the single newest-first unfiltered subscription', () => {
    session.user = { role: 'brand_owner', branchIds: [] };

    adminPaymentsService.listenLiveTransactions(
      () => {},
      () => {},
      200,
    );

    expect(fake.onSnapshot).toHaveBeenCalledTimes(1);
    expect(fake.where).toHaveBeenCalledTimes(0);
    expect(fake.orderBy).toHaveBeenCalledWith('createdAt', 'desc');
    const [q] = subscribedQueries();
    expect(q.constraints.filter((c) => c.kind === 'where')).toHaveLength(0);
  });
});
