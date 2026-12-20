import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

import {
  FIRESTORE_IN_LIMIT,
  chunkPlanCoversScope,
  isScopeTruncated,
  resolveBoardStoreFilter,
  scopeTruncationNotice,
  resolveOrderReadScope,
  chunkOrderBranchIds,
  resolveStoreBranchId,
  resolveStoreRestId,
  clearStoreLinkCache,
  normalizeBranchTargetId,
  resolveScopedBranchIds,
} from './branchScope';

describe('scopeTruncationNotice (F6)', () => {
  it('is silent when the whole scope fits the Firestore `in` cap', () => {
    expect(scopeTruncationNotice([])).toBeNull();
    expect(scopeTruncationNotice(['a', 'b'])).toBeNull();
    expect(isScopeTruncated(Array.from({ length: FIRESTORE_IN_LIMIT }, (_, i) => `b${i}`))).toBe(
      false,
    );
  });

  it('states how many outlets are read when the scope is truncated', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `branch_${i}`);
    const notice = scopeTruncationNotice(ids);
    expect(notice).toContain(`first ${FIRESTORE_IN_LIMIT} of 12`);
    expect(notice).toMatch(/narrow the outlet filter/i);
  });
});

describe('normalizeBranchTargetId (aggregate is never a write target)', () => {
  it("maps 'all', blank and whitespace to null", () => {
    expect(normalizeBranchTargetId('all')).toBeNull();
    expect(normalizeBranchTargetId('')).toBeNull();
    expect(normalizeBranchTargetId('   ')).toBeNull();
    expect(normalizeBranchTargetId(null)).toBeNull();
    expect(normalizeBranchTargetId(undefined)).toBeNull();
  });

  it('trims a concrete outlet id', () => {
    expect(normalizeBranchTargetId(' branch_a ')).toBe('branch_a');
  });
});

describe('resolveScopedBranchIds (persisted selection)', () => {
  const owner = { role: 'branch_owner' as const, branchIds: ['branch_a', 'branch_b'] };

  it("treats a persisted 'all' as the full assigned scope, not a branch", () => {
    expect(resolveScopedBranchIds(owner, 'all')).toEqual(['branch_a', 'branch_b']);
  });

  it('clamps a forged selection to the assigned scope', () => {
    expect(resolveScopedBranchIds(owner, 'branch_z')).toEqual(['branch_a', 'branch_b']);
  });

  it('honours a selection inside the assigned scope', () => {
    expect(resolveScopedBranchIds(owner, 'branch_b')).toEqual(['branch_b']);
  });
});

describe('order read scope', () => {
  it('treats support as global, but never regional', () => {
    expect(resolveOrderReadScope('support', [], null, null)).toEqual({ global: true, branchIds: [] });
    expect(resolveOrderReadScope('regional_manager', ['forged'], null, null)).toEqual({ global: false, branchIds: [] });
  });

  it('requires a valid authoritative regional registry and intersects selection', () => {
    const registry = { role: 'regional_manager', branchIds: ['a', 'b'] };
    expect(resolveOrderReadScope('regional_manager', ['forged'], 'b', registry)).toEqual({ global: false, branchIds: ['b'] });
    expect(resolveOrderReadScope('regional_manager', ['forged'], 'foreign', registry)).toEqual({ global: false, branchIds: [] });
    expect(resolveOrderReadScope('regional_manager', ['a'], null, { role: 'regional_manager', branchIds: ['a', 3] })).toEqual({ global: false, branchIds: [] });
    expect(resolveOrderReadScope('regional_manager', ['a'], null, { role: 'support', branchIds: ['a'] })).toEqual({ global: false, branchIds: [] });
  });

  it('keeps every assigned branch in bounded query chunks', () => {
    const ids = Array.from({ length: 23 }, (_, i) => `branch-${i}`);
    const chunks = chunkOrderBranchIds(ids);
    expect(chunks.map((chunk) => chunk.length)).toEqual([10, 10, 3]);
    expect(chunks.flat()).toEqual(ids);
  });

  it('proves a chunk plan covers the scope, and rejects a partial or over-cap one', () => {
    const ids = Array.from({ length: 23 }, (_, i) => `branch-${i}`);
    // The default plan is the actual read: every assigned outlet, all chunks.
    expect(chunkPlanCoversScope(ids)).toBe(true);
    expect(chunkPlanCoversScope([])).toBe(true);

    // A dropped chunk leaves outlets unread: the notice must stay honest.
    expect(chunkPlanCoversScope(ids, chunkOrderBranchIds(ids).slice(0, 2))).toBe(false);
    // A chunk past the `in` cap is not a query Firestore would accept.
    expect(chunkPlanCoversScope(ids, [ids.slice(0, 11)])).toBe(false);
    // Duplicates waste slots but do not hide any outlet.
    expect(chunkPlanCoversScope(['a', 'a'], [['a']])).toBe(true);
  });
});

