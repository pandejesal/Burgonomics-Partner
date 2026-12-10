import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The dashboard orders read must be a single server-side query on the root
 * `orders` collection. The old collectionGroup attempt failed with
 * FAILED_PRECONDITION (no COLLECTION_GROUP_ASC index) on every load, then a
 * fallback re-filtered a capped root page in the client.
 *
 * Residual gap this file now pins: an outlet's orders are booked against the
 * linked branch (`stores/{storeId}.partnerBranchId`, legacy `branchId`), and
 * historical/imported orders carry only `branchId` with no nested `store` map.
 * Scoping such an outlet on `store.id` silently dropped those orders, so the
 * read resolves the store -> branch link first (one memoised read) and queries
 * `branchId`, keeping `store.id` only for outlets with no link at all.
 */

const fake = vi.hoisted(() => {
  const db = { id: 'hermetic-fake-db' };
  return {
    db,
    collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', name })),
    collectionGroup: vi.fn((_db: unknown, name: string) => ({ kind: 'group', name })),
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
    // dashboardService uses `instanceof Timestamp` in its timestamp normalizer.
    Timestamp: class FakeTimestamp {},
  };
});

const api = vi.hoisted(() => ({
  getStoreLink: vi.fn(),
}));

vi.mock('@/core/config/firebase', () => ({ db: fake.db }));
vi.mock('@/config/firebase', () => ({ db: fake.db, auth: { currentUser: null }, getAppCheckToken: async () => null }));
vi.mock('@/services/partnerFunctionsApi', () => ({ partnerFunctionsApi: api }));
vi.mock('firebase/firestore', () => ({
  collection: fake.collection,
  collectionGroup: fake.collectionGroup,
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
  // Brand-wide reader: the unfiltered + outlet-union paths below are the
  // brand behaviour. Scoped roles never reach them (regionalScope fail-closed
  // + branchId-in chunks, pinned in dashboardService.regionalScope.test.ts).
  useAuthStore: { getState: () => ({ user: { role: 'brand_owner', branchIds: [] } }) },
}));

import { DashboardService } from './dashboardService';
import { clearStoreLinkCache } from '@/utils/branchScope';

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

let service: ExposedDashboardService;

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

/**
 * Serves `stores/{id}` reads. An id absent from the map behaves like a missing
 * document, which is the "outlet has no branch link" case.
 */
function serveStores(stores: Record<string, Record<string, unknown>>): void {
  api.getStoreLink.mockImplementation(async (storeId: string) => {
    const data = stores[storeId];
    if (!data || typeof data.partnerBranchId !== 'string' || !data.partnerBranchId) return null;
    return { storeId, branchId: data.partnerBranchId, restId: null };
  });
  fake.getDoc.mockImplementation((requested: unknown) => {
    const reference = requested as { kind?: string; collection?: string; id?: string };
    if (reference.kind !== 'doc' || reference.collection !== 'stores') {
      return Promise.reject(new Error(`unexpected getDoc on ${String(reference.collection)}`));
    }
    const data = stores[reference.id ?? ''];
    return Promise.resolve({
      exists: () => data !== undefined,
      data: () => data ?? {},
    });
  });
}

function whereFields(): unknown[] {
  return fake.where.mock.calls.map((call) => call[0]);
}

