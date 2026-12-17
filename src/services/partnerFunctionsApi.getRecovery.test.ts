/** @vitest-environment jsdom */
/**
 * Regression: apiGet must mirror apiRequest's terminal-401 handling and
 * fail closed on a malformed 200 body instead of returning `null` as T.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const firebase = vi.hoisted(() => ({
  auth: {
    currentUser: null as null | {
      uid: string;
      getIdToken: (forceRefresh?: boolean) => Promise<string>;
    },
  },
  getAppCheckToken: vi.fn(async () => null),
}));

vi.mock('@/config/firebase', () => ({
  auth: firebase.auth,
  db: {},
  getAppCheckToken: firebase.getAppCheckToken,
}));

import {
  partnerFunctionsApi,
  SESSION_EXPIRED_EVENT,
  SESSION_EXPIRED_MESSAGE,
  __resetSessionExpiredSignalForTests,
} from './partnerFunctionsApi';

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('partnerFunctionsApi apiGet — 401 signal + response validation', () => {
  const realFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let expiredEvents = 0;
  const onExpired = () => {
    expiredEvents += 1;
  };

  beforeEach(() => {
    __resetSessionExpiredSignalForTests();
    expiredEvents = 0;
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://example.invalid/api');
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
    firebase.auth.currentUser = null;
  });

  it('emits session-expired when the forced-refresh retry also 401s', async () => {
    const getIdToken = vi
      .fn()
      .mockResolvedValueOnce('stale-token')
      .mockResolvedValueOnce('fresh-token');
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken };
    fetchMock
      .mockResolvedValueOnce(json({ error: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(json({ error: 'Still unauthorized' }, 401));

    await expect(partnerFunctionsApi.listCoupons()).rejects.toMatchObject({
      status: 401,
      message: SESSION_EXPIRED_MESSAGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getIdToken).toHaveBeenLastCalledWith(true);
    expect(expiredEvents).toBe(1);
  });

  it('rejects a non-JSON 200 body instead of resolving null', async () => {
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken: vi.fn(async () => 'token') };
    fetchMock.mockResolvedValueOnce(
      new Response('<html>Bad Gateway</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    await expect(partnerFunctionsApi.listCoupons()).rejects.toThrow(
      /Invalid response from server \(200\): expected JSON/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(expiredEvents).toBe(0);
  });

  it('rejects an empty 200 body instead of resolving null', async () => {
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken: vi.fn(async () => 'token') };
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    await expect(partnerFunctionsApi.listCoupons()).rejects.toThrow(
      /Invalid response from server \(200\): expected JSON/,
    );
    expect(expiredEvents).toBe(0);
  });

  it('still resolves a valid JSON 200 body', async () => {
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken: vi.fn(async () => 'token') };
    fetchMock.mockResolvedValueOnce(json({ coupons: [] }, 200));

    await expect(partnerFunctionsApi.listCoupons()).resolves.toEqual({ coupons: [] });
    expect(expiredEvents).toBe(0);
  });

  it('retries one transient 503 honoring Retry-After, then returns the JSON body', async () => {
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken: vi.fn(async () => 'token') };
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'busy' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },
        }),
      )
      .mockResolvedValueOnce(json({ coupons: [] }, 200));

    await expect(partnerFunctionsApi.listCoupons()).resolves.toEqual({ coupons: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(expiredEvents).toBe(0);
  });

  it('attributes a terminal 401 to the uid whose request failed even if a newer login swaps in during refresh', async () => {
    let expiredDetail: { uid?: string | null } | undefined;
    const onDetail = (event: Event) => {
      expiredDetail = (event as CustomEvent<{ uid?: string | null }>).detail;
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onDetail);
    try {
      const getIdToken = vi.fn(async (force?: boolean) => {
        if (force) {
          // A fast re-login replaces the terminal operator mid-refresh.
          firebase.auth.currentUser = { uid: 'staff-2', getIdToken: vi.fn(async () => 'token-2') };
          return 'fresh-token-old-user';
        }
        return 'stale-token';
      });
      firebase.auth.currentUser = { uid: 'staff-1', getIdToken };
      fetchMock.mockResolvedValueOnce(json({ error: 'Unauthorized' }, 401));

      await expect(partnerFunctionsApi.listCoupons()).rejects.toMatchObject({ status: 401 });
      expect(expiredEvents).toBe(1);
      expect(expiredDetail?.uid).toBe('staff-1');
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, onDetail);
    }
  });
});
