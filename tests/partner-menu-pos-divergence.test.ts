/**
 * POS-stock divergence — the SERVER ledger is the record, the device ledger is
 * only the offline fallback.
 *
 * Why this moved: the previous ledger was `localStorage`, so a divergence was
 * visible only on the till that happened to make the failed Petpooja call. The
 * other tills, the KDS tablet and the owner's phone at the same outlet kept
 * silently selling (or hiding) the item, and only that one device offered a
 * retry. A failed push is now reported to POST /pos-sync/divergences/report and
 * cleared with /resolve, so every device at the outlet converges.
 *
 * This suite pins the HOOK's decisions (which call, with which ids, and what is
 * left on the device when the server cannot be reached). The wire contract and
 * the realtime listener live in partner-pos-divergence-server.test.ts and
 * partner-pos-divergence-listener.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    mutations: [] as any[],
    toggle86Item: vi.fn(async (_payload: unknown) => ({ success: true })),
    reportPosStockDivergence: vi.fn(async (_payload: unknown) => ({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
      wantInStock: false,
      attempts: 0,
      created: true,
      reused: false,
    })),
    resolvePosStockDivergence: vi.fn(async (_payload: unknown) => ({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
      cleared: true,
    })),
    updateDoc: vi.fn(async (_ref: unknown, _data: unknown) => undefined),
    categoryDocs: [] as any[],
    batches: [] as any[],
    batchEvents: [] as string[],
    getDocs: vi.fn(async () => ({ docs: h.categoryDocs })),
  };
});

// A real, in-memory localStorage: the fallback's whole point is that it survives
// a reload, so the test exercises the actual persistence, not a stub.
class MemoryStorage {
  getItem(key: string) {
    return h.store.has(key) ? h.store.get(key)! : null;
  }
  setItem(key: string, value: string) {
    h.store.set(key, value);
  }
  removeItem(key: string) {
    h.store.delete(key);
  }
}
Object.defineProperty(globalThis, 'localStorage', {
  value: new MemoryStorage(),
  configurable: true,
});

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  // No renderer in this env: state is the initial value and effects never run,
  // so the realtime listener is inert here (its own suite covers it). The memo
  // is just its computation — the hook derives the device fallback with it.
  useState: (initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    () => undefined,
  ],
  useEffect: () => undefined,
  useMemo: (compute: () => unknown) => compute(),
}));

vi.mock('@tanstack/react-query', () => ({
  useMutation: (options: any) => {
    h.mutations.push(options);
    return {
      mutateAsync: (vars: any) => options.mutationFn(vars),
      isPending: false,
      variables: undefined,
    };
  },
  useQueryClient: () => ({
    invalidateQueries: vi.fn(),
    cancelQueries: vi.fn(async () => undefined),
    getQueryData: () => undefined,
    setQueryData: vi.fn(),
  }),
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, path: string) => ({ path }),
  doc: (_db: unknown, path: string, id: string) => ({ path: `${path}/${id}`, id }),
  query: (ref: any, ...constraints: any[]) => ({ ref, constraints }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  orderBy: (field: string, direction: string) => ({ field, direction }),
  onSnapshot: vi.fn(() => () => undefined),
  getDocs: h.getDocs,
  // retryPosSync re-reads the product before pushing; prod_paneer's current
  // doc matches SERVER_ROW (pp_paneer, out of stock at branch_1).
  getDoc: vi.fn(async () => ({
    exists: () => true,
    data: () => ({ branchId: 'branch_1', petpoojaItemId: 'pp_paneer', inStock: false }),
  })),
  setDoc: vi.fn(async () => undefined),
  updateDoc: h.updateDoc,
  writeBatch: () => {
    const label = `batch_${h.batches.length}`;
    const batch: any = { sets: [] as any[] };
    batch.set = vi.fn((ref: unknown, data: unknown, opts: unknown) => {
      batch.sets.push({ ref, data, opts });
    });
    batch.commit = vi.fn(async () => {
      h.batchEvents.push(`${label}:commit:start`);
      await Promise.resolve();
      h.batchEvents.push(`${label}:commit:end`);
    });
    h.batches.push(batch);
    h.batchEvents.push(`${label}:created`);
    return batch;
  },
  Timestamp: { now: () => ({ seconds: 1 }), fromDate: (d: Date) => ({ seconds: d.getTime() / 1000 }) },
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'uid_1', role: 'branch_owner', branchIds: ['branch_1'] } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'branch_1' }),
}));
// useMenu imports useAuthStore from here; the real store pulls the push
// notification/query-client graph, which this node harness does not provide.
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'uid_1', role: 'branch_owner', branchIds: ['branch_1'] } }),
}));

const MENU_ITEMS = [
  { id: 'prod_paneer', name: 'Paneer Burst Burger', petpoojaItemId: 'pp_paneer', inStock: true },
  { id: 'prod_unlinked', name: 'House Sauce Dip', inStock: true },
  { id: 'combo_1', name: 'Combo Meal', isCombo: true, petpoojaItemId: 'pp_combo', inStock: true },
];
// Partial mock: useMenu is stubbed, but the pure helpers useBranchMenu imports
// from the same module (resolveMenuBranchSelection, comboIsVegFromRawProducts)
// stay the real implementation.
vi.mock('@/hooks/useMenu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/hooks/useMenu')>();
  return {
    ...actual,
    useMenu: () => ({ items: MENU_ITEMS, categories: [], isLoading: false, error: null }),
  };
});

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    toggle86Item: h.toggle86Item,
    reportPosStockDivergence: h.reportPosStockDivergence,
    resolvePosStockDivergence: h.resolvePosStockDivergence,
  },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

vi.mock('@/utils/branchSecrets', () => ({
  canReadBranchSecrets: () => true,
  readBranchSecrets: async () => null,
}));

import { useBranchMenu } from '@/features/menu/hooks/useBranchMenu';
import {
  loadPendingPosStockPushes,
  posSyncPendingKey,
  readPendingPosStockPushes,
} from '@/features/menu/services/posSyncPending';
import {
  divergenceFromPending,
  mergeDivergences,
  normalizePosSyncDivergence,
} from '@/features/menu/services/posSyncDivergence';

const LEDGER_KEY = posSyncPendingKey('branch_1');

/** Mutations in declaration order; index 0 is `toggleAvailability`. */
function menuHook() {
  h.mutations.length = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- test harness invokes the hook directly
  const api = useBranchMenu();
  return { api, mutations: h.mutations };
}

