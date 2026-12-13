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
    doc: vi.fn((_db: unknown, collectionName: string, id: string) => ({
      kind: 'doc',
      collection: collectionName,
      id,
    })),
    where: vi.fn((field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value })),
    orderBy: vi.fn((field: string, direction: string) => ({ kind: 'orderBy', field, direction })),
    limit: vi.fn((count: number) => ({ kind: 'limit', count })),
    query: vi.fn((source: unknown, ...constraints: unknown[]) => ({ source, constraints })),
    onSnapshot: vi.fn(),
  };
});

const session = vi.hoisted(() => ({
  user: null as null | { id?: string; role: string; branchIds: string[] },
}));

/** The live `admins/{uid}` authority used by the registry-driven listener. */
const registry = vi.hoisted(() => ({ role: 'regional_manager', branchIds: [] as string[] }));

vi.mock('@/core/config/firebase', () => ({ db: fake.db }));
vi.mock('firebase/firestore', () => ({
  collection: fake.collection,
  doc: fake.doc,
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

function snapshotFor(docs: SnapshotDoc[], size = docs.length) {
  return {
    size,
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

/** Emit a server-confirmed registry snapshot synchronously on subscription. */
function routeSnapshots() {
  fake.onSnapshot.mockImplementation((target: unknown, ...rest: unknown[]) => {
    const reference = target as { kind?: string; collection?: string };
    if (reference.kind === 'doc' && reference.collection === 'admins') {
      const callback = rest.find((entry) => typeof entry === 'function') as (snap: unknown) => void;
      callback({
        exists: () => true,
        metadata: { fromCache: false, hasPendingWrites: false },
        data: () => ({ role: registry.role, branchIds: registry.branchIds }),
      });
      return () => {};
    }
    return () => {};
  });
}

/** Order snapshot callbacks only (the registry doc callback is not a ledger). */
function snapshotCallbacks(): Array<(snap: unknown) => void> {
  return fake.onSnapshot.mock.calls
    .filter((call) => (call[0] as { kind?: string }).kind !== 'doc')
    .map((call) => call[1] as (snap: unknown) => void);
}

function subscribedQueries(): FakeQuery[] {
  return fake.onSnapshot.mock.calls
    .filter((call) => (call[0] as { kind?: string }).kind !== 'doc')
    .map((call) => call[0] as unknown as FakeQuery);
}

const asRegional = (branchIds: string[]) => {
  session.user = { id: 'admin_regional', role: 'regional_manager', branchIds };
  registry.role = 'regional_manager';
  registry.branchIds = branchIds;
};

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
    registry.role = 'regional_manager';
    registry.branchIds = [];
    routeSnapshots();
  });

  it('regional_manager: every subscription carries branchId in the assignment, never unfiltered', () => {
    asRegional(['b1', 'b2']);
    const received: unknown[][] = [];

    adminPaymentsService.listenLiveTransactions(
      (txns) => received.push(txns),
      () => {},
      200,
    );

    const queries = subscribedQueries();
    // One registry subscription + one branch-scoped orders subscription.
    expect(fake.onSnapshot).toHaveBeenCalledTimes(2);
    expect(fake.doc).toHaveBeenCalledWith(fake.db, 'admins', 'admin_regional');
    expectAllBranchScoped(queries, ['b1', 'b2']);
    // Recency BEFORE the cap: orderBy(createdAt desc) must precede limit(),
    // served by the (branchId ASC, createdAt DESC) composite index — otherwise
    // limit() can return arbitrary older orders and drop the newest money.
    expect(fake.orderBy).toHaveBeenCalledWith('createdAt', 'desc');
    for (const q of queries) {
      const kinds = q.constraints.map((c) => c.kind);
      expect(kinds.indexOf('orderBy')).toBeGreaterThan(kinds.indexOf('where'));
      expect(kinds.indexOf('orderBy')).toBeLessThan(kinds.indexOf('limit'));
      const order = q.constraints.find((c) => c.kind === 'orderBy');
      expect(order).toMatchObject({ field: 'createdAt', direction: 'desc' });
      const lim = q.constraints.find((c) => c.kind === 'limit');
      expect(lim?.count).toBe(200);
    }
    expect(received).toEqual([[]]);
  });

  it('regional_manager: live rows arrive through the branch-scoped subscription', () => {
    asRegional(['b1', 'b2']);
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
    asRegional([]);
    const received: unknown[][] = [];

    const unsubscribe = adminPaymentsService.listenLiveTransactions(
      (txns) => received.push(txns),
      () => {},
      200,
    );

    expect(received).toEqual([[]]);
    // The registry is subscribed, but no `orders` listener is opened.
    expect(subscribedQueries()).toHaveLength(0);
    expect(fake.onSnapshot).toHaveBeenCalledTimes(1);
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
    for (const q of queries) {
      const kinds = q.constraints.map((c) => c.kind);
      expect(kinds.indexOf('orderBy')).toBeLessThan(kinds.indexOf('limit'));
    }
  });

  it('capped chunk: coverage says the cap was reached and older orders may be missing', () => {
    asRegional(['b1', 'b2']);
    const updates: Array<{ rows: Array<{ orderId: string }>; capped: boolean; statement: string }> = [];

    adminPaymentsService.listenLiveTransactions(
      (txns, coverage) =>
        updates.push({
          rows: txns as Array<{ orderId: string }>,
          capped: coverage.capped,
          statement: coverage.statement,
        }),
      () => {},
      2,
    );

    // Raw snapshot hits the per-chunk cap (size === limitCount).
    snapshotCallbacks()[0](
      snapshotFor(
        [
          capturedOrder('ord_new', 'b1', '2026-01-03T00:00:00.000Z'),
          capturedOrder('ord_old', 'b1', '2026-01-01T00:00:00.000Z'),
        ],
        2,
      ),
    );

    const last = updates[updates.length - 1];
    expect(last.rows.map((t) => t.orderId)).toEqual(['ord_new', 'ord_old']);
    expect(last.capped).toBe(true);
    expect(last.statement).toMatch(/Read cap reached/);
    expect(last.statement).toMatch(/older orders in that chunk were not loaded/);
    expect(last.statement).not.toMatch(/Derived from up to the 2 most recent/);
  });

  it('uncapped chunk: coverage stays on the bounded newest-loaded wording', () => {
    asRegional(['b1']);
    const updates: Array<{ capped: boolean; statement: string }> = [];

    adminPaymentsService.listenLiveTransactions(
      (_txns, coverage) => updates.push({ capped: coverage.capped, statement: coverage.statement }),
      () => {},
      200,
    );

    snapshotCallbacks()[0](
      snapshotFor([capturedOrder('ord_b1', 'b1', '2026-01-02T00:00:00.000Z')]),
    );

    const last = updates[updates.length - 1];
    expect(last.capped).toBe(false);
    expect(last.statement).toMatch(/most recent orders loaded/);
    expect(last.statement).not.toMatch(/Read cap reached/);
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
