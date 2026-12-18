import { beforeEach, describe, expect, it } from 'vitest';

/**
 * W7-R3-F4 — the GET path consulted no breaker.
 *
 * `post()` failed fast when its breaker was open, but `get()` never looked at
 * breaker state, so a tripped (or manually opened) breaker only shed POSTs
 * while every read — the store directory, /health, per-store status — kept
 * dialling the proxy. The UI claimed circuit-breaker protection that reads did
 * not get. `get()` now mirrors the POST guard and throws BEFORE any network
 * call.
 */

vi.mock('@/config/firebase', () => ({
  db: {},
  auth: { currentUser: { getIdToken: async () => 'id-token' } },
}));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  getDocs: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
}));

import { HttpPetpoojaGateway } from '../src/core/integrations/petpooja/httpGateway';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

function makeGateway(calls: string[]) {
  const fetchImpl = (async (url: any) => {
    calls.push(String(url));
    if (String(url).includes('/admin/stores')) return json({ stores: [] });
    return json({ status: 'healthy' });
  }) as typeof fetch;
  return new HttpPetpoojaGateway({
    functionsBaseUrl: 'https://proxy.test/api',
    fetchImpl,
    outboxKey: 'test.outbox.get-breaker',
    breakerThreshold: 5,
  });
}

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    // non-DOM env
  }
});

describe('GET paths respect the circuit breaker', () => {
  it('an open global breaker makes getStores reject without fetching', async () => {
    const calls: string[] = [];
    const gw = makeGateway(calls);

    await gw.tripBreaker('global');
    calls.length = 0;

    await expect(gw.getStores()).rejects.toThrow(/Circuit breaker OPEN for global/);
    expect(calls).toEqual([]);

    // Closing the breaker restores the read.
    await gw.resetBreaker('global');
    await expect(gw.getStores()).resolves.toEqual([]);
    expect(calls.some((url) => url.includes('/admin/stores'))).toBe(true);
  });

  it('an open menu:<branch> breaker makes getStoreStatus fail fast', async () => {
    const calls: string[] = [];
    const gw = makeGateway(calls);

    await gw.tripBreaker('menu:branch_1');
    calls.length = 0;

    const state = await gw.getStoreStatus('branch_1');
    expect(calls).toEqual([]);
    expect(state.circuitBreaker).toBe('open');
    expect(state.posTerminalOnline).toBe(false);
  });

  it('an open global breaker makes the health read fail fast instead of dialling out', async () => {
    const calls: string[] = [];
    const gw = makeGateway(calls);

    await gw.tripBreaker('global');
    calls.length = 0;

    const health = await gw.getHealth();
    expect(calls).toEqual([]);
    expect(health.connected).toBe(false);
    expect(health.status).toBe('degraded');
    expect(health.message).toContain('Circuit breaker OPEN for global');
  });
});
