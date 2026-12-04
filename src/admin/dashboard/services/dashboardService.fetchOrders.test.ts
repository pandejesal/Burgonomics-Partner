import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The dashboard orders read must be a single server-side query on the root
 * `orders` collection. The old collectionGroup attempt failed with
 * FAILED_PRECONDITION (no COLLECTION_GROUP_ASC index) on every load, then a
 * fallback re-filtered a capped root page in the client.
 */

const fake = vi.hoisted(() => {
  const db = { id: 'hermetic-fake-db' };
  return {
    db,
    collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', name })),
    collectionGroup: vi.fn((_db: unknown, name: string) => ({ kind: 'group', name })),
    where: vi.fn((field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value })),
    orderBy: vi.fn((field: string, direction: string) => ({ kind: 'orderBy', field, direction })),
    limit: vi.fn((count: number) => ({ kind: 'limit', count })),
    query: vi.fn((source: unknown, ...constraints: unknown[]) => ({ source, constraints })),
    getDocs: vi.fn(),
    // dashboardService uses `instanceof Timestamp` in its timestamp normalizer.
    Timestamp: class FakeTimestamp {},
  };
});

vi.mock('@/core/config/firebase', () => ({ db: fake.db }));
vi.mock('firebase/firestore', () => ({
  collection: fake.collection,
  collectionGroup: fake.collectionGroup,
  where: fake.where,
  orderBy: fake.orderBy,
  limit: fake.limit,
  query: fake.query,
  getDocs: fake.getDocs,
  Timestamp: fake.Timestamp,
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => ({ user: null }) } }));

import { DashboardService } from './dashboardService';

type FakeDoc = { id: string; data: Record<string, unknown> };
type FakeConstraint = {
  kind: string;
  field?: string;
  op?: string;
  value?: unknown;
  count?: number;
};
type FakeQuery = { source: unknown; constraints: FakeConstraint[] };

class ExposedDashboardService extends DashboardService {
  readOrders(storeId?: string) {
    return this.fetchOrders(storeId);
  }
}

const service = new ExposedDashboardService();

function snapshotFor(docs: FakeDoc[]) {
  return {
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

/**
 * Serves a query the way the live projects do: root reads apply equality
 * filters and the cap; collectionGroup always fails with code 9 because no
 * COLLECTION_GROUP_ASC index exists on `store.id`.
 */
function serveDocuments(documents: FakeDoc[]): void {
  fake.getDocs.mockImplementation((requested: unknown) => {
    const { source, constraints } = requested as FakeQuery;
    if ((source as { kind?: string }).kind === 'group') {
      return Promise.reject(
        Object.assign(new Error('requires COLLECTION_GROUP_ASC index on store.id'), { code: 9 }),
      );
    }
    const equality = constraints.filter((constraint) => constraint.kind === 'where');
    const cap = constraints.find((constraint) => constraint.kind === 'limit');
    const matched = documents.filter((doc) =>
      equality.every((constraint) => fieldAt(doc.data, constraint.field ?? '') === constraint.value),
    );
    return Promise.resolve(snapshotFor(cap?.count === undefined ? matched : matched.slice(0, cap.count)));
  });
}

describe('DashboardService.fetchOrders', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('issues exactly one root-collection query and never uses collectionGroup', async () => {
    serveDocuments([]);

    await service.readOrders('str_001');
    expect(fake.collectionGroup).toHaveBeenCalledTimes(0);
    expect(fake.collection).toHaveBeenCalledTimes(1);
    expect(fake.collection).toHaveBeenCalledWith(fake.db, 'orders');
    expect(fake.query).toHaveBeenCalledTimes(1);
    expect(fake.getDocs).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    await service.readOrders();
    expect(fake.collectionGroup).toHaveBeenCalledTimes(0);
    expect(fake.collection).toHaveBeenCalledTimes(1);
    expect(fake.query).toHaveBeenCalledTimes(1);
    expect(fake.getDocs).toHaveBeenCalledTimes(1);
  });

  it('scopes the root read to the requested store via store.id', async () => {
    const wanted = {
      id: 'ord_str_001',
      data: { store: { id: 'str_001' }, branchId: 'branch_surat_01' },
    };
    serveDocuments([wanted, { id: 'ord_str_002', data: { store: { id: 'str_002' } } }]);

    const orders = await service.readOrders('str_001');

    expect(fake.collectionGroup).toHaveBeenCalledTimes(0);
    expect(fake.collection).toHaveBeenCalledWith(fake.db, 'orders');
    expect(fake.where).toHaveBeenCalledTimes(1);
    expect(fake.where).toHaveBeenCalledWith('store.id', '==', 'str_001');
    expect(orders).toEqual([{ id: 'ord_str_001', store: { id: 'str_001' }, branchId: 'branch_surat_01' }]);
  });

  it('returns the same empty-array shape for an empty result', async () => {
    serveDocuments([]);

    const orders = await service.readOrders('str_empty');

    expect(orders).toEqual([]);
    expect(Array.isArray(orders)).toBe(true);
    expect(fake.collectionGroup).toHaveBeenCalledTimes(0);
    expect(fake.getDocs).toHaveBeenCalledTimes(1);
  });

  it('surfaces a query failure to the caller instead of silently returning empty', async () => {
    fake.getDocs.mockRejectedValue(new Error('permission-denied'));

    await expect(service.readOrders('str_001')).rejects.toThrow('permission-denied');
    expect(fake.getDocs).toHaveBeenCalledTimes(1);
  });
});
