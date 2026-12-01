/**
 * Review MEDIUM — an 86 whose POS push failed must be a RECORD, not a toast.
 * * The order is deliberately Firestore-first: the customer app stops selling the
 * item as soon as the product write lands, and the Petpooja push is best-effort
 * after it. That is correct, but a failed push left the physical POS selling an
 * item the kitchen had 86'd, with a toast as the only evidence and no way to
 * retry — the old copy even said "Toggle again to re-push", which 86s a
 * *different* state than the one that failed.
 *
 * Now the divergence is persisted per outlet (device-local ledger), the menu
 * screen lists it with a retry, and a successful retry (or any later successful
 * push of the same product) clears it.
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
    updateDoc: vi.fn(async (_ref: unknown, _data: unknown) => undefined),
  };
});

// A real, in-memory localStorage: the ledger's whole point is that it survives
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
  // The hook now keeps the ledger in component state; there is no renderer in
  // this env, so the two hooks it needs are inert (state = the initial value).
  useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => undefined],
  useEffect: () => undefined,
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
  getDocs: vi.fn(async () => ({ docs: [] })),
  setDoc: vi.fn(async () => undefined),
  updateDoc: h.updateDoc,
  writeBatch: () => ({ set: vi.fn(), commit: vi.fn(async () => undefined) }),
  Timestamp: { now: () => ({ seconds: 1 }), fromDate: (d: Date) => ({ seconds: d.getTime() / 1000 }) },
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'uid_1', role: 'branch_owner', branchIds: ['branch_1'] } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'branch_1' }),
}));

const MENU_ITEMS = [
  { id: 'prod_paneer', name: 'Paneer Burst Burger', petpoojaItemId: 'pp_paneer', inStock: true },
  { id: 'prod_unlinked', name: 'House Sauce Dip', inStock: true },
  { id: 'combo_1', name: 'Combo Meal', isCombo: true, petpoojaItemId: 'pp_combo', inStock: true },
];
vi.mock('@/hooks/useMenu', () => ({
  useMenu: () => ({ items: MENU_ITEMS, categories: [], isLoading: false, error: null }),
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { toggle86Item: h.toggle86Item },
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
});

describe('86 restore divergence is persisted and retryable', () => {
  it('records nothing when the POS accepts the push', async () => {
    const { mutations } = menuHook();
    const result = await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });

    expect(result).toMatchObject({ posStatus: 'synced' });
    expect(h.store.has(LEDGER_KEY)).toBe(false);
  });

  it('persists the divergence when the POS refuses, keeping the Firestore write', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    const { mutations } = menuHook();

    const result = await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });

    // The app truth landed (that is the intended order) …
    expect(h.updateDoc).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ posStatus: 'failed' });
    // … and the disagreement is now recorded, with the POS id a retry needs.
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

  it('records the item 86 path too (markItem86 is the other 86 entry point)', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 500'));
    const { mutations } = menuHook();
    // Declaration order: 0 toggleAvailability, 1 markItem86, 2 retryPosSync.
    const result = await mutations[1].mutationFn({
      itemId: 'prod_paneer',
      duration: '2_hours',
      reason: 'out of paneer',
    });

    expect(result).toMatchObject({ posSynced: false });
    expect(loadPendingPosStockPushes('branch_1')).toEqual([
      expect.objectContaining({ productId: 'prod_paneer', inStock: false }),
    ]);
  });

  it('does not record a divergence for an item with no POS identity (skipped, by design)', async () => {
    const { mutations } = menuHook();
    const result = await mutations[0].mutationFn({ itemId: 'prod_unlinked', isAvailable: false });

    expect(result).toMatchObject({ posStatus: 'skipped' });
    expect(h.toggle86Item).not.toHaveBeenCalled();
    expect(h.store.has(LEDGER_KEY)).toBe(false);
  });

  it('never pushes a combo to the POS, so a combo never creates a divergence', async () => {
    const { mutations } = menuHook();
    const result = await mutations[0].mutationFn({ itemId: 'combo_1', isAvailable: false });

    expect(result).toMatchObject({ posStatus: 'skipped' });
    expect(h.toggle86Item).not.toHaveBeenCalled();
    expect(h.store.has(LEDGER_KEY)).toBe(false);
  });

  it('clears the record when the retry succeeds', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    const { mutations } = menuHook();
    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });
    const [pending] = loadPendingPosStockPushes('branch_1');
    expect(pending).toBeTruthy();

    await mutations[2].mutationFn(pending);

    expect(h.toggle86Item).toHaveBeenLastCalledWith({
      branchId: 'branch_1',
      itemId: 'pp_paneer',
      inStock: false,
    });
    expect(loadPendingPosStockPushes('branch_1')).toEqual([]);
  });

  it('keeps and re-counts the record when the retry fails again', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    const { mutations } = menuHook();
    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });
    const [pending] = loadPendingPosStockPushes('branch_1');

    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja still down'));
    await expect(mutations[2].mutationFn(pending)).rejects.toThrow(/still failing/i);

    // A retry that fails must not make the row disappear.
    expect(loadPendingPosStockPushes('branch_1')).toEqual([
      expect.objectContaining({
        productId: 'prod_paneer',
        attempts: 1,
        lastError: 'petpooja still down',
      }),
    ]);
  });

  it('a later successful push of the same product clears the older divergence', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    const { mutations } = menuHook();
    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });
    expect(loadPendingPosStockPushes('branch_1')).toHaveLength(1);

    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: true });

    expect(loadPendingPosStockPushes('branch_1')).toEqual([]);
  });
});

describe('the menu screen surfaces the divergence with a retry control', () => {
  it('renders the persisted ledger and re-calls the vendor push from the screen', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/pages/MenuPage.tsx'), 'utf8');

    // The panel exists, is fed by the persisted ledger, and its control calls
    // the retry mutation with the persisted entry (POS id + wanted state).
    expect(src).toContain('posSyncPending');
    expect(src).toMatch(/posSyncPending\.map\(/);
    expect(src).toContain('retryPosSync.mutateAsync(entry)');
    expect(src).toMatch(/Retry POS sync/);
    // Sticky: the row must survive scrolling, not scroll away with the list.
    expect(src).toMatch(/sticky top-2/);
  });
});

describe('the persisted ledger rejects anything it cannot retry safely', () => {
  it('drops malformed rows instead of guessing a POS id or a stock state', () => {
    expect(readPendingPosStockPushes(null)).toEqual([]);
    expect(readPendingPosStockPushes('not json')).toEqual([]);
    expect(readPendingPosStockPushes('{"branchId":"b"}')).toEqual([]);

    const junk = JSON.stringify([
      null,
      { branchId: 'branch_1', productId: 'p', petpoojaItemId: '', inStock: false, queuedAt: 1, attempts: 0 },
      { branchId: 'branch_1', productId: 'p', petpoojaItemId: 'pp', inStock: 'no', queuedAt: 1, attempts: 0 },
      { branchId: 'branch_1', productId: 'p', petpoojaItemId: 'pp', inStock: true, queuedAt: 1, attempts: 0 },
    ]);
    expect(readPendingPosStockPushes(junk)).toEqual([
      { branchId: 'branch_1', productId: 'p', petpoojaItemId: 'pp', inStock: true, queuedAt: 1, attempts: 0 },
    ]);
  });

  it('keeps the ledger per outlet', async () => {
    h.toggle86Item.mockRejectedValueOnce(new Error('petpooja 503'));
    const { mutations } = menuHook();
    await mutations[0].mutationFn({ itemId: 'prod_paneer', isAvailable: false });

    expect(loadPendingPosStockPushes('branch_1')).toHaveLength(1);
    expect(loadPendingPosStockPushes('branch_2')).toEqual([]);
  });
});
