// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * All Outlets (selectedBranchId === null) must never collapse to
 * branchIds[0]: reads aggregate the resolved scope, sync (manual,
 * background, recovery) never runs, and manual sync fails with honest copy.
 */
const h = vi.hoisted(() => ({
  user: null as any,
  selectedBranchId: null as string | null,
  rows: [] as Array<{ id: string; data: Record<string, any> }>,
  syncCalls: [] as string[],
  autoSyncCalls: [] as string[],
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('firebase/firestore', () => {
  const snapshot = (rows: Array<{ id: string; data: Record<string, any> }>) => {
    const docs = rows.map((row) => ({ id: row.id, data: () => row.data }));
    return { docs, empty: docs.length === 0, size: docs.length };
  };
  return {
    collection: (_db: unknown, name: string) => ({ name }),
    where: (field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value }),
    query: (ref: unknown, ...constraints: unknown[]) => ({ ref, constraints }),
    getDocs: vi.fn(async (q?: any) => {
      const wheres: any[] = (q?.constraints ?? []).filter((c: any) => c?.kind === 'where');
      return snapshot(h.rows.filter((row) => wheres.every((c) => row.data[c.field] === c.value)));
    }),
    doc: (_db: unknown, name: string, id: string) => ({ name, id }),
    writeBatch: () => ({ set: vi.fn(), commit: async () => undefined }),
    Timestamp: { now: () => ({ toMillis: () => Date.now(), toDate: () => new Date() }) },
  };
});

vi.mock('@/services/petpoojaSync', async (original) => {
  const actual = await original<typeof import('@/services/petpoojaSync')>();
  return {
    ...actual,
    syncPetpoojaMenuForBranch: vi.fn(async (branchId: string) => {
      h.syncCalls.push(branchId);
      return { categoriesSynced: 0, itemsSynced: 0, syncedAt: new Date() };
    }),
    checkAndAutoSyncMenu: vi.fn(async (branchId: string) => {
      h.autoSyncCalls.push(branchId);
      return false;
    }),
  };
});

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: h.user, loading: false, error: null, isAuthenticated: !!h.user }),
}));

vi.mock('@/stores/authStore', () => {
  const useAuthStore = Object.assign(() => ({ user: h.user }), {
    getState: () => ({ user: h.user }),
    subscribe: () => () => undefined,
  });
  return { useAuthStore };
});

vi.mock('@/stores/appStore', () => {
  const state = () => ({
    selectedCity: 'all',
    selectedBranchId: h.selectedBranchId,
    setSelectedBranchId: vi.fn(),
  });
  const useAppStore = Object.assign(state, {
    getState: state,
    subscribe: () => () => undefined,
  });
  return { useAppStore };
});

import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { useMenu, ALL_OUTLETS_SYNC_DISABLED_COPY } from '@/hooks/useMenu';

type MenuResult = ReturnType<typeof useMenu>;
const row = (id: string, branchId: string) => ({
  id,
  data: { name: `Item ${id}`, price: 99, branchId, inStock: true, categoryId: 'cat_burgers' },
});

describe('useMenu — All Outlets (null selection)', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let client: QueryClient;
  let latest: MenuResult | null = null;
  const actFlagBefore = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');

  function Harness() {
    latest = useMenu();
    return null;
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((fn) => act(fn));
    h.selectedBranchId = null;
    h.rows = [row('pa', 'a'), row('pb', 'b'), row('pc', 'c')];
    h.syncCalls = [];
    h.autoSyncCalls = [];
    latest = null;
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    client.clear();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    notifyManager.setNotifyFunction((fn) => fn());
    notifyManager.setScheduler((cb) => setTimeout(cb, 0));
    if (actFlagBefore) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actFlagBefore);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  });

  async function mount() {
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
    await act(async () => {
      for (let i = 0; i < 18; i += 1) await Promise.resolve();
    });
  }

  it('aggregates every assigned outlet (not just branchIds[0]) and never syncs', async () => {
    h.user = { id: 'u1', role: 'branch_owner', branchIds: ['a', 'b'], cityIds: [] };
    await mount();

    expect(latest!.branchId).toBeNull();
    expect(latest!.isAllOutlets).toBe(true);
    expect(latest!.branchIds).toEqual(['a', 'b']);
    expect(latest!.items.map((i) => i.id).sort()).toEqual(['pa', 'pb']); // foreign 'c' excluded
    expect(latest!.items.map((i) => i.branchId).sort()).toEqual(['a', 'b']);
    expect(h.autoSyncCalls).toEqual([]);
    expect(h.syncCalls).toEqual([]);

    let caught: unknown = null;
    await act(async () => {
      try {
        await latest!.syncPetpooja.mutateAsync();
      } catch (err) {
        caught = err;
      }
    });
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(ALL_OUTLETS_SYNC_DISABLED_COPY);
    expect(h.syncCalls).toEqual([]);
  });

  it('brand-wide roles aggregate brand-wide under All Outlets', async () => {
    h.user = { id: 'u2', role: 'brand_owner', branchIds: [], cityIds: [] };
    await mount();

    expect(latest!.branchId).toBeNull();
    expect(latest!.isBrandWide).toBe(true);
    expect(latest!.items.map((i) => i.id).sort()).toEqual(['pa', 'pb', 'pc']);
    expect(h.syncCalls).toEqual([]);
    expect(h.autoSyncCalls).toEqual([]);
  });

  it('empty aggregate starts no recovery sync', async () => {
    h.user = { id: 'u1', role: 'branch_owner', branchIds: ['a', 'b'], cityIds: [] };
    h.rows = [];
    await mount();

    expect(latest!.items).toEqual([]);
    expect(h.syncCalls).toEqual([]);
    expect(h.autoSyncCalls).toEqual([]);
  });
});
