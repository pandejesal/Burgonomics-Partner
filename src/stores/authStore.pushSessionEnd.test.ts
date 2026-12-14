/** @vitest-environment jsdom */
/**
 * Session-end push cleanup wiring (audit defect 2): signOut, expireSession and
 * Firebase's null event must all run the ONE shared detach helper BEFORE the
 * auth session is torn down (the endpoints require auth). The helper itself
 * (confirmed-detach-only token clear, pending replay record) is covered by
 * pushNotifications.detach.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { currentUser: null as unknown },
  signOut: vi.fn(async () => undefined),
  onAuthStateChanged: vi.fn(),
  getDoc: vi.fn(),
  clearAppCaches: vi.fn(),
  detachPushSession: vi.fn(async (_uid?: string | null) => 'detached' as const),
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

vi.mock('@/shared/platform/pushNotifications', () => ({
  detachPushSession: mocks.detachPushSession,
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  SESSION_EXPIRED_EVENT: 'burgonomics:session-expired',
  SESSION_EXPIRED_MESSAGE: 'Session expired. Please sign in again.',
}));

const fakeFirebaseUser = () => ({
  uid: 'staff-1',
  email: 'staff@example.com',
  getIdToken: vi.fn(async () => 'token'),
  getIdTokenResult: vi.fn(async () => ({ claims: {} })),
});

describe('authStore — session-end push cleanup wiring', () => {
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

  async function bootSignedIn() {
    const { useAuthStore } = await import('@/stores/authStore');
    const firebaseUser = fakeFirebaseUser();
    mocks.auth.currentUser = firebaseUser;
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
      firebaseUser: firebaseUser as never,
      loading: false,
      error: null,
      offlineNotice: null,
    });
    return { useAuthStore, firebaseUser };
  }

  it('signOut detaches the push session before signing out of Firebase', async () => {
    const { useAuthStore } = await bootSignedIn();

    await useAuthStore.getState().signOut();

    expect(mocks.detachPushSession).toHaveBeenCalledWith('staff-1');
    expect(mocks.detachPushSession.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.signOut.mock.invocationCallOrder[0],
    );
  });

  it('expireSession detaches the push session before signing out', async () => {
    const { useAuthStore } = await bootSignedIn();

    await useAuthStore.getState().expireSession();

    expect(mocks.detachPushSession).toHaveBeenCalledWith('staff-1');
    expect(mocks.detachPushSession.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.signOut.mock.invocationCallOrder[0],
    );
  });

  it('a Firebase null event with a departing session also runs the detach', async () => {
    const { useAuthStore } = await bootSignedIn();
    useAuthStore.getState().initialize();
    expect(mocks.authCallback).toBeTypeOf('function');
    mocks.auth.currentUser = null;

    await mocks.authCallback!(null);

    expect(mocks.detachPushSession).toHaveBeenCalledWith('staff-1');
  });
});