describe('DashboardService.fetchOrders', () => {
  beforeEach(() => {
    clearStoreLinkCache();
    vi.clearAllMocks();
    serveDocuments([]);
    serveStores({});
    service = new ExposedDashboardService();
  });

  it('issues exactly one root-collection query and never uses collectionGroup', async () => {
    await service.readOrders();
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

  it('queries the linked branch and keeps branchId-only orders that store.id missed', async () => {
    serveStores({ str_surat: { name: 'Surat Adajan', partnerBranchId: 'branch_surat_01' } });
    serveDocuments([
      // Historical order: carries only the branch reference. store.id misses it.
      { id: 'ord_branch_only', data: { branchId: 'branch_surat_01' } },
      // Delivery-shaped order: carries only the nested store map. A pure
      // branchId scope would silently drop it — the read must not narrow.
      { id: 'ord_store_only', data: { store: { id: 'str_surat' } } },
      // Both keys present: one order, counted once.
      { id: 'ord_both_keys', data: { branchId: 'branch_surat_01', store: { id: 'str_surat' } } },
      // A different outlet's order must never leak into this scope.
      { id: 'ord_other_branch', data: { branchId: 'branch_ahd_01', store: { id: 'str_ahd' } } },
    ]);

    const orders = await service.readOrders('str_surat');

    expect(api.getStoreLink).toHaveBeenCalledWith('str_surat');
    expect(fake.getDoc).not.toHaveBeenCalled();
    expect(fake.where).toHaveBeenCalledTimes(2);
    expect(fake.where).toHaveBeenCalledWith('branchId', '==', 'branch_surat_01');
    expect(fake.where).toHaveBeenCalledWith('store.id', '==', 'str_surat');
    expect(orders.map((order) => order.id).sort()).toEqual([
      'ord_both_keys',
      'ord_branch_only',
      'ord_store_only',
    ]);
  });

  it('prefers server link over a conflicting legacy branchId', async () => {
    serveStores({
      str_split_era: { partnerBranchId: 'branch_new', branchId: 'branch_legacy' },
    });
    serveDocuments([
      { id: 'ord_legacy_branch', data: { branchId: 'branch_legacy' } },
      { id: 'ord_new_branch', data: { branchId: 'branch_new' } },
    ]);

    const orders = await service.readOrders('str_split_era');

    expect(fake.where).toHaveBeenCalledWith('branchId', '==', 'branch_new');
    // The store's legacy field is never promoted to the order scope.
    expect(fake.where.mock.calls.some((call) => call[2] === 'branch_legacy')).toBe(false);
    expect(orders.map((order) => order.id)).toEqual(['ord_new_branch']);
  });

  it('falls back to store.id when the store has no branch link', async () => {
    serveStores({ str_unlinked: { name: 'Storefront only' } });
    serveDocuments([
      { id: 'ord_unlinked', data: { store: { id: 'str_unlinked' } } },
      { id: 'ord_other', data: { store: { id: 'str_other' } } },
    ]);

    const unlinked = await service.readOrders('str_unlinked');

    expect(fake.where).toHaveBeenCalledTimes(1);
    expect(fake.where).toHaveBeenCalledWith('store.id', '==', 'str_unlinked');
    expect(whereFields()).not.toContain('branchId');
    expect(unlinked.map((order) => order.id)).toEqual(['ord_unlinked']);
  });

  it('treats empty-string link markers as no link, not as a branch named ""', async () => {
    serveStores({ str_legacy_empty: { partnerBranchId: '', branchId: '' } });
    serveDocuments([
      { id: 'ord_empty_links', data: { store: { id: 'str_legacy_empty' } } },
    ]);

    const emptyLinks = await service.readOrders('str_legacy_empty');

    expect(fake.where).toHaveBeenCalledTimes(1);
    expect(fake.where).toHaveBeenCalledWith('store.id', '==', 'str_legacy_empty');
    expect(whereFields()).not.toContain('branchId');
    expect(emptyLinks.map((order) => order.id)).toEqual(['ord_empty_links']);
  });

  it('reads the store link once across repeated fetchOrders calls on one instance', async () => {
    serveStores({ str_surat: { partnerBranchId: 'branch_surat_01' } });
    serveDocuments([{ id: 'ord_branch_only', data: { branchId: 'branch_surat_01' } }]);

    await service.readOrders('str_surat');
    await service.readOrders('str_surat');

    expect(api.getStoreLink).toHaveBeenCalledTimes(1);
    expect(fake.getDocs).toHaveBeenCalledTimes(4);
    expect(fake.where).toHaveBeenCalledTimes(4);
    expect(fake.where.mock.calls.map((call) => call[0])).toEqual([
      'branchId',
      'store.id',
      'branchId',
      'store.id',
    ]);
  });

  it('does not read the store or filter when the scope is "all" or absent', async () => {
    serveStores({ all: { partnerBranchId: 'branch_all_trap' } });

    const allOrders = await service.readOrders('all');
    const unscopedOrders = await service.readOrders();

    expect(fake.getDoc).toHaveBeenCalledTimes(0);
    expect(fake.where).toHaveBeenCalledTimes(0);
    expect(fake.getDocs).toHaveBeenCalledTimes(2);
    expect(allOrders).toEqual([]);
    expect(unscopedOrders).toEqual([]);
  });

  it('rejects when the store link read fails instead of showing an empty dashboard', async () => {
    api.getStoreLink.mockRejectedValue(new Error('stores/permission-denied'));

    await expect(service.readOrders('str_surat')).rejects.toThrow('stores/permission-denied');
    // The orders read never ran: a failed scope is not "no orders".
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
  });
});
