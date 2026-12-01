/**
 * Realtime outlet-wide divergence view (`usePosSyncDivergences`).
 *
 * The requirement this pins: a Petpooja push that failed on ONE device must be
 * a retry row on EVERY device at that outlet. The rows therefore come from the
 * server collection over `onSnapshot`, and the device ledger only fills in when
 * the listener has nothing (or cannot connect).
 *
 * There is no DOM renderer in this lane, so the React bindings are replaced by a
 * minimal harness: `useState` keeps its cells (so a setter is observable) and
 * `useEffect` is queued (so the subscription is created and can be torn down).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  onSnapshot: vi.fn(),
  unsubscribe: vi.fn(),
  /** One slot per `useEffect` call site; survives re-renders, like React. */
  slots: [] as Array<{ deps?: unknown[]; cleanup?: () => void }>,
  pending: [] as Array<{ index: number; fn: () => void | (() => void) }>,
  cells: [] as unknown[],
}));

let cellIndex = 0;
let effectIndex = 0;

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: unknown) => {
    const index = cellIndex++;
    if (!(index in h.cells)) {
      h.cells[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    }
    return [
      h.cells[index],
      (next: unknown) => {
        h.cells[index] =
          typeof next === 'function' ? (next as (prev: unknown) => unknown)(h.cells[index]) : next;
      },
    ];
  },
  // No renderer: a memo is just its computation (recomputed per render, which is
  // what the harness wants after a dependency changes).
  useMemo: (compute: () => unknown) => compute(),
  // Dependency-aware, so a test can re-render with a new `refreshKey` and prove
  // the SUBSCRIPTION effect does not re-run while the fallback read does.
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    const index = effectIndex++;
    const previous = h.slots[index];
    const changed =
      !previous ||
      !deps ||
      !previous.deps ||
      deps.length !== previous.deps.length ||
      deps.some((dep, i) => !Object.is(dep, previous.deps![i]));
    if (!changed) return;
    h.slots[index] = { deps, cleanup: previous?.cleanup };
    h.pending.push({ index, fn });
  },
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, path: string) => ({ path }),
  doc: (_db: unknown, path: string, id: string) => ({ path: `${path}/${id}`, id }),
  query: (ref: any, ...constraints: any[]) => ({ ref, constraints }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  orderBy: (field: string, direction: string) => ({ field, direction }),
  onSnapshot: h.onSnapshot,
}));

vi.mock('@/services/partnerFunctionsApi', () => ({ partnerFunctionsApi: {} }));

import { usePosSyncDivergences } from '@/features/menu/hooks/usePosSyncDivergences';
import { recordPosStockDivergence } from '@/features/menu/services/posSyncPending';

class MemoryStorage {
  private store = new Map<string, string>();
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.store.set(key, value);
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  clear() {
    this.store.clear();
  }
}
const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });

let snapshotNext: ((snapshot: { docs: Array<{ data: () => unknown }> }) => void) | null = null;
let snapshotError: ((error: Error) => void) | null = null;

/**
 * Renders the hook (once) and flushes the effects React would run. Subsequent
 * `rerender` calls flush only the effects whose dependencies changed, and clean
 * up the previous run, exactly like React.
 */
function mount(branchId: string | null, refreshKey = 0) {
  h.cells.length = 0;
  h.slots.length = 0;
  render(branchId, refreshKey);
  return view(branchId, refreshKey);
}

let lastResult: {
  divergences: any[];
  deviceOnlyItemIds: Set<string>;
  listenerError: string | null;
} | null = null;

