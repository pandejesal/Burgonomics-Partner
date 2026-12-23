import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regional data-scope for the money dashboard (PARTNER data-scope lane).
 *
 * `regional_manager` is admitted to every `/admin/*` route, but Firestore
 * only allows its `orders` reads through `regionalOrderRead(branchId)` /
 * `ownsBranch` — an UNFILTERED `orders` query is denied outright (rules are
 * not filters). So for every non-brand role, `fetchOrders` / `fetchPayments`
 * must carry `where("branchId", "in", assigned)` on EVERY query, return empty
 * without querying when the caller has zero branches (fail closed), and chunk
 * past the Firestore `in` cap. Brand roles keep today's queries unchanged.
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
  user: null as null | { id?: string; role: string; branchIds: string[] },
}));

/** The live `admins/{uid}` registry — the authority for regional scope. */
const registry = vi.hoisted(() => ({
  role: 'regional_manager',
  branchIds: [] as string[],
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
import { FIRESTORE_IN_LIMIT, regionalScope } from '@/utils/branchScope';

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
  readRefunds() {
    return this.fetchRefunds();
  }
  readUnmatchedCounts() {
    return Promise.all([this.fetchUnmatchedWebhookCount(), this.fetchUnmatchedPetpoojaCount()]);
  }
  readDuplicates(windowMinutes = 60) {
    return this.getDuplicatePayments(windowMinutes);
  }
  readReconciliation(from: string, to: string) {
    return this.getPaymentReconciliation(from, to);
  }
  readScopedOrderIds(strict = false) {
    return this.scopedOrderIds(strict);
  }
}

let service: ExposedDashboardService;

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

/** Serves `orders` reads, honouring `==` and `in` equality filters plus the cap. */
function serveDocuments(documents: FakeDoc[]): void {
  fake.getDocs.mockImplementation((requested: unknown) => {
    const { constraints } = requested as FakeQuery;
    const equality = constraints.filter((c) => c.kind === 'where');
    const cap = constraints.find((c) => c.kind === 'limit');
    const matched = documents.filter((doc) =>
      equality.every((c) => {
        const actual = fieldAt(doc.data, c.field ?? '');
        if (c.op === 'in') return Array.isArray(c.value) && (c.value as unknown[]).includes(actual);
        return actual === c.value;
      }),
    );
    return Promise.resolve(snapshotFor(cap?.count === undefined ? matched : matched.slice(0, cap.count)));
  });
}

function serveStores(stores: Record<string, Record<string, unknown>>): void {
  fake.getDoc.mockImplementation((requested: unknown) => {
    const reference = requested as { kind?: string; collection?: string; id?: string };
    if (reference.kind === 'doc' && reference.collection === 'admins') {
      return Promise.resolve({
        exists: () => true,
        metadata: { fromCache: false, hasPendingWrites: false },
        data: () => ({ role: registry.role, branchIds: registry.branchIds }),
      });
    }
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

/** Every query the service built for this test. */
function builtQueries(): FakeQuery[] {
  return fake.query.mock.results.map((result) => result.value as FakeQuery);
}

/** Collection names the service queried (from `collection(db, name)`). */
function queriedCollections(): string[] {
  return fake.collection.mock.calls.map((call) => String(call[1]));
}

/** Doc reads grouped by collection (registry vs outlet link). */
function docReadsOf(collectionName: string): unknown[] {
  return fake.getDoc.mock.calls.filter(
    (call) => (call[0] as { collection?: string }).collection === collectionName,
  );
}

/** Pins the defect fix: no query without a branchId-in predicate. */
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

const asRegional = (branchIds: string[]) => {
  session.user = { id: 'admin_regional', role: 'regional_manager', branchIds };
  registry.role = 'regional_manager';
  registry.branchIds = branchIds;
};

describe('regionalScope()', () => {
  it('is brand-wide only for brand_owner/developer/support', () => {
    expect(regionalScope({ role: 'brand_owner', branchIds: [] }).global).toBe(true);
    expect(regionalScope({ role: 'developer', branchIds: [] }).global).toBe(true);
    expect(regionalScope({ role: 'support', branchIds: [] }).global).toBe(true);
  });

  it('scopes regional_manager even though isGlobalRole admits it for selection', () => {
    expect(regionalScope({ role: 'regional_manager', branchIds: ['b1', 'b2'] })).toEqual({
      global: false,
      branchIds: ['b1', 'b2'],
    });
  });

  it('scopes branch roles and denies null/unknown sessions', () => {
    expect(regionalScope({ role: 'branch_owner', branchIds: ['b1'] }).global).toBe(false);
    expect(regionalScope({ role: 'branch_staff', branchIds: ['b1'] }).global).toBe(false);
    expect(regionalScope(null)).toEqual({ global: false, branchIds: [] });
    expect(regionalScope(undefined)).toEqual({ global: false, branchIds: [] });
  });

  it('dedupes the assignment', () => {
    expect(regionalScope({ role: 'branch_staff', branchIds: ['b1', 'b1'] }).branchIds).toEqual(['b1']);
  });
});

describe('DashboardService regional scoping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.user = null;
    registry.role = 'regional_manager';
    registry.branchIds = [];
    serveDocuments([]);
    serveStores({});
    service = new ExposedDashboardService();
  });

  it('regional_manager: every fetchOrders query carries branchId in the assignment, never unfiltered', async () => {
    asRegional(['b1', 'b2']);
    serveDocuments([
      { id: 'ord_b1', data: { branchId: 'b1' } },
      { id: 'ord_b3', data: { branchId: 'b3' } },
    ]);

    const orders = await service.readOrders();

    expectAllBranchScoped(builtQueries(), ['b1', 'b2']);
    expect(orders.map((o) => o.id)).toEqual(['ord_b1']);
  });

  it('regional_manager with zero branches: no query, empty result (fail closed)', async () => {
    asRegional([]);

    const orders = await service.readOrders();

    expect(orders).toEqual([]);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    // The registry IS read (it is empty), but no outlet link and no orders.
    expect(docReadsOf('admins')).toHaveLength(1);
    expect(docReadsOf('stores')).toHaveLength(0);
  });

  it('signed-out session: no query, empty result (fail closed)', async () => {
    session.user = null;

    const orders = await service.readOrders();

    expect(orders).toEqual([]);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(fake.getDoc).toHaveBeenCalledTimes(0);
  });

  it('branch_staff is scoped to its own branch', async () => {
    session.user = { role: 'branch_staff', branchIds: ['b9'] };

    await service.readOrders();

    expectAllBranchScoped(builtQueries(), ['b9']);
  });

  it('chunks past the Firestore in cap instead of dropping branches', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `branch_${i}`);
    session.user = { role: 'branch_owner', branchIds: twelve };

    await service.readOrders();

    const queries = builtQueries();
    expect(queries).toHaveLength(2);
    expectAllBranchScoped([queries[0]], twelve.slice(0, 10));
    expectAllBranchScoped([queries[1]], twelve.slice(10));
    // Stricter than before: every chunk fits the Firestore cap AND the chunks
    // together cover the whole assignment — no branch is silently dropped.
    const chunkValues = queries.map(
      (q) => q.constraints.find((c) => c.kind === 'where')?.value as string[],
    );
    for (const chunk of chunkValues) {
      expect(chunk.length).toBeLessThanOrEqual(FIRESTORE_IN_LIMIT);
    }
    expect(chunkValues.flat()).toEqual(twelve);
  });

  it('store-filtered regional read narrows to the linked branch, with no store.id predicate', async () => {
    asRegional(['b1', 'b2']);
    // The store record's own branch link is what narrows the assigned scope.
    serveStores({ str_001: { branchId: 'b1' } });
    serveDocuments([
      { id: 'ord_b1', data: { branchId: 'b1', store: { id: 'str_001' } } },
      { id: 'ord_b2', data: { branchId: 'b2', store: { id: 'str_002' } } },
    ]);

    const orders = await service.readOrders('str_001');

    // One store record read resolves the outlet; the branch assignment still
    // governs which rows are visible (b2 is outside this outlet's read).
    expect(docReadsOf('stores')).toHaveLength(1);
    expect(docReadsOf('admins')).toHaveLength(1);
    const queries = builtQueries();
    expectAllBranchScoped(queries, ['b1', 'b2']);
    // No composite shape: at most one predicate per query (branchId in).
    for (const q of queries) {
      expect(q.constraints.filter((c) => c.kind === 'where')).toHaveLength(1);
      expect(fake.where.mock.calls.map((call) => call[0])).not.toContain('store.id');
    }
    expect(orders.map((o) => o.id)).toEqual(['ord_b1']);
  });

  it('store-filtered regional read stays whole-scope when the store has no branch link', async () => {
    asRegional(['b1', 'b2']);
    serveStores({ str_003: {} });
    serveDocuments([
      { id: 'ord_b1', data: { branchId: 'b1', store: { id: 'str_003' } } },
      { id: 'ord_b2', data: { branchId: 'b2', store: { id: 'str_004' } } },
    ]);

    const orders = await service.readOrders('str_003');
    // No link: the read cannot be narrowed, so both assigned branches stay.
    expect(orders.map((o) => o.id).sort()).toEqual(['ord_b1', 'ord_b2']);
  });

  it('brand_owner: fetchOrders keeps the unfiltered query', async () => {
    session.user = { role: 'brand_owner', branchIds: [] };

    await service.readOrders();

    expect(fake.query).toHaveBeenCalledTimes(1);
    expect(builtQueries()[0].constraints.filter((c) => c.kind === 'where')).toHaveLength(0);
  });

  it('regional_manager: every fetchPayments query is branch-scoped and out-of-scope captures are excluded', async () => {
    asRegional(['b1', 'b2']);
    serveDocuments([
      {
        id: 'ord_b1',
        data: {
          branchId: 'b1',
          payment: { status: 'completed', capturedAmountPaise: 26000 },
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      },
      {
        id: 'ord_b3',
        data: {
          branchId: 'b3',
          payment: { status: 'completed', capturedAmountPaise: 99000 },
          createdAt: '2026-01-03T00:00:00.000Z',
        },
      },
    ]);

    const payments = await service.readPayments();

    expectAllBranchScoped(builtQueries(), ['b1', 'b2']);
    expect(payments.rows.map((p) => p.orderId)).toEqual(['ord_b1']);
    expect(payments.rows[0].amountPaise).toBe(26000);
    expect(payments.available).toBe(true);
  });

  it('regional_manager with zero branches: fetchPayments issues no query and returns empty', async () => {
    asRegional([]);

    const payments = await service.readPayments();

    expect(payments).toEqual({ rows: [], available: true, capped: false });
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
  });

  it('brand_owner: fetchPayments keeps the newest-first unfiltered page', async () => {
    session.user = { role: 'brand_owner', branchIds: [] };
    serveDocuments([
      {
        id: 'ord_any',
        data: {
          branchId: 'b9',
          payment: { status: 'paid', capturedAmountPaise: 10000 },
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      },
    ]);

    const payments = await service.readPayments();

    expect(fake.where).toHaveBeenCalledTimes(0);
    expect(fake.orderBy).toHaveBeenCalledWith('createdAt', 'desc');
    expect(payments.rows.map((p) => p.orderId)).toEqual(['ord_any']);
  });
});

/**
 * `scopedOrderIds` is the allow-list the money panels intersect against. It
 * used to read `where('branchId', 'in', assigned.slice(0, 10))`: a scoped admin
 * with 11+ outlets got ids for ten of them, and the non-strict path returned
 * that truncated set as if it were the whole scope. Every assigned branch must
 * be read in <=10-value chunks, and a chunk that fills its 1000-doc page is
 * NOT proof of completeness — it must fail closed instead of being merged.
 */
describe('DashboardService scopedOrderIds branch chunking', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.user = null;
    registry.role = 'regional_manager';
    registry.branchIds = [];
    serveDocuments([]);
    serveStores({});
    service = new ExposedDashboardService();
  });

  const branchesNamed = (count: number) =>
    Array.from({ length: count }, (_, index) => `branch_${index}`);

  const whereValues = (queries: FakeQuery[]): string[][] =>
    queries.map((q) => q.constraints.find((c) => c.kind === 'where')?.value as string[]);

  it('23 branches: three <=10-value queries, every order id merged (no truncation)', async () => {
    const branches = branchesNamed(23);
    session.user = { role: 'branch_owner', branchIds: branches };
    const inScope = branches.flatMap((branchId, index) => [
      { id: `ord_${index}_a`, data: { branchId } },
      { id: `ord_${index}_b`, data: { branchId } },
    ]);
    serveDocuments([...inScope, { id: 'ord_other', data: { branchId: 'branch_other' } }]);

    const ids = await service.readScopedOrderIds();

    expect(ids).not.toBeNull();
    expect(ids!.size).toBe(inScope.length);
    for (const doc of inScope) expect(ids!.has(doc.id)).toBe(true);
    expect(ids!.has('ord_other')).toBe(false);

    const queries = builtQueries();
    expect(queries).toHaveLength(3);
    expect(whereValues(queries)).toEqual([
      branches.slice(0, 10),
      branches.slice(10, 20),
      branches.slice(20),
    ]);
    for (const chunk of whereValues(queries)) {
      expect(chunk.length).toBeLessThanOrEqual(FIRESTORE_IN_LIMIT);
    }
    for (const q of queries) {
      expect(q.constraints.find((c) => c.kind === 'limit')?.count).toBe(1000);
    }
  });

  it('dedupes repeated branch assignments before chunking', async () => {
    const branches = branchesNamed(20);
    // 21 entries, one repeat: chunking the raw list would need a third query.
    session.user = { role: 'branch_owner', branchIds: [...branches, branches[0]] };
    serveDocuments(branches.map((branchId, index) => ({ id: `ord_${index}`, data: { branchId } })));

    const ids = await service.readScopedOrderIds();

    expect(ids!.size).toBe(20);
    const queries = builtQueries();
    expect(queries).toHaveLength(2);
    expect(whereValues(queries).flat()).toEqual(branches);
  });

  it('strict: a multi-chunk scope that fits its pages resolves instead of throwing', async () => {
    const branches = branchesNamed(12);
    session.user = { role: 'branch_owner', branchIds: branches };
    serveDocuments(branches.map((branchId, index) => ({ id: `ord_${index}`, data: { branchId } })));

    const ids = await service.readScopedOrderIds(true);

    expect(ids!.size).toBe(12);
    expect(builtQueries()).toHaveLength(2);
  });

  const saturationFixture = () => {
    const branches = branchesNamed(23);
    session.user = { role: 'branch_owner', branchIds: branches };
    // The second chunk (branch_10..branch_19) serves exactly its 1000-doc page,
    // so more in-scope orders may exist behind the cap.
    const saturatedChunk = branches.slice(10, 20);
    serveDocuments([
      { id: 'ord_first', data: { branchId: branches[0] } },
      ...Array.from({ length: 1000 }, (_, index) => ({
        id: `ord_cap_${index}`,
        data: { branchId: saturatedChunk[index % saturatedChunk.length] },
      })),
    ]);
    return branches;
  };

  it('strict: a saturated chunk throws instead of merging a capped page', async () => {
    saturationFixture();

    await expect(service.readScopedOrderIds(true)).rejects.toThrow(
      'Branch order scope is incomplete',
    );
  });

  it('non-strict: a saturated chunk is reported, never returned as a complete scope', async () => {
    saturationFixture();

    await expect(service.readScopedOrderIds()).rejects.toThrow(
      'Branch order scope is incomplete',
    );
  });

  it('zero branches: resolves an empty set without querying', async () => {
    session.user = { role: 'branch_owner', branchIds: [] };

    const ids = await service.readScopedOrderIds();

    expect(ids).toBeInstanceOf(Set);
    expect(ids!.size).toBe(0);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(fake.query).toHaveBeenCalledTimes(0);
  });

  it('brand roles keep the brand-wide null scope without a query', async () => {
    session.user = { role: 'brand_owner', branchIds: ['b1', 'b2'] };

    await expect(service.readScopedOrderIds(true)).resolves.toBeNull();
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(fake.query).toHaveBeenCalledTimes(0);
  });
});

