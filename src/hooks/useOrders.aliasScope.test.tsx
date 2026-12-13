// @vitest-environment jsdom
/**
 * useOrders — aliasScope union for a store-id selection.
 *
 * History (adminOrdersService.fetchScopedOrders) unions the selection with
 * branchIdForDeliveryStore(selection) before the alias read, because the
 * helper resolves Delivery stores BY branch id. The live board passed only
 * the raw scope — for a store-id selection that resolves to no store, issues
 * no alias read, and the board renders empty for a real outlet.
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
      const wanted = constraints.find((c) => c.field === 'store.id')?.value as string[] | undefined;
      const rows = h.aliasDocs.filter((d) => !wanted || wanted.includes(String((d.data.store as { id?: unknown })?.id)));
      return { docs: rows.slice(0, cap).map((d) => ({ id: d.id, data: () => ({ ...d.data }) })) };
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
  useAppStore: () => ({ selectedCity: 'all', selectedBranchId: 'str_real' }),
}));
// A real outlet whose Delivery store id differs from its Partner branch id.
vi.mock('@/utils/storeBranchRegistry', () => ({
  branchIdForDeliveryStore: (id: string) => (id === 'str_real' ? 'branch_real' : null),
  deliveryStoreIdsForBranch: (id: string) => (id === 'branch_real' ? ['str_real'] : []),
  deliveryStoreIdsForBranches: (ids: string[]) => (ids.includes('branch_real') ? ['str_real'] : []),
  isMappedDeliveryStore: (id: string) => id === 'str_real',
}));

import { useOrders } from '@/hooks/useOrders';

type HookResult = ReturnType<typeof useOrders>;

let latest: HookResult | null = null;

function Harness() {
  latest = useOrders();
  return null;
}

describe('useOrders — store-id selection reaches the Delivery alias read', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let client: QueryClient;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((notify) => act(notify));
    h.directDocs = [];
    h.aliasDocs = [
      {
        id: 'alias_1',
        data: {
          store: { id: 'str_real', name: 'Real Outlet' },
          status: { code: 'PLACED' },
          fulfillment: 'delivery',
          items: [{ productId: 'prd_1', name: 'Hero Burger', quantity: 1, unitPrice: 99 }],
          totals: { subtotal: 99, taxes: 5, deliveryFee: 0, grandTotal: 104 },
          address: { contactName: 'Aarav', contactPhone: '+919999999999' },
          placedAt: '2026-09-04T10:00:00.000Z',
        },
      },
    ];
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

  it('unions branchIdForDeliveryStore(selection) into the alias read and keeps the row', async () => {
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
      if (latest && !latest.isLoading && latest.dataUpdatedAt > 0) break;
    }

    const aliasWhere = h.queries
      .flat()
      .find((c) => c.kind === 'where' && c.field === 'store.id');
    expect(aliasWhere?.value).toEqual(['str_real']);
    expect(latest!.orders.map((o) => o.id)).toEqual(['alias_1']);
    expect(latest!.orders[0]?.branchId).toBe('branch_real');
    expect(latest!.aliasStoreDegraded).toBe(false);
  });
});
