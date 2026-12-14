import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * PARTNER dashboard registry lane.
 *
 * A regional manager's branch scope lives in `admins/{uid}`, NOT in the
 * login-time auth session. Every imperative dashboard read must resolve that
 * doc afresh: a relink or demotion between two calls must change the very next
 * query, and a cached/pending/empty registry must issue no query at all.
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
  user: null as null | { id: string; role: string; branchIds: string[] },
  registry: null as null | { role: string; branchIds: string[] },
  registryMeta: { fromCache: false, hasPendingWrites: false },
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

import { DashboardService } from './dashboardService';

type FakeDoc = { id: string; data: Record<string, unknown> };
type FakeConstraint = { kind: string; field?: string; op?: string; value?: unknown; count?: number };
type FakeQuery = { source: unknown; constraints: FakeConstraint[] };

class ExposedDashboardService extends DashboardService {
  readOrders(storeId?: string) {
    return this.fetchOrders(storeId);
  }
  readPayments() {
    return this.fetchPayments();
  }
}

function snapshotFor(docs: FakeDoc[]) {
  return {
    size: docs.length,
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

function serveOrders(documents: FakeDoc[]): void {
  fake.getDocs.mockImplementation((requested: unknown) => {
    const { constraints } = requested as FakeQuery;
    const equality = constraints.filter((constraint) => constraint.kind === 'where');
    const cap = constraints.find((constraint) => constraint.kind === 'limit');
    const matched = documents.filter((doc) =>
      equality.every((constraint) => {
        const actual = fieldAt(doc.data, constraint.field ?? '');
        if (constraint.op === 'in') {
          return Array.isArray(constraint.value) && (constraint.value as unknown[]).includes(actual);
        }
        return actual === constraint.value;
      }),
    );
    return Promise.resolve(snapshotFor(cap?.count === undefined ? matched : matched.slice(0, cap.count)));
  });
}

/** `admins/{uid}` is the only registry read; other doc reads are unexpected. */
function serveRegistry(): void {
  fake.getDoc.mockImplementation((requested: unknown) => {
    const reference = requested as { kind?: string; collection?: string; id?: string };
    if (reference.kind !== 'doc' || reference.collection !== 'admins') {
      return Promise.reject(new Error(`unexpected getDoc on ${String(reference.collection)}`));
    }
    expect(reference.id).toBe(session.user?.id);
    return Promise.resolve({
      exists: () => session.registry !== null,
      metadata: session.registryMeta,
      data: () => session.registry,
    });
  });
}

function scopesInQueries(): unknown[][] {
  return fake.where.mock.calls
    .filter((call) => call[0] === 'branchId' && call[1] === 'in')
    .map((call) => call[2] as unknown[]);
}

let service: ExposedDashboardService;

beforeEach(() => {
  vi.clearAllMocks();
  session.user = { id: 'admin_live', role: 'regional_manager', branchIds: ['stale_session'] };
  session.registry = { role: 'regional_manager', branchIds: ['branch_live'] };
  session.registryMeta = { fromCache: false, hasPendingWrites: false };
  serveOrders([]);
  serveRegistry();
  service = new ExposedDashboardService();
});

describe('DashboardService live admin registry scope', () => {
  it('honours a registry relink between calls for both orders and payments', async () => {
    serveOrders([
      { id: 'ord_b1', data: { branchId: 'branch_live', createdAt: '2026-01-01', payment: { status: 'captured', capturedAmountPaise: 10000 } } },
      { id: 'ord_b2', data: { branchId: 'branch_new', createdAt: '2026-01-02', payment: { status: 'captured', capturedAmountPaise: 20000 } } },
    ]);

    const first = await service.readOrders();
    expect(first.map((order) => order.id)).toEqual(['ord_b1']);
    expect(scopesInQueries()).toEqual([['branch_live']]);

    session.registry = { role: 'regional_manager', branchIds: ['branch_new'] };
    const second = await service.readOrders();
    expect(second.map((order) => order.id)).toEqual(['ord_b2']);
    expect(scopesInQueries()).toEqual([['branch_live'], ['branch_new']]);

    const payments = await service.readPayments();
    expect(payments.rows.map((payment) => payment.orderId)).toEqual(['ord_b2']);
    expect(scopesInQueries().slice(-1)).toEqual([['branch_new']]);
    expect(scopesInQueries().flat()).not.toContain('stale_session');
  });

  it('ignores the login-time session assignment for a regional manager', async () => {
    await service.readOrders();

    expect(fake.doc).toHaveBeenCalledWith(fake.db, 'admins', 'admin_live');
    expect(scopesInQueries()).toEqual([['branch_live']]);
    expect(scopesInQueries().flat()).not.toContain('stale_session');
  });

  it('treats a demotion in the registry as an empty scope with no query', async () => {
    session.registry = { role: 'branch_owner', branchIds: ['branch_live'] };

    expect(await service.readOrders()).toEqual([]);
    expect((await service.readPayments()).rows).toEqual([]);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
  });

  it('rejects cached and pending registry snapshots instead of querying them', async () => {
    session.registryMeta = { fromCache: true, hasPendingWrites: false };
    expect(await service.readOrders()).toEqual([]);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);

    session.registryMeta = { fromCache: false, hasPendingWrites: true };
    expect((await service.readPayments()).rows).toEqual([]);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
  });

  it('empty registry -> zero queries and honest empty results', async () => {
    session.registry = { role: 'regional_manager', branchIds: [] };

    expect(await service.readOrders()).toEqual([]);
    expect((await service.readPayments()).rows).toEqual([]);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
  });

  it('brand path is unchanged: no registry read and unfiltered queries', async () => {
    session.user = { id: 'brand_root', role: 'brand_owner', branchIds: [] };

    await service.readOrders();
    await service.readPayments();

    expect(fake.getDoc).toHaveBeenCalledTimes(0);
    expect(fake.where).toHaveBeenCalledTimes(0);
    expect(fake.orderBy).toHaveBeenCalledWith('createdAt', 'desc');
  });
});