beforeEach(() => {
  h.store.clear();
  h.mutations.length = 0;
  h.updateDoc.mockClear().mockResolvedValue(undefined);
  h.toggle86Item.mockReset().mockResolvedValue({ success: true });
  h.reportPosStockDivergence.mockClear();
  h.resolvePosStockDivergence.mockClear();
  h.categoryDocs = [];
  h.batches.length = 0;
  h.batchEvents.length = 0;
  h.getDocs.mockClear();
});

describe('a failed POS push is recorded server-side (outlet-wide)', () => {
  it('reports the divergence with the POS id and the wanted state, and keeps the Firestore write', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    const { mutations } = menuHook();

    const result = await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });

    // The app truth landed (that is the intended order) …
    expect(h.updateDoc).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ posStatus: 'failed', posDivergenceTarget: 'server' });
    // … and the disagreement is recorded on the SERVER, with the ids a retry
    // needs: itemId is the Petpooja id, productId only names the row.
    expect(h.reportPosStockDivergence).toHaveBeenCalledWith({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
      lastError: 'petpooja 503',
    });
    // The device ledger is the FALLBACK: the server accepted, so nothing local.
    expect(loadPendingPosStockPushes('branch_1')).toEqual([]);
    expect(h.store.has(LEDGER_KEY)).toBe(false);
  });

  it('records the item 86 path too (markItem86 is the other 86 entry point)', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 500'));
    const { mutations } = menuHook();
    // Declaration order: 0 toggleAvailability, 1 markItem86, 2 retryPosSync.
    const result = await mutations[1].mutationFn({
      itemId: 'prod_paneer',
      duration: '2_hours',
      reason: 'out of paneer',
    });

    expect(result).toMatchObject({ posSynced: false, posDivergenceTarget: 'server' });
    expect(h.reportPosStockDivergence).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: 'pp_paneer',
        productId: 'prod_paneer',
        wantInStock: false,
        lastError: 'petpooja 500',
      }),
    );
  });

  it('does not record a divergence for an item with no POS identity (skipped, by design)', async () => {
    const { mutations } = menuHook();
    const result = await mutations[0].mutationFn({ itemId: 'prod_unlinked', isAvailable: false });

    expect(result).toMatchObject({ posStatus: 'skipped' });
    expect(h.toggle86Item).not.toHaveBeenCalled();
    expect(h.reportPosStockDivergence).not.toHaveBeenCalled();
    expect(h.store.has(LEDGER_KEY)).toBe(false);
  });

  it('never pushes a combo to the POS, so a combo never creates a divergence', async () => {
    const { mutations } = menuHook();
    const result = await mutations[0].mutationFn({ itemId: 'combo_1', isAvailable: false });

    expect(result).toMatchObject({ posStatus: 'skipped' });
    expect(h.toggle86Item).not.toHaveBeenCalled();
    expect(h.reportPosStockDivergence).not.toHaveBeenCalled();
    expect(h.store.has(LEDGER_KEY)).toBe(false);
  });

  it('a later successful push of the same product clears the server row', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    const { mutations } = menuHook();
    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });
    expect(h.reportPosStockDivergence).toHaveBeenCalledTimes(1);

    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: true });

    // Every device drops the row, not just this one.
    expect(h.resolvePosStockDivergence).toHaveBeenCalledWith({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
    });
  });
});

