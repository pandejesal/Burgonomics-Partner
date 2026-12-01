/**
 * POS-stock divergence ledger — WIRE contract (real `fetch` mocked, not the API
 * module), because the whole point is that a failed push's record leaves this
 * device and reaches every other device at the outlet.
 *
 * Server side (functions/src/index.ts + modules/petpooja/posSyncDivergence.ts):
 *   POST /pos-sync/divergences/report   {branchId, itemId, productId?, wantInStock,
 *                                        lastError?, attemptedAtMs?}
 *     → {branchId, itemId, wantInStock, attempts, created, reused}
 *     `itemId` is the PETPOOJA item id; `attempts` counts failed RETRIES and is
 *     only incremented when `attemptedAtMs` is newer than the attempt already
 *     recorded (so a replayed report counts once).
 *   POST /pos-sync/divergences/resolve  {branchId, itemId}
 *     → {branchId, itemId, cleared}   (absent row ⇒ 200, cleared:false)
 *
 * Both are brand-or-own-branch authorized and are the ONLY writers: the rules
 * deny every client write on the collection.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock('@/config/firebase', () => ({
  db: {},
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

// The listener query is asserted structurally (path + constraints), so the
// Firestore SDK surface is stubbed rather than booted. Nothing here touches a
// network primitive except the mocked fetch.
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, path: string) => ({ path }),
  doc: (_db: unknown, path: string, id: string) => ({ path: `${path}/${id}`, id }),
  query: (ref: any, ...constraints: any[]) => ({ ref, constraints }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  orderBy: (field: string, direction: string) => ({ field, direction }),
  onSnapshot: vi.fn(() => () => undefined),
}));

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

import { partnerFunctionsApi } from '../src/services/partnerFunctionsApi';
import {
  clearPosStockDivergenceEverywhere,
  divergencesFromDocs,
  posSyncDivergenceDocId,
  posSyncDivergenceQuery,
  reportPosStockDivergence,
} from '../src/features/menu/services/posSyncDivergence';
import { loadPendingPosStockPushes } from '../src/features/menu/services/posSyncPending';

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const REPORT_OK = {
  branchId: 'branch_one',
  itemId: 'pp_paneer',
  wantInStock: false,
  attempts: 0,
  created: true,
  reused: false,
};

beforeEach(() => {
  storage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('POST /pos-sync/divergences/report', () => {
  it('sends the POS item id and the wanted state, and returns the server verdict', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, REPORT_OK));

    const res = await partnerFunctionsApi.reportPosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
      lastError: 'petpooja 503',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/pos-sync/divergences/report');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
      lastError: 'petpooja 503',
    });
    expect(res).toEqual(REPORT_OK);
  });

  it('omits absent optional fields instead of sending undefined', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, REPORT_OK));

    await partnerFunctionsApi.reportPosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      wantInStock: true,
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(['branchId', 'itemId', 'wantInStock']);
  });

  it('carries the failed-retry timestamp the server counts attempts from', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ...REPORT_OK, attempts: 1, created: false }));

    const res = await partnerFunctionsApi.reportPosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      wantInStock: false,
      lastError: 'petpooja still down',
      attemptedAtMs: 1_700_000_000_000,
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).attemptedAtMs).toBe(1_700_000_000_000);
    expect(res.attempts).toBe(1);
  });

  it('surfaces a refusal instead of reporting the divergence as recorded', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(403, { error: 'Forbidden: branch is outside your assigned branches' }),
    );

    await expect(
      partnerFunctionsApi.reportPosStockDivergence({
        branchId: 'branch_two',
        itemId: 'pp_paneer',
        wantInStock: false,
      }),
    ).rejects.toThrow(/outside your assigned branches/);
  });
});

describe('POST /pos-sync/divergences/resolve', () => {
  it('clears the row by POS item id', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { branchId: 'branch_one', itemId: 'pp_paneer', cleared: true }),
    );

    const res = await partnerFunctionsApi.resolvePosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/pos-sync/divergences/resolve');
    expect(JSON.parse(String(init.body))).toEqual({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
    });
    expect(res.cleared).toBe(true);
  });

  it('treats an already-cleared row as a success, not a retry', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { branchId: 'branch_one', itemId: 'pp_paneer', cleared: false }));

    const res = await partnerFunctionsApi.resolvePosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
    });

    expect(res.cleared).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is not replayed on a transient status (one clear, no duplicate delete)', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: 'busy' }));

    await expect(
      partnerFunctionsApi.resolvePosStockDivergence({ branchId: 'branch_one', itemId: 'pp_paneer' }),
    ).rejects.toThrow(/busy/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('the client reports server-first and keeps the device ledger only as a fallback', () => {
  it('writes nothing locally when the server accepted the divergence', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, REPORT_OK));

    const target = await reportPosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
      lastError: 'petpooja 503',
    });

    expect(target).toBe('server');
    expect(loadPendingPosStockPushes('branch_one')).toEqual([]);
  });

  it('falls back to the device ledger when the report cannot reach the server', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const target = await reportPosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: true,
      lastError: 'petpooja 503',
    });

    expect(target).toBe('device');
    expect(loadPendingPosStockPushes('branch_one')).toEqual([
      expect.objectContaining({
        branchId: 'branch_one',
        productId: 'prod_paneer',
        petpoojaItemId: 'pp_paneer',
        inStock: true,
        attempts: 0,
        lastError: 'petpooja 503',
      }),
    ]);
  });

  it('clears the local copy as soon as a later report reaches the server', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await reportPosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
    });
    expect(loadPendingPosStockPushes('branch_one')).toHaveLength(1);

    fetchMock.mockResolvedValueOnce(jsonResponse(200, REPORT_OK));
    await reportPosStockDivergence({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
      wantInStock: false,
    });

    expect(loadPendingPosStockPushes('branch_one')).toEqual([]);
  });

  it('reports a POS-accepted-but-uncleared row instead of claiming a clean ledger', async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: 'ledger write failed' }));

    const target = await clearPosStockDivergenceEverywhere({
      branchId: 'branch_one',
      itemId: 'pp_paneer',
      productId: 'prod_paneer',
    });

    expect(target).toBe('server-error');
  });
});

describe('the listener reads the server collection, not the device', () => {
  it('queries the outlet with an equality filter and the indexed sort', () => {
    const built = posSyncDivergenceQuery('branch_one') as unknown as {
      ref: { path: string };
      constraints: Array<Record<string, unknown>>;
    };

    expect(built.ref.path).toBe('pos_sync_divergences');
    // where(branchId ==) is what the Firestore read rule can prove for a LIST;
    // orderBy(updatedAt desc) is what the composite index covers.
    expect(built.constraints).toEqual([
      { field: 'branchId', op: '==', value: 'branch_one' },
      { field: 'updatedAt', direction: 'desc' },
    ]);
  });

  it('maps snapshot docs to rows and drops anything malformed', () => {
    const rows = divergencesFromDocs([
      {
        data: () => ({
          branchId: 'branch_one',
          itemId: 'pp_paneer',
          productId: 'prod_paneer',
          wantInStock: false,
          attempts: 2,
          lastError: 'petpooja 503',
          updatedAt: { toMillis: () => 1_700_000_000_000 },
        }),
      },
      { data: () => ({ branchId: 'branch_one', itemId: 'pp_ghost' }) },
      { data: () => null },
    ]);

    expect(rows).toEqual([
      {
        branchId: 'branch_one',
        itemId: 'pp_paneer',
        productId: 'prod_paneer',
        wantInStock: false,
        attempts: 2,
        lastError: 'petpooja 503',
        updatedAtMs: 1_700_000_000_000,
      },
    ]);
  });

  it('derives the same deterministic row id the server writes', () => {
    expect(posSyncDivergenceDocId('branch_one', 'pp_paneer')).toBe('branch_one_pp_paneer');
  });
});