function render(branchId: string | null, refreshKey = 0) {
  cellIndex = 0;
  effectIndex = 0;
  h.pending.length = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- test harness invokes the hook directly
  lastResult = usePosSyncDivergences(branchId, refreshKey);
  for (const { index, fn } of h.pending) {
    const previous = h.slots[index];
    if (typeof previous?.cleanup === 'function') previous.cleanup();
    const cleanup = fn();
    h.slots[index] = { ...previous, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
  }
}

/** Re-renders (what React does after a listener callback sets state). */
function view(branchId: string | null, refreshKey = 0) {
  return {
    divergences: () => {
      render(branchId, refreshKey);
      return lastResult!.divergences;
    },
    listenerError: () => {
      render(branchId, refreshKey);
      return lastResult!.listenerError;
    },
    deviceOnlyItemIds: () => {
      render(branchId, refreshKey);
      return lastResult!.deviceOnlyItemIds;
    },
    rerender: (nextRefreshKey: number) => render(branchId, nextRefreshKey),
    cleanup: () => {
      for (const slot of h.slots) if (typeof slot.cleanup === 'function') slot.cleanup();
    },
  };
}

function serverDoc(overrides: Record<string, unknown> = {}) {
  return {
    data: () => ({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
      attempts: 1,
      lastError: 'petpooja 503',
      updatedAt: { toMillis: () => 2_000 },
      ...overrides,
    }),
  };
}

beforeEach(() => {
  storage.clear();
  h.pending.length = 0;
  h.slots.length = 0;
  h.cells.length = 0;
  h.unsubscribe.mockClear();
  snapshotNext = null;
  snapshotError = null;
  h.onSnapshot.mockReset().mockImplementation((_ref, next, error) => {
    snapshotNext = next;
    snapshotError = error;
    return h.unsubscribe;
  });
});

describe('the outlet-wide view subscribes to the server collection', () => {
  it('queries this outlet only and lists the rows another device recorded', () => {
    const view = mount('branch_one');

    const [ref] = h.onSnapshot.mock.calls[0] as [any];
    expect(ref.ref.path).toBe('pos_sync_divergences');
    expect(ref.constraints).toEqual([
      { field: 'branchId', op: '==', value: 'branch_one' },
      { field: 'updatedAt', direction: 'desc' },
    ]);

    snapshotNext!({ docs: [serverDoc()] });

    // The row a DIFFERENT device's failed push created — visible here without
    // any reload, which is the whole point of moving off localStorage.
    expect(view.divergences()).toEqual([
      {
        branchId: 'branch_one',
        itemId: 'pp_paneer',
        productId: 'prod_paneer',
        wantInStock: false,
        attempts: 1,
        lastError: 'petpooja 503',
        updatedAtMs: 2_000,
      },
    ]);
    expect(view.listenerError()).toBeNull();
  });

  it('drops a malformed server row rather than offering a retry for it', () => {
    const view = mount('branch_one');

    snapshotNext!({
      docs: [serverDoc(), serverDoc({ itemId: '' }), serverDoc({ wantInStock: 'no' })],
    });

    expect(view.divergences()).toHaveLength(1);
  });

  it('does not subscribe at all without an outlet', () => {
    const view = mount(null);

    expect(h.onSnapshot).not.toHaveBeenCalled();
    expect(view.divergences()).toEqual([]);
  });

  it('tears the listener down (branch switch / unmount)', () => {
    const view = mount('branch_one');
    view.cleanup();

    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('does not reconnect when a local write bumps the fallback key', () => {
    // A category fan-out records one divergence per failed item: a subscription
    // keyed on that counter would reconnect dozens of times per action.
    const view = mount('branch_one', 0);
    expect(h.onSnapshot).toHaveBeenCalledTimes(1);

    view.rerender(7);

    // Same subscription, no teardown: the fallback read is the only effect that
    // depends on the counter.
    expect(h.onSnapshot).toHaveBeenCalledTimes(1);
    expect(h.unsubscribe).not.toHaveBeenCalled();
  });
});

describe('the device ledger is only the fallback', () => {
  it('shows a device-local row while the server has nothing (offline till)', () => {
    recordPosStockDivergence({
      branchId: 'branch_one',
      productId: 'prod_dip',
      petpoojaItemId: 'pp_dip',
      inStock: true,
      lastError: "You're offline",
      now: 1_000,
    });

    const view = mount('branch_one');

    expect(view.divergences()).toEqual([
      expect.objectContaining({
        itemId: 'pp_dip',
        productId: 'prod_dip',
        wantInStock: true,
        updatedAtMs: 1_000,
      }),
    ]);
  });

  it('replaces the device row with the server row instead of listing both', () => {
    recordPosStockDivergence({
      branchId: 'branch_one',
      productId: 'prod_paneer',
      petpoojaItemId: 'pp_paneer',
      inStock: false,
      now: 1_000,
    });

    const view = mount('branch_one');
    expect(view.divergences()).toHaveLength(1);

    snapshotNext!({ docs: [serverDoc({ attempts: 3 })] });

    const rows = view.divergences();
    expect(rows).toHaveLength(1);
    // The server's count is authoritative once it knows about the divergence.
    expect(rows[0]).toMatchObject({ itemId: 'pp_paneer', attempts: 3 });
  });

  it('keeps provenance: a row is device-only until the server accepts it', () => {
    // The report never reached the server (offline till, or the endpoint is not
    // deployed yet) and the listener is HEALTHY with zero rows — the exact case
    // where a naive "listener ok ⇒ outlet-wide" header would lie.
    recordPosStockDivergence({
      branchId: 'branch_one',
      productId: 'prod_paneer',
      petpoojaItemId: 'pp_paneer',
      inStock: false,
      lastError: '404 not found',
      now: 1_000,
    });

    const view = mount('branch_one');

    expect(view.listenerError()).toBeNull();
    expect([...view.deviceOnlyItemIds()]).toEqual(['pp_paneer']);

    // The server catches up for the SAME item: one row, and no device-only ids.
    snapshotNext!({ docs: [serverDoc()] });

    expect(view.divergences()).toHaveLength(1);
    expect([...view.deviceOnlyItemIds()]).toEqual([]);
  });

  it('reports only the unmatched ids as device-only when rows are mixed', () => {
    recordPosStockDivergence({
      branchId: 'branch_one',
      productId: 'prod_paneer',
      petpoojaItemId: 'pp_paneer',
      inStock: false,
      now: 1_000,
    });
    recordPosStockDivergence({
      branchId: 'branch_one',
      productId: 'prod_dip',
      petpoojaItemId: 'pp_dip',
      inStock: true,
      now: 2_000,
    });

    const view = mount('branch_one');
    snapshotNext!({ docs: [serverDoc()] });

    // pp_paneer is on the server; pp_dip is this device's alone.
    expect([...view.deviceOnlyItemIds()]).toEqual(['pp_dip']);
    expect(view.divergences().map((row) => row.itemId).sort()).toEqual(['pp_dip', 'pp_paneer']);
  });

  it('discloses a failed listener and keeps the device rows visible', () => {
    recordPosStockDivergence({
      branchId: 'branch_one',
      productId: 'prod_dip',
      petpoojaItemId: 'pp_dip',
      inStock: false,
      now: 1_000,
    });

    const view = mount('branch_one');
    snapshotError!(new Error('Missing or insufficient permissions.'));

    expect(view.listenerError()).toMatch(/insufficient permissions/i);
    // Not blank: the till still shows what this device knows.
    expect(view.divergences()).toEqual([expect.objectContaining({ itemId: 'pp_dip' })]);
  });
});