/**
 * Brand-only ledgers (client-vs-rules audit): `refunds`, `payment_discrepancies`,
 * `unmatched_payments` and `unmatched_petpooja_orders` all read through
 * `isBrandOwner()` (brand_owner/developer). A regional dashboard mounts the same
 * widgets, and the dashboard calls these helpers unconditionally — so a scoped
 * session must get the honest empty shape with NO query, while brand roles keep
 * today's query.
 */
describe('DashboardService brand-only ledger gates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.user = null;
    registry.role = 'regional_manager';
    registry.branchIds = [];
    serveDocuments([]);
    serveStores({});
    service = new ExposedDashboardService();
  });

  it('regional_manager: fetchRefunds issues no query and returns an empty ledger', async () => {
    asRegional(['b1']);

    const refunds = await service.readRefunds();

    expect(refunds.rows).toEqual([]);
    // Brand-only ledger: unreadable for this role is unavailable, not ₹0.
    expect(refunds.available).toBe(false);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(queriedCollections()).not.toContain('refunds');
  });

  it('regional_manager: unmatched backlog gauges are unavailable without reading brand-only parking', async () => {
    asRegional(['b1']);

    const counts = await service.readUnmatchedCounts();

    expect(counts).toEqual([
      { count: 0, available: false, capped: false },
      { count: 0, available: false, capped: false },
    ]);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(queriedCollections()).not.toContain('unmatched_payments');
    expect(queriedCollections()).not.toContain('unmatched_petpooja_orders');
  });

  it('regional_manager: duplicate detection issues no query and reports no duplicates', async () => {
    asRegional(['b1']);

    const duplicates = await service.readDuplicates(60);

    expect(duplicates.rows).toEqual([]);
    expect(duplicates.available).toBe(false);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(queriedCollections()).not.toContain('payment_discrepancies');
  });

  it('regional_manager: reconciliation is unavailable, never "clear", and reads no discrepancy queue', async () => {
    asRegional([]);

    const result = await service.readReconciliation('2026-01-01', '2026-01-31');

    expect(result.reconciliationStatus).toBe('unavailable');
    expect(result.discrepancies).toEqual([]);
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
    expect(queriedCollections()).not.toContain('payment_discrepancies');
  });

  it('support is not brand: the brand-only helpers stay fail-closed', async () => {
    // support is a staff role (isStaff) but not isBrandOwner(), so the ledger
    // rules deny it exactly like regional_manager.
    session.user = { role: 'support', branchIds: [] };

    await expect(service.readRefunds()).resolves.toMatchObject({ rows: [], available: false });
    await expect(service.readDuplicates(60)).resolves.toMatchObject({ rows: [], available: false });
    expect(fake.getDocs).toHaveBeenCalledTimes(0);
  });

  it('brand_owner: fetchRefunds keeps the refunds query', async () => {
    session.user = { role: 'brand_owner', branchIds: [] };
    serveDocuments([
      {
        id: 'ref_1',
        data: { orderId: 'ord_1', amountPaise: 5000, status: 'COMPLETED', createdAt: '2026-01-02' },
      },
    ]);

    const refunds = await service.readRefunds();

    expect(queriedCollections()).toContain('refunds');
    expect(refunds.rows.map((r) => r.id)).toEqual(['ref_1']);
  });

  it('brand_owner: duplicate detection keeps the discrepancy query', async () => {
    session.user = { role: 'brand_owner', branchIds: [] };
    serveDocuments([
      {
        id: 'disc_1',
        data: {
          orderId: 'ord_1',
          reason: 'SECOND_CAPTURE_MISMATCH',
          status: 'needs_review',
          razorpayPaymentId: 'pay_2',
          recordedPaymentId: 'pay_1',
          createdAt: new Date().toISOString(),
        },
      },
    ]);

    const duplicates = await service.readDuplicates(60);

    expect(queriedCollections()).toContain('payment_discrepancies');
    expect(duplicates.rows).toEqual([{ orderId: 'ord_1', count: 2 }]);
  });

  it('brand_owner: unmatched backlog gauges still read the parking collections', async () => {
    session.user = { role: 'brand_owner', branchIds: [] };
    serveDocuments([{ id: 'u1', data: {} }, { id: 'u2', data: {} }]);

    const counts = await service.readUnmatchedCounts();

    expect(counts.map((c) => c.count)).toEqual([2, 2]);
    expect(counts.every((c) => c.available)).toBe(true);
    expect(queriedCollections()).toContain('unmatched_payments');
    expect(queriedCollections()).toContain('unmatched_petpooja_orders');
  });
});
