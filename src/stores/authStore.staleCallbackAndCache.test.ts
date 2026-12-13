/** @vitest-environment jsdom */
/**
 * Regression tests for two partner auth defects:
 *  1. Stale onAuthStateChanged callback: an operator who signs OUT while the
 *     bootstrap profile lookup is in flight must not be resurrected by that
 *     late callback (auth.currentUser === null after sign-out).
 *  2. Offline-grace cache validation: a cached profile whose role is not a
 *     valid operator role, or whose profile id does not match the signed-in
 *     UID, must never be restored — and the invalid cache must be purged.
 *     A well-formed cache for the same UID still restores (control).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { currentUser: null as unknown },
  signOut: vi.fn(async () => undefined),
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
  hasPersistedUserCaches: vi.fn(() => false),
}));

const CACHE_KEY = 'burg.partner.auth.cachedProfile';

function fakeFirebaseUser(overrides: Record<string, unknown> = {}) {
  return {
    uid: 'staff-1',
    email: 'staff@example.com',
    getIdToken: vi.fn(async () => 'token'),
    getIdTokenResult: vi.fn(async () => ({ claims: {} })),
    ...overrides,
  };
}

const offlineError = () =>
  Object.assign(new Error('network'), { code: 'auth/network-request-failed' });

describe('authStore — stale callback + offline cache validation', () => {
  beforeEach(async () => {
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
      user: null,
      firebaseUser: null,
      loading: true,
      error: null,
      offlineNotice: null,
    });
    useAuthStore.getState().initialize();
    return useAuthStore;
  }

  function seedCache(profile: Record<string, unknown>, savedAt = Date.now()) {
    window.localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ uid: 'staff-1', profile, savedAt }),
    );
  }

  it('stale callback: sign-out during profile lookup is not resurrected', async () => {
    const useAuthStore = await boot();
    const user = fakeFirebaseUser();
    mocks.auth.currentUser = user;
    // The operator signs out mid-lookup: currentUser flips to null before
    // the admins read resolves.
    mocks.getDoc.mockImplementation(async (ref: { path: string }) => {
      mocks.auth.currentUser = null;
      if (ref.path.startsWith('admins/')) {
        return {
          exists: () => true,
          data: () => ({ role: 'branch_staff', branchIds: ['branch-1'] }),
        };
      }
      return { exists: () => false, data: () => undefined };
    });

    await mocks.authCallback!(user);

    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.firebaseUser).toBeNull();
    // The late callback must not rewrite the cache sign-out just cleared.
    expect(window.localStorage.getItem(CACHE_KEY)).toBeNull();
  });

  it('offline grace: a non-operator cached role is rejected and purged', async () => {
    const useAuthStore = await boot();
    seedCache({ id: 'staff-1', name: 'Mallory', role: 'customer', branchIds: ['branch-1'] });
    mocks.getDoc.mockRejectedValue(offlineError());
    const user = fakeFirebaseUser();
    mocks.auth.currentUser = user;

    await mocks.authCallback!(user);

    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.offlineNotice).toBeNull();
    expect(window.localStorage.getItem(CACHE_KEY)).toBeNull();
  });

  it('offline grace: a cached profile id mismatched to the UID is rejected and purged', async () => {
    const useAuthStore = await boot();
    seedCache({ id: 'someone-else', name: 'Other', role: 'branch_staff', branchIds: [] });
    mocks.getDoc.mockRejectedValue(offlineError());
    const user = fakeFirebaseUser();
    mocks.auth.currentUser = user;

    await mocks.authCallback!(user);

    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.offlineNotice).toBeNull();
    expect(window.localStorage.getItem(CACHE_KEY)).toBeNull();
  });

  it('offline grace control: a well-formed cache for the same UID still restores', async () => {
    const useAuthStore = await boot();
    seedCache({ id: 'staff-1', name: 'Staff One', role: 'branch_staff', branchIds: ['branch-1'] });
    mocks.getDoc.mockRejectedValue(offlineError());
    const user = fakeFirebaseUser();
    mocks.auth.currentUser = user;

    await mocks.authCallback!(user);

    const state = useAuthStore.getState();
    expect(state.user?.id).toBe('staff-1');
    expect(state.user?.role).toBe('branch_staff');
    expect(state.offlineNotice).toMatch(/Offline/);
  });
});