describe('resolveBoardStoreFilter (F8)', () => {
  it('reads the full assigned scope for a multi-outlet branch_owner', () => {
    expect(resolveBoardStoreFilter('branch_owner', ['branch_a', 'branch_b'], 'all')).toBeNull();
  });

  it('lets the outlet filter narrow within the assigned scope', () => {
    expect(resolveBoardStoreFilter('branch_owner', ['branch_a', 'branch_b'], 'branch_b')).toBe(
      'branch_b',
    );
  });

  it('never widens a scoped role to an outlet it does not own', () => {
    // localStorage is user-writable; a forged selection must fall back to the
    // real scope (null = all assigned branches, still server-clamped).
    expect(resolveBoardStoreFilter('branch_owner', ['branch_a', 'branch_b'], 'branch_z')).toBeNull();
  });

  it('keeps the UI selection for global roles', () => {
    expect(resolveBoardStoreFilter('brand_owner', ['branch_a'], 'branch_z')).toBe('branch_z');
    expect(resolveBoardStoreFilter('brand_owner', ['branch_a'], 'all')).toBeNull();
  });
});

describe('resolveStoreBranchId (server link + legacy branchId fallback)', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    clearStoreLinkCache();
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://example.invalid/api');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  it('resolves via GET /stores/:storeId/link and caches repeated lookups', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ storeId: 'str_1', branchId: 'br_server', restId: 'rest_1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(resolveStoreBranchId('str_1')).resolves.toBe('br_server');
    await expect(resolveStoreBranchId({ id: 'str_1', branchId: 'br_legacy' })).resolves.toBe(
      'br_server',
    );
    await expect(resolveStoreRestId('str_1')).resolves.toBe('rest_1');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown as [string])[0])).toBe(
      'https://example.invalid/api/stores/str_1/link',
    );
  });

  it('falls back to legacy branchId on 404 and never reads raw partnerBranchId', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;

    await expect(
      resolveStoreBranchId('str_legacy', { partnerBranchId: 'raw_ignored', branchId: 'br_legacy' }),
    ).resolves.toBe('br_legacy');

    await expect(
      resolveStoreBranchId({ id: 'str_raw_only', partnerBranchId: 'raw_ignored' }),
    ).resolves.toBeNull();
  });

  it('never invents a branch when unlinked or empty', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ storeId: 'str_empty', branchId: null, restId: null }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch;

    await expect(resolveStoreBranchId('str_empty', { branchId: '   ' })).resolves.toBeNull();
    await expect(resolveStoreBranchId('')).resolves.toBeNull();
    await expect(resolveStoreBranchId(null)).resolves.toBeNull();
  });

  it('evicts non-404 failures from cache so subsequent calls can retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'unavailable' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ storeId: 'str_retry', branchId: 'br_ok', restId: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(resolveStoreBranchId('str_retry')).rejects.toThrow(/500|unavailable/);
    await expect(resolveStoreBranchId('str_retry')).resolves.toBe('br_ok');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
