// @vitest-environment jsdom
/**
 * useOrders — stale-identity + cap-honesty regressions.
 *
 * 1. Cap honesty: the unscoped merge (direct page + alias page, each bounded
 *    at OPEN_ORDER_PAGE_SIZE) must not return up to 2x the disclosed window.
 *    Surfaces render "Showing the newest 500 orders" from `windowCapped`, so
 *    the returned rows are sliced to that page (newest first) and flagged.
 * 2. Stale identity: switching the signed-in user must refetch under the new
 *    identity and stamp `ordersDataScope` with the NEW user — never serve or
 *    attribute the previous identity's cached rows.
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
  user: { id: 'brand_1', role: 'brand_owner', branchIds: [] as string[], name: 'Brand' },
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
    const cap = constraints.find((c) => c.kind === 'limit')?.n ?? Number.POSITIVE_INFINITY;
    const isAlias = constraints.some((c) => c.kind === 'where' && c.field === 'store.id');
    const source = isAlias ? h.aliasDocs : h.directDocs;
    return { docs: source.slice(0, cap).map((d) => ({ id: d.id, data: () => ({ ...d.data }) })) };
  },
}));

vi.mock('@/config/firebase', () => ({ db: { __mockDb: true } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: h.user }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedCity: 'all', selectedBranchId: 'demo' }),
}));

import { useOrders } from '@/hooks/useOrders';
import { OPEN_ORDER_PAGE_SIZE } from '@/utils/orderWindow';

type HookResult = ReturnType<typeof useOrders>;

let latest: HookResult | null = null;

function Harness() {
  latest = useOrders();
  return null;
}

function directDoc(id: string, createdAt: string): StoredDoc {
  return {
    id,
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
      createdAt,
    },
  };
}

function aliasDoc(id: string, placedAt: string): StoredDoc {
  return {
    id,
    data: {
      store: { id: 'demo', name: 'Demo Outlet' },
      status: { code: 'PLACED' },
      fulfillment: 'delivery',
      items: [{ productId: 'prd_1', name: 'Hero Burger', quantity: 1, unitPrice: 99 }],
      totals: { subtotal: 99, taxes: 5, deliveryFee: 0, grandTotal: 104 },
      address: { contactName: 'Aarav', contactPhone: '+919999999999' },
      placedAt,
    },
  };
}

describe('useOrders — merged page respects the disclosed cap; identity switch refetches', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((notify) => act(notify));
    h.user = { id: 'brand_1', role: 'brand_owner', branchIds: [], name: 'Brand' };
    h.directDocs = [];
    h.aliasDocs = [];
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

  async function renderAndSettle(done: () => boolean) {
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
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await act(async () => {
        await Promise.resolve();
      });
      if (latest && !latest.isLoading && latest.dataUpdatedAt > 0 && done()) return;
    }
    throw new Error('useOrders never settled to the expected state');
  }

  it('slices a full direct+alias merge to the disclosed page and flags windowCapped', async () => {
    // Every direct doc is newer than every alias doc (Sep 5 vs Sep 4), so the
    // newest OPEN_ORDER_PAGE_SIZE rows of the 2x merge are exactly the direct
    // page. Pre-fix this returned 1000 rows under a "newest 500" notice.
    const base = Date.parse('2026-09-05T00:00:00.000Z');
    h.directDocs = Array.from({ length: OPEN_ORDER_PAGE_SIZE }, (_, i) =>
      directDoc(`direct_${i}`, new Date(base - i * 60_000).toISOString()),
    );
    const aliasBase = Date.parse('2026-09-04T10:00:00.000Z');
    h.aliasDocs = Array.from({ length: OPEN_ORDER_PAGE_SIZE }, (_, i) =>
      aliasDoc(`alias_${i}`, new Date(aliasBase - i * 60_000).toISOString()),
    );

    await renderAndSettle(() => true);

    expect(latest!.orders).toHaveLength(OPEN_ORDER_PAGE_SIZE);
    expect(latest!.windowCapped).toBe(true);
    expect(latest!.orders.every((o) => o.id.startsWith('direct_'))).toBe(true);
    expect(latest!.aliasStoreDegraded).toBe(false);
  }, 30_000);

  it('refetches and restamps ordersDataScope after an identity switch', async () => {
    h.directDocs = [directDoc('direct_1', '2026-09-04T11:00:00.000Z')];
    h.aliasDocs = [aliasDoc('alias_1', '2026-09-04T10:00:00.000Z')];

    await renderAndSettle(() => latest!.ordersDataScope?.userId === 'brand_1');
    expect(latest!.ordersDataScope).toMatchObject({
      userId: 'brand_1',
      role: 'brand_owner',
      resolvedBranchIds: ['demo'],
    });
    const queriesBeforeSwitch = h.queries.length;

    h.user = { id: 'brand_2', role: 'brand_owner', branchIds: [], name: 'Brand Two' };
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await act(async () => {
        await Promise.resolve();
      });
      if (latest?.ordersDataScope?.userId === 'brand_2' && latest.dataUpdatedAt > 0) break;
    }

    expect(h.queries.length).toBeGreaterThan(queriesBeforeSwitch);
    expect(latest!.ordersDataScope?.userId).toBe('brand_2');
    expect(latest!.orders.map((o) => o.id).sort()).toEqual(['alias_1', 'direct_1']);
  }, 30_000);
});