describe('offline fallback: the device ledger keeps the row only when the server cannot', () => {
  it('writes the device ledger and reports it as device-only when the report call fails', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    h.reportPosStockDivergence.mockRejectedValueOnce(new Error("You're offline"));
    const { mutations } = menuHook();

    const result = await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });

    // Honest about the blast radius: NOT outlet-wide this time.
    expect(result).toMatchObject({ posDivergenceTarget: 'device' });
    expect(loadPendingPosStockPushes('branch_1')).toEqual([
      expect.objectContaining({
        branchId: 'branch_1',
        productId: 'prod_paneer',
        petpoojaItemId: 'pp_paneer',
        inStock: false,
        attempts: 0,
        lastError: 'petpooja 503',
      }),
    ]);
  });

  it('drops the device row once the server accepts the same divergence', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    h.reportPosStockDivergence.mockRejectedValueOnce(new Error("You're offline"));
    const { mutations } = menuHook();
    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });
    expect(loadPendingPosStockPushes('branch_1')).toHaveLength(1);

    // Next failure with the API reachable again: the server row supersedes it.
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });

    expect(loadPendingPosStockPushes('branch_1')).toEqual([]);
  });
});

describe('the retry control re-pushes the exact POS item and clears the row everywhere', () => {
  const SERVER_ROW = {
    branchId: 'branch_1',
    itemId: 'pp_paneer',
    productId: 'prod_paneer',
    wantInStock: false,
    attempts: 0,
    updatedAtMs: 1,
  };

  it('re-pushes with the Petpooja id, then clears the SERVER row', async () => {
    const { mutations } = menuHook();

    const result = await mutations[2].mutationFn(SERVER_ROW);

    expect(h.toggle86Item).toHaveBeenCalledWith({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
      inStock: false,
    });
    // Cleared on the server → gone on every device at the outlet.
    expect(h.resolvePosStockDivergence).toHaveBeenCalledWith({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
    });
    expect(result).toMatchObject({ cleared: 'server' });
  });

  it('keeps and re-counts the row when the retry fails again', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja still down'));
    const { mutations } = menuHook();

    await expect(mutations[2].mutationFn(SERVER_ROW)).rejects.toThrow(/still failing/i);

    // A retry that failed must not make the row disappear: it is reported
    // again with a fresh attempt timestamp, which is what the server counts.
    const payload = h.reportPosStockDivergence.mock.calls[0][0] as any;
    expect(payload).toMatchObject({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
      lastError: 'petpooja still down',
    });
    expect(typeof payload.attemptedAtMs).toBe('number');
    expect(h.resolvePosStockDivergence).not.toHaveBeenCalled();
  });

  it('keeps the device row when the retry fails and the server cannot be told', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja still down'));
    h.reportPosStockDivergence.mockRejectedValueOnce(new Error("You're offline"));
    const { mutations } = menuHook();

    await expect(mutations[2].mutationFn(SERVER_ROW)).rejects.toThrow(/still failing/i);

    expect(loadPendingPosStockPushes('branch_1')).toEqual([
      expect.objectContaining({
        productId: 'prod_paneer',
        petpoojaItemId: 'pp_paneer',
        attempts: 1,
        lastError: 'petpooja still down',
      }),
    ]);
  });
});

