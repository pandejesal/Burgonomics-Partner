// @vitest-environment jsdom
/**
 * useOrders — alias-store degradation contract.
 *
 * A brand user scoped to a linked outlet receives Delivery-shaped orders
 * ONLY through the alias-store read. When that read failed, the hook used
 * to `console.warn` and return success — the board silently lost every
 * Delivery ticket. These tests drive the REAL hook (Firestore faked at the
 * module boundary, dispatched on the `where` field) and pin:
 *  - failure => direct rows still shown, `aliasStoreDegraded` + error set,
 *    and the disclosure notice names the missing Delivery orders;
 *  - success => alias rows merged, not degraded;
 *  - the alias read carries the same OPEN_ORDER_PAGE_SIZE limit as the
 *    direct read, and a full alias page sets `windowCapped`.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface StoredDoc {
  id: string;
  data: Record<string, unknown>;
}

interface Constraint {
  kind: 'where' | 'orderBy' | 'limit';
  field?: string;
  op?: string;
  value?: unknown;
  direction?: string;
  n?: number;
}

const h = vi.hoisted(() => ({
  aliasMode: 'ok' as 'ok' | 'fail',
  directDocs: [] as StoredDoc[],
  aliasDocs: [] as StoredDoc[],
  queries: [] as Constraint[][],
}));

function flattenConstraints(q: { constraints?: Constraint[]; base?: unknown }): Constraint[] {
  const out: Constraint[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const rec = node as { constraints?: Constraint[]; base?: unknown };
    if (Array.isArray(rec.constraints)) out.push(...rec.constraints);
    if (rec.base) walk(rec.base);
  };
  walk(q);
  return out;
}

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...path: string[]) => ({ kind: 'collection', path }),
  doc: (_db: unknown, ...path: string[]) => ({ kind: 'doc', path }),
  query: (base: unknown, ...constraints: Constraint[]) => ({ kind: 'query', base, constraints }),
  where: (field: string, op: string, value: unknown) =>
    ({ kind: 'where', field, op, value }) satisfies Constraint,
  orderBy: (field: string, direction: string) =>
    ({ kind: 'orderBy', field, direction }) satisfies Constraint,
  limit: (n: number) => ({ kind: 'limit', n }) satisfies Constraint,
  onSnapshot: () => () => {},
  Timestamp: {
    now: () => ({ toMillis: () => Date.now() }),
    fromMillis: (ms: number) => ({ toMillis: () => ms }),
  },
  getDocs: async (q: unknown) => {
    const constraints = flattenConstraints(q as { constraints?: Constraint[]; base?: unknown });
    h.queries.push(constraints);
    const limitConstraint = constraints.find((c) => c.kind === 'limit');
    const cap = typeof limitConstraint?.n === 'number' ? limitConstraint.n : Number.POSITIVE_INFINITY;
    const isAlias = constraints.some((c) => c.kind === 'where' && c.field === 'store.id');
    if (isAlias) {
      if (h.aliasMode === 'fail') throw new Error('permission-denied: alias store read');
      return { docs: h.aliasDocs.slice(0, cap).map((d) => ({ id: d.id, data: () => ({ ...d.data }) })) };
    }
    return { docs: h.directDocs.slice(0, cap).map((d) => ({ id: d.id, data: () => ({ ...d.data }) })) };
  },
}));

vi.mock('@/config/firebase', () => ({ db: { __mockDb: true } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'brand_1', role: 'brand_owner', branchIds: [], name: 'Brand Owner' },
  }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedCity: 'all', selectedBranchId: 'demo' }),
}));

import {
  aliasStoreDegradedNotice,
  describeAliasStoreFailure,
  useOrders,
} from '@/hooks/useOrders';
import { OPEN_ORDER_PAGE_SIZE } from '@/utils/orderWindow';

type HookResult = ReturnType<typeof useOrders>;

let latest: HookResult | null = null;

function Harness() {
  latest = useOrders();
  return null;
}

function directDoc(): StoredDoc {
  return {
    id: 'direct_1',
    data: {
      branchId: 'demo',
      branchName: 'Demo Outlet',
      customerName: 'Direct Customer',
      customerPhone: '+919999999999',
      status: 'pending',
      orderType: 'takeaway',
      items: [],
      subtotal: 100,
      tax: 0,
      total: 100,
      createdAt: '2026-09-04T11:00:00.000Z',
    },
  };
}

function aliasDoc(id: string): StoredDoc {
  return {
    id,
    data: {
      store: { id: 'demo', name: 'Demo Outlet' },
      status: { code: 'PLACED' },
      fulfillment: 'delivery',
      items: [{ productId: 'prd_1', name: 'Hero Burger', quantity: 1, unitPrice: 99 }],
      totals: { subtotal: 99, taxes: 5, deliveryFee: 0, grandTotal: 104 },
      address: { contactName: 'Aarav', contactPhone: '+919999999999' },
      placedAt: '2026-09-04T10:00:00.000Z',
    },
  };
}

describe('useOrders — alias-store read failure is degraded, never silent', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((notify) => act(notify));
    h.aliasMode = 'ok';
    h.directDocs = [directDoc()];
    h.aliasDocs = [aliasDoc('alias_1')];
    h.queries = [];
    latest = null;
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;
    client.clear();
    latest = null;
    notifyManager.setNotifyFunction((notify) => notify());
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  });

  async function renderAndSettle() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await act(async () => {
        await Promise.resolve();
      });
      if (latest && !latest.isLoading && latest.dataUpdatedAt > 0) return;
    }
    throw new Error('useOrders never settled');
  }

  function aliasQueryConstraints(): Constraint[] {
    const found = h.queries.find((cs) => cs.some((c) => c.kind === 'where' && c.field === 'store.id'));
    if (!found) throw new Error('alias query was never issued');
    return found;
  }

  it('flags a failed alias read degraded with its error, keeps direct rows, bounds the read', async () => {
    h.aliasMode = 'fail';

    await renderAndSettle();

    expect(latest!.orders.map((o) => o.id)).toEqual(['direct_1']);
    expect(latest!.error).toBeNull();
    expect(latest!.aliasStoreDegraded).toBe(true);
    expect(latest!.aliasStoreError).toMatch(/permission-denied/);
    expect(aliasStoreDegradedNotice({ degraded: latest!.aliasStoreDegraded, error: latest!.aliasStoreError }))
      .toMatch(/Delivery orders.*missing/i);

    const aliasLimit = aliasQueryConstraints().find((c) => c.kind === 'limit');
    expect(aliasLimit?.n).toBe(OPEN_ORDER_PAGE_SIZE);
  });

  it('merges alias rows and is not degraded when the alias read succeeds', async () => {
    await renderAndSettle();

    expect(latest!.orders.map((o) => o.id).sort()).toEqual(['alias_1', 'direct_1']);
    expect(latest!.aliasStoreDegraded).toBe(false);
    expect(latest!.aliasStoreError).toBeNull();
    expect(aliasStoreDegradedNotice({ degraded: false, error: null })).toBeNull();
  });

  it('sets windowCapped when the bounded alias page comes back full', async () => {
    h.aliasDocs = Array.from({ length: OPEN_ORDER_PAGE_SIZE }, (_, i) => aliasDoc(`alias_${i}`));

    await renderAndSettle();

    expect(latest!.windowCapped).toBe(true);
    expect(latest!.aliasStoreDegraded).toBe(false);
  });
});

describe('alias-store degradation helpers', () => {
  it('describeAliasStoreFailure always preserves a message', () => {
    expect(describeAliasStoreFailure(new Error('boom'))).toEqual({ degraded: true, error: 'boom' });
    expect(describeAliasStoreFailure('denied')).toEqual({ degraded: true, error: 'denied' });
    expect(describeAliasStoreFailure(undefined)).toEqual({ degraded: true, error: 'unknown error' });
    expect(describeAliasStoreFailure({ code: 'x' })).toEqual({ degraded: true, error: 'unknown error' });
  });

  it('aliasStoreDegradedNotice is null when healthy and discloses the gap when degraded', () => {
    expect(aliasStoreDegradedNotice({ degraded: false, error: null })).toBeNull();
    const notice = aliasStoreDegradedNotice({ degraded: true, error: 'permission-denied' });
    expect(notice).toMatch(/Delivery orders for linked outlets could not be loaded/);
    expect(notice).toMatch(/permission-denied/);
    expect(notice).toMatch(/direct\s+orders only/);
  });
});
