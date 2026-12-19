/**
 * Alias-store read contract: page bound + failure propagation.
 *
 * `fetchAliasedStoreOrders` is the ONLY path by which Delivery-shaped docs
 * (store.id, no branchId) reach a branch-scoped board. Two properties are
 * pinned here because `useOrders` depends on both:
 *  1. A caller-supplied `limit` is sent to Firestore as a server-side
 *     `limit()` constraint (polling every 30s must not re-download history).
 *  2. A failed read REJECTS — the helper never converts a denial into an
 *     empty success that callers would read as "no Delivery orders".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface FlatConstraint {
  kind?: string;
  field?: string;
  op?: string;
  value?: unknown;
  n?: number;
}

const registry = vi.hoisted(() => ({ storeIds: [] as string[] }));

vi.mock('@/utils/storeBranchRegistry', () => ({
  branchIdForDeliveryStore: () => null,
  deliveryStoreIdsForBranches: () => registry.storeIds,
}));

const h = vi.hoisted(() => ({
  queries: [] as Array<{ constraints: FlatConstraint[]; base?: { constraints?: FlatConstraint[] } }>,
  docs: [] as Array<{ id: string; data: Record<string, unknown> }>,
  failure: null as Error | null,
  getDocsCalls: 0,
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...path: string[]) => ({ kind: 'collection', path }),
  query: (base: unknown, ...constraints: FlatConstraint[]) => ({ kind: 'query', base, constraints }),
  where: (field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value }),
  limit: (n: number) => ({ kind: 'limit', n }),
  getDocs: async (q: { constraints: FlatConstraint[]; base?: { constraints?: FlatConstraint[] } }) => {
    h.getDocsCalls += 1;
    h.queries.push(q);
    if (h.failure) throw h.failure;
    const constraints = [...(q.base?.constraints ?? []), ...q.constraints];
    const storeWhere = constraints.find((c) => c.kind === 'where' && c.field === 'store.id');
    const allowed = Array.isArray(storeWhere?.value)
      ? (storeWhere!.value as string[])
      : null;
    const bound = constraints.find((c) => c.kind === 'limit')?.n;
    let docs = allowed
      ? h.docs.filter((d) => {
          const storeId = (d.data.store as { id?: unknown } | undefined)?.id;
          return typeof storeId === 'string' && allowed.includes(storeId);
        })
      : h.docs;
    if (typeof bound === 'number') docs = docs.slice(0, bound);
    return { docs: docs.map((d) => ({ id: d.id, data: () => ({ ...d.data }) })) };
  },
}));

import {
  fetchAliasedStoreOrders,
  resolveAliasStorePageLimit,
  type AliasStoreReadCapability,
} from './orderContract';

const db = {} as Parameters<typeof fetchAliasedStoreOrders>[0];

/** 'demo' is the one verified Delivery-store ↔ branch link (registry). */
const DEMO_BRANCH = ['demo'];

function flatten(q: { constraints: FlatConstraint[]; base?: { constraints?: FlatConstraint[] } }): FlatConstraint[] {
  return [...(q.base?.constraints ?? []), ...q.constraints];
}

function limitOf(q: { constraints: FlatConstraint[]; base?: { constraints?: FlatConstraint[] } }): number | null {
  const found = flatten(q).find((c) => c.kind === 'limit');
  return found ? (found.n ?? null) : null;
}

beforeEach(() => {
  h.queries.length = 0;
  h.docs = [{ id: 'alias_1', data: { store: { id: 'demo' } } }];
  h.failure = null;
  h.getDocsCalls = 0;
  registry.storeIds = ['demo'];
});

describe('resolveAliasStorePageLimit', () => {
  it('binds finite positive limits (floored)', () => {
    expect(resolveAliasStorePageLimit({ role: 'brand_owner', limit: 500 })).toBe(500);
    expect(resolveAliasStorePageLimit({ role: 'brand_owner', limit: 12.9 })).toBe(12);
  });

  it('treats absent/invalid limits as unbounded (legacy callers)', () => {
    const unbounded: Array<AliasStoreReadCapability | null | undefined> = [
      { role: 'brand_owner' },
      { role: 'brand_owner', limit: 0 },
      { role: 'brand_owner', limit: -3 },
      { role: 'brand_owner', limit: Number.NaN },
      { role: 'brand_owner', limit: Number.POSITIVE_INFINITY },
      null,
      undefined,
    ];
    for (const capability of unbounded) {
      expect(resolveAliasStorePageLimit(capability)).toBeNull();
    }
  });
});

describe('fetchAliasedStoreOrders — bound and failure contract', () => {
  it('sends the caller page bound as a server-side limit()', async () => {
    const rows = await fetchAliasedStoreOrders(db, DEMO_BRANCH, { role: 'brand_owner', limit: 7 });

    expect(rows).toEqual([{ id: 'alias_1', data: { store: { id: 'demo' } } }]);
    expect(h.getDocsCalls).toBe(1);
    expect(limitOf(h.queries[0])).toBe(7);
    expect(flatten(h.queries[0]).some((c) => c.kind === 'where' && c.field === 'store.id')).toBe(true);
  });

  it('stays unbounded when the caller passes no limit (legacy shape)', async () => {
    await fetchAliasedStoreOrders(db, DEMO_BRANCH, { role: 'brand_owner' });

    expect(h.getDocsCalls).toBe(1);
    expect(limitOf(h.queries[0])).toBeNull();
  });

  it('propagates a read denial instead of returning an empty success', async () => {
    h.failure = new Error('permission-denied: alias store read');

    await expect(
      fetchAliasedStoreOrders(db, DEMO_BRANCH, { role: 'brand_owner', limit: 500 }),
    ).rejects.toThrow(/permission-denied/);
  });

  it('refuses before querying for a role without brand-wide capability', async () => {
    const rows = await fetchAliasedStoreOrders(db, DEMO_BRANCH, { role: 'branch_staff', limit: 500 });

    expect(rows).toEqual([]);
    expect(h.getDocsCalls).toBe(0);
  });

  it('reads all 11 linked stores in in-cap chunks instead of dropping one silently', async () => {
    const ids = Array.from({ length: 11 }, (_, index) => `str_${index}`);
    registry.storeIds = ids;
    h.docs = ids.map((id) => ({ id: `alias_${id}`, data: { store: { id } } }));

    const rows = await fetchAliasedStoreOrders(db, DEMO_BRANCH, { role: 'brand_owner', limit: 500 });

    expect(rows.map((row) => row.id)).toEqual(ids.map((id) => `alias_${id}`));
    // 10 + 1: the old `.slice(0, 10)` issued one query and lost str_10.
    expect(h.getDocsCalls).toBe(2);
    const queried = h.queries.flatMap((q) => {
      const storeWhere = flatten(q).find((c) => c.kind === 'where' && c.field === 'store.id');
      return Array.isArray(storeWhere?.value) ? (storeWhere!.value as string[]) : [];
    });
    expect(queried).toEqual(ids);
  });

  it('spends a caller page bound globally across chunks, so a full page still reads as capped', async () => {
    const ids = Array.from({ length: 11 }, (_, index) => `str_${index}`);
    registry.storeIds = ids;
    h.docs = ids.map((id) => ({ id: `alias_${id}`, data: { store: { id } } }));

    const rows = await fetchAliasedStoreOrders(db, DEMO_BRANCH, { role: 'brand_owner', limit: 5 });

    // The bound is a page, not a per-chunk multiplier: exactly 5 rows come
    // back, which is what callers' pageWasCapped(rows.length) discloses.
    expect(rows).toHaveLength(5);
    expect(h.getDocsCalls).toBe(1);
  });
});