describe('category availability chunks large categories under the Firestore batch limit', () => {
  it('commits 600 products as sequential 400+200 batches and still runs the per-item POS loop', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      h.categoryDocs = Array.from({ length: 600 }, (_, i) => ({
        id: `prod_${i}`,
        ref: { id: `prod_${i}` },
      }));
      const { mutations } = menuHook();

      // Declaration order: 3 is `toggleCategoryAvailability`.
      const result = await mutations[3].mutationFn({ categoryId: 'burgers', isAvailable: false });

      // No doc has a petpoojaItemId in MENU_ITEMS, so every per-item push is
      // 'skipped' — 600 of them proves the POS loop still traversed all docs.
      expect(result).toEqual({ itemCount: 600, posFailed: 0, posSkipped: 600, deviceOnly: 0 });
      expect(h.batches).toHaveLength(2);
      expect(h.batches.map((b: any) => b.sets.length)).toEqual([400, 200]);
      expect(h.batches.every((b: any) => b.commit.mock.calls.length === 1)).toBe(true);
      // Sequential: the second batch is only created after the first commits.
      expect(h.batchEvents).toEqual([
        'batch_0:created',
        'batch_0:commit:start',
        'batch_0:commit:end',
        'batch_1:created',
        'batch_1:commit:start',
        'batch_1:commit:end',
      ]);
      expect(h.batches[0].sets[0].data).toMatchObject({
        inStock: false,
        isAvailable: false,
        available: false,
      });
      expect(h.batches[0].sets[0].opts).toEqual({ merge: true });
      expect(h.batches[1].sets[199].ref).toEqual({ id: 'prod_599' });
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the menu screen lists the SERVER rows with the same retry control', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/pages/MenuPage.tsx'), 'utf8');

  it('renders the server-backed ledger and re-calls the vendor push from the screen', () => {
    expect(src).toContain('posSyncDivergences');
    expect(src).toMatch(/posSyncDivergences\.map\(/);
    expect(src).toContain('retryPosSync.mutateAsync(entry)');
    expect(src).toMatch(/Retry POS sync/);
    // Sticky: the row must survive scrolling, not scroll away with the list.
    expect(src).toMatch(/sticky top-2/);
  });

  it('claims outlet-wide coverage ONLY when every row reached the server', () => {
    // Both copies must exist and be selected by provenance, never unconditionally:
    // a row whose report never got out (offline, or the endpoint is not deployed
    // yet) is not on the other tills, and saying it is would be a false claim
    // about a stale POS.
    expect(src).toContain('posSyncOutletWide');
    expect(src).toMatch(/Shared with every device at this outlet/);
    expect(src).toMatch(/Some rows are recorded on this device only/);
    expect(src).toMatch(/posSyncDeviceOnlyItemIds\.size === 0/);
    expect(src).toContain('posSyncDeviceOnlyItemIds.has(entry.itemId)');
    // The old unconditional sentence (and the old "this device" claim) are gone.
    expect(src).not.toMatch(/Recorded on this device/);
    // A failed listener is disclosed rather than shown as an empty panel.
    expect(src).toContain('posSyncListenerError');
  });
});

describe('server rows are validated and merged with the offline fallback', () => {
  it('drops malformed rows instead of guessing a POS id or a stock state', () => {
    expect(normalizePosSyncDivergence(null)).toBeNull();
    expect(normalizePosSyncDivergence({ branchId: 'b' })).toBeNull();
    expect(normalizePosSyncDivergence({ branchId: 'branch_1', itemId: 'pp', wantInStock: 'no', attempts: 0 })).toBeNull();
    expect(
      normalizePosSyncDivergence({ branchId: 'branch_1', itemId: '', wantInStock: true, attempts: 0 }),
    ).toBeNull();
    expect(
      normalizePosSyncDivergence({ branchId: 'branch_1', itemId: 'pp_paneer', wantInStock: true, attempts: 0 }),
    ).toEqual({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
      wantInStock: true,
      attempts: 0,
      updatedAtMs: 0,
    });
  });

  it('prefers the server row and surfaces a device-only row exactly once', () => {
    const deviceRow = {
      branchId: 'branch_1',
      productId: 'prod_paneer',
      petpoojaItemId: 'pp_paneer',
      inStock: false,
      queuedAt: 5,
      attempts: 0,
    };
    const otherDeviceRow = { ...deviceRow, productId: 'prod_dip', petpoojaItemId: 'pp_dip', queuedAt: 9 };

    const merged = mergeDivergences(
      [
        {
          branchId: 'branch_1',
          itemId: 'pp_paneer',
          productId: 'prod_paneer',
          wantInStock: false,
          attempts: 2,
          updatedAtMs: 100,
        },
      ],
      [deviceRow, otherDeviceRow],
    );

    // Newest first, one row per POS item, and the server's attempt count wins.
    expect(merged.map((row) => row.itemId)).toEqual(['pp_paneer', 'pp_dip']);
    expect(merged[0]).toMatchObject({ attempts: 2, wantInStock: false });
    expect(merged[1]).toMatchObject({ itemId: 'pp_dip', wantInStock: false });
    expect(divergenceFromPending(deviceRow)).toMatchObject({
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
      updatedAtMs: 5,
    });
  });

  it('keeps the device parse contract intact (the fallback still rejects junk)', () => {
    expect(readPendingPosStockPushes(null)).toEqual([]);
    expect(readPendingPosStockPushes('not json')).toEqual([]);
    expect(readPendingPosStockPushes('{"branchId":"b"}')).toEqual([]);
  });
});
