/** @vitest-environment jsdom */
/**
 * 401 recovery: a server-side role change/revocation revokes refresh tokens,
 * leaving a stale ID token that 401s. apiRequest must force ONE
 * getIdToken(true) retry; only if that fails (or still 401s) may it emit the
 * session-expired signal that clears the session — never a bare 401 loop.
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
  ApiRequestError,
  SESSION_EXPIRED_EVENT,
  SESSION_EXPIRED_MESSAGE,
  __resetSessionExpiredSignalForTests,
} from './partnerFunctionsApi';

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('partnerFunctionsApi — 401 forced-refresh recovery', () => {
  const realFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let expiredEvents: number;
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

  it('retries a 401 exactly once with a forced refresh and uses the fresh token', async () => {
    const getIdToken = vi
      .fn()
      .mockResolvedValueOnce('stale-token')
      .mockResolvedValueOnce('fresh-token');
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken };
    // Snapshot headers per call: apiRequest reuses one headers object across
    // attempts, so reading mock.calls afterwards would show the LAST value.
    const seenAuth: Array<string | undefined> = [];
    const queue = [json({ error: 'Unauthorized' }, 401), json({ linked: false }, 200)];
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      seenAuth.push((init.headers as Record<string, string>).Authorization);
      return queue.shift()!;
    });

    // retries: 0 — the forced-auth retry must not depend on transient retries.
    const result = await partnerFunctionsApi.getPetpoojaStatus('branch-1');

    expect(result).toEqual({ linked: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getIdToken).toHaveBeenCalledTimes(2);
    expect(getIdToken).toHaveBeenLastCalledWith(true);
    expect(seenAuth).toEqual(['Bearer stale-token', 'Bearer fresh-token']);
    expect(expiredEvents).toBe(0);
  });

  it('emits session-expired and throws the honest message when the forced refresh fails', async () => {
    const revoked = Object.assign(new Error('revoked'), { code: 'auth/user-token-revoked' });
    const getIdToken = vi.fn().mockResolvedValueOnce('stale-token').mockRejectedValueOnce(revoked);
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken };
    fetchMock.mockResolvedValueOnce(json({ error: 'Unauthorized' }, 401));

    const failure = partnerFunctionsApi.resolvePetpoojaKot({ orderId: 'o1', resolution: 'retry' });
    await expect(failure).rejects.toBeInstanceOf(ApiRequestError);
    await expect(failure).rejects.toMatchObject({
      status: 401,
      message: SESSION_EXPIRED_MESSAGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(expiredEvents).toBe(1);
  });

  it('emits session-expired after a second 401, with no third request and no second refresh', async () => {
    const getIdToken = vi
      .fn()
      .mockResolvedValueOnce('stale-token')
      .mockResolvedValueOnce('fresh-token');
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken };
    fetchMock
      .mockResolvedValueOnce(json({ error: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(json({ error: 'Still unauthorized' }, 401));

    const failure = partnerFunctionsApi.resolvePetpoojaKot({ orderId: 'o1', resolution: 'retry' });
    await expect(failure).rejects.toMatchObject({
      status: 401,
      message: SESSION_EXPIRED_MESSAGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getIdToken).toHaveBeenCalledTimes(2);
    expect(expiredEvents).toBe(1);
  });

  it('dedupes concurrent/session-wide expiries to a single signal per uid', async () => {
    const revoked = Object.assign(new Error('revoked'), { code: 'auth/user-token-revoked' });
    firebase.auth.currentUser = {
      uid: 'staff-1',
      getIdToken: vi.fn().mockResolvedValue('stale-token'),
    };
    // Forced refresh yields the same stale token shape but rejects:
    firebase.auth.currentUser.getIdToken = vi
      .fn()
      .mockResolvedValueOnce('stale-token')
      .mockRejectedValueOnce(revoked)
      .mockResolvedValueOnce('stale-token')
      .mockRejectedValueOnce(revoked);
    fetchMock.mockImplementation(async () => json({ error: 'Unauthorized' }, 401));

    await expect(
      partnerFunctionsApi.resolvePetpoojaKot({ orderId: 'o1', resolution: 'retry' }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      partnerFunctionsApi.resolvePetpoojaKot({ orderId: 'o2', resolution: 'printed' }),
    ).rejects.toMatchObject({ status: 401 });

    expect(expiredEvents).toBe(1);
  });

  it('401 with no signed-in user still surfaces session-expired (nothing to refresh)', async () => {
    firebase.auth.currentUser = null;
    fetchMock.mockResolvedValueOnce(json({ error: 'Unauthorized' }, 401));

    await expect(
      partnerFunctionsApi.resolvePetpoojaKot({ orderId: 'o1', resolution: 'retry' }),
    ).rejects.toMatchObject({ status: 401, message: SESSION_EXPIRED_MESSAGE });
    expect(expiredEvents).toBe(1);
  });

  it('preserves HTTP status on exhausted retryable (503) errors so callers can classify unknown vs error', async () => {
    firebase.auth.currentUser = null;
    fetchMock.mockImplementation(async () => json({ error: 'status service unavailable' }, 503));

    const failure = partnerFunctionsApi.getPetpoojaStatus('branch-1');
    await expect(failure).rejects.toBeInstanceOf(ApiRequestError);
    await expect(failure).rejects.toMatchObject({
      status: 503,
      message: 'status service unavailable',
    });
  });

  it('non-401 errors are untouched: no refresh, no signal', async () => {
    const getIdToken = vi.fn(async () => 'fresh-token');
    firebase.auth.currentUser = { uid: 'staff-1', getIdToken };
    fetchMock.mockResolvedValueOnce(json({ error: 'Forbidden branch' }, 403));

    await expect(
      partnerFunctionsApi.resolvePetpoojaKot({ orderId: 'o1', resolution: 'retry' }),
    ).rejects.toMatchObject({ status: 403, message: 'Forbidden branch' });
    expect(getIdToken).toHaveBeenCalledTimes(1);
    expect(getIdToken).not.toHaveBeenCalledWith(true);
    expect(expiredEvents).toBe(0);
  });
});
