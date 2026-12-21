import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

import { partnerFunctionsApi, PETPOOJA_SYNC_TIMEOUT_MS } from './partnerFunctionsApi';

/**
 * POST /petpooja/syncMenu pulls the whole POS catalog server-side. The
 * apiRequest defaults (20s timeout, 1 retry) are wrong for it: a client
 * abort does not stop the server pull, and the retry launches a second
 * concurrent sync. The call must run retries: 0 with a longer ceiling.
 */
describe('partnerFunctionsApi.syncPetpoojaMenu retry/timeout contract', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://example.invalid/api');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  it('matches the deployed api 60s ceiling instead of outwaiting a killed request', () => {
    expect(PETPOOJA_SYNC_TIMEOUT_MS).toBeGreaterThan(30_000);
    expect(PETPOOJA_SYNC_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  });

  it('does not retry a transient failure (exactly one attempt)', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'upstream unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(partnerFunctionsApi.syncPetpoojaMenu('branch_a')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.invalid/api/petpooja/syncMenu');
  });

  it('still returns the sync result on success', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ itemCount: 42, categoriesCount: 7 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(partnerFunctionsApi.syncPetpoojaMenu('branch_a')).resolves.toMatchObject({
      itemCount: 42,
      categoriesCount: 7,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
