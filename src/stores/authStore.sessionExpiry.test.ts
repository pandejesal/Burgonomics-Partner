/** @vitest-environment jsdom */
/**
 * Session-expiry contract (authStore):
 *  - bootstrap forced refresh proving a REVOKED session expires locally
 *    (sign-out + cache purge + honest "Session expired" error) instead of
 *    falling through to cached claims that 401 on every action;
 *  - a transient (offline) refresh failure still falls through to grace;
 *  - the API layer's session-expired signal expires the session once.
 * Only the Firebase boundary and clearAppCaches are mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { currentUser: null as unknown },
  signOut: vi.fn(async () => undefined),
  onAuthStateChanged: vi.fn(),
  getDoc: vi.fn(),
  clearAppCaches: vi.fn(),
  authCallback: null as null | ((user: unknown) => Promise<void>),
}));

vi.mock('firebase/auth', () => ({
  signInWithEmailAndPassword: vi.fn(),
  signOut: mocks.signOut,
  onAuthStateChanged: (_auth: unknown, cb: (user: unknown) => Promise<void>) => {
    mocks.authCallback = cb;
    return () => undefined;
  },
}));

vi.mock('@/config/firebase', () => ({
  auth: mocks.auth,
  db: {},
  getAppCheckToken: async () => null,
}));

vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  getDoc: mocks.getDoc,
  Timestamp: { now: () => ({ toMillis: () => Date.now() }) },
}));

vi.mock('@/core/session/clearAppCaches', () => ({
  clearAppCaches: mocks.clearAppCaches,
}));

const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeFirebaseUser(overrides: Record<string, unknown> = {}) {
  return {
    uid: 'staff-1',
    email: 'staff@example.com',
    getIdToken: vi.fn(async () => 'token'),
    getIdTokenResult: vi.fn(async () => ({ claims: {} })),
    ...overrides,
  };
}

describe('authStore — session expiry', () => {
  beforeEach(async () => {
    // Detach the PREVIOUS module instance's window listener before resetting
    // the registry — resetModules alone would leave it firing into this test.
    const prev = await import('@/stores/authStore').catch(() => null);
    prev?.__resetAuthListenersForTests();
    vi.resetModules();
    vi.clearAllMocks();
    mocks.auth.currentUser = null;
    mocks.authCallback = null;
    window.localStorage.clear();
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'test-project');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function boot() {
    const { useAuthStore } = await import('@/stores/authStore');
    useAuthStore.setState({
      user: {
        id: 'staff-1',
        name: 'Staff',
        email: 'staff@example.com',
        role: 'branch_staff',
        branchIds: ['branch-1'],
        cityIds: [],
        phone: '',
        createdAt: { toMillis: () => Date.now() },
      } as never,
      firebaseUser: fakeFirebaseUser() as never,
      loading: false,
      error: null,
      offlineNotice: null,
    });
    useAuthStore.getState().initialize();
    const api = await import('@/services/partnerFunctionsApi');
    return { useAuthStore, api };
  }

  it('bootstrap: a revoked forced refresh expires the session instead of falling through', async () => {
    const { useAuthStore, api } = await boot();
    window.localStorage.setItem(
      'burg.partner.auth.cachedProfile',
      JSON.stringify({ uid: 'staff-1', profile: {}, savedAt: Date.now() }),
    );
    const revokedUser = fakeFirebaseUser({
      getIdToken: vi.fn(async () => {
        throw Object.assign(new Error('revoked'), { code: 'auth/user-token-revoked' });
      }),
    });
    mocks.auth.currentUser = revokedUser;

    await mocks.authCallback!(revokedUser);

    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.getDoc).not.toHaveBeenCalled();
    expect(mocks.clearAppCaches).toHaveBeenCalled();
    expect(window.localStorage.getItem('burg.partner.auth.cachedProfile')).toBeNull();
    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.firebaseUser).toBeNull();
    expect(state.error).toBe(api.SESSION_EXPIRED_MESSAGE);
    expect(state.error).toMatch(/Session expired/);
  });

  it('bootstrap: a transient (offline) refresh failure still falls through, no expiry', async () => {
    const { useAuthStore, api } = await boot();
    const offline = Object.assign(new Error('network'), {
      code: 'auth/network-request-failed',
    });
    const user = fakeFirebaseUser({ getIdToken: vi.fn(async () => { throw offline; }) });
    mocks.auth.currentUser = user;
    mocks.getDoc.mockRejectedValue(offline);

    await mocks.authCallback!(user);

    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.clearAppCaches).not.toHaveBeenCalled();
    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.error).not.toBe(api.SESSION_EXPIRED_MESSAGE);
  });

  it('session-expired signal expires the session once; repeats are no-ops', async () => {
    const { useAuthStore, api } = await boot();
    mocks.auth.currentUser = fakeFirebaseUser();

    api.notifySessionExpired('staff-1');
    await flush();
    api.notifySessionExpired('staff-1');
    window.dispatchEvent(new CustomEvent(api.SESSION_EXPIRED_EVENT));
    await flush();

    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.clearAppCaches).toHaveBeenCalledTimes(1);
    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.firebaseUser).toBeNull();
    expect(state.error).toBe(api.SESSION_EXPIRED_MESSAGE);
  });

  it('a stale terminal-401 signal for an older uid never expires a newer login', async () => {
    const { useAuthStore, api } = await boot();
    const newer = fakeFirebaseUser({ uid: 'staff-2' });
    mocks.auth.currentUser = newer;
    const current = useAuthStore.getState().user!;
    useAuthStore.setState({
      user: { ...current, id: 'staff-2' } as never,
      firebaseUser: newer as never,
    });

    window.dispatchEvent(
      new CustomEvent(api.SESSION_EXPIRED_EVENT, {
        detail: { message: api.SESSION_EXPIRED_MESSAGE, uid: 'staff-1' },
      }),
    );
    await flush();

    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.clearAppCaches).not.toHaveBeenCalled();
    expect(useAuthStore.getState().firebaseUser).toBe(newer);
    expect(useAuthStore.getState().error).not.toBe(api.SESSION_EXPIRED_MESSAGE);
  });
});
