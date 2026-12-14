import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Suspension enforcement at every session-establishing path:
 *
 * - authStore.signIn with a suspended admins doc: rejects with the generic
 *   auth copy (no suspension oracle), signs out, clears the cached profile
 *   AND the app caches, persists no session.
 * - authStore.initialize (session restore) with a suspended admins doc:
 *   resolves to a null session, signs out, clears caches.
 * - adminAuthService.login with a suspended admins doc: rejects with the
 *   existing generic credential copy, signs out, mints no session id.
 * - adminAuthService.checkAuthState with a suspended admins doc: null.
 * - Active admins pass every path unchanged (control).
 */

const h = vi.hoisted(() => ({
  store: {} as Record<string, string>,
  listeners: [] as Array<(user: any) => void>,
  signedOut: 0,
  signInCalls: 0,
  clearedAppCaches: 0,
  docs: {} as Record<string, any>,
  currentUser: null as any,
  auth: {} as Record<string, any>,
  transient: false,
}));

const CACHED_PROFILE_KEY = 'burg.partner.auth.cachedProfile';
const GENERIC_AUTH_ERROR = 'Invalid email or password, or your account lacks operator access.';

const TRANSIENT = () =>
  Object.assign(new Error('network request failed'), { code: 'auth/network-request-failed' });

function makeFirebaseUser(uid: string, claims: Record<string, unknown> = {}) {
  return {
    uid,
    email: `${uid}@example.com`,
    displayName: null,
    getIdToken: vi.fn(async () => 'id-token'),
    getIdTokenResult: vi.fn(async () => ({ claims })),
  };
}

beforeEach(() => {
  for (const k of Object.keys(h.store)) delete h.store[k];
  for (const k of Object.keys(h.docs)) delete h.docs[k];
  h.listeners.length = 0;
  h.signedOut = 0;
  h.signInCalls = 0;
  h.clearedAppCaches = 0;
  h.currentUser = null;
  h.transient = false;
  for (const k of Object.keys(h.auth)) delete h.auth[k];
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => h.store[k] ?? null,
      setItem: (k: string, v: string) => {
        h.store[k] = v;
      },
      removeItem: (k: string) => {
        delete h.store[k];
      },
    },
  };
  (globalThis as any).localStorage = (globalThis as any).window.localStorage;
});

afterEach(() => {
  delete (globalThis as any).window;
  delete (globalThis as any).localStorage;
  vi.resetModules();
});

async function loadAuthStore() {
  vi.doMock('firebase/auth', () => ({
    signInWithEmailAndPassword: vi.fn(async () => {
      h.signInCalls += 1;
      return { user: h.currentUser };
    }),
    signOut: vi.fn(async () => {
      h.signedOut += 1;
    }),
    onAuthStateChanged: (_auth: unknown, cb: (user: any) => void) => {
      h.listeners.push(cb);
      return () => undefined;
    },
  }));
  vi.doMock('@/config/firebase', () => ({ auth: h.auth, db: {} }));
  vi.doMock('@/core/session/clearAppCaches', () => ({
    clearAppCaches: vi.fn(() => {
      h.clearedAppCaches += 1;
    }),
  }));
  vi.doMock('firebase/firestore', () => ({
    doc: (_db: unknown, col: string, id: string) => ({ path: `${col}/${id}` }),
    getDoc: async (ref: { path: string }) => {
      if (h.transient) throw TRANSIENT();
      const data = h.docs[ref.path];
      if (data === undefined) return { exists: () => false, data: () => undefined };
      return { exists: () => true, data: () => data };
    },
    Timestamp: { now: () => ({ seconds: 1, nanoseconds: 0 }) },
  }));
  return await import('../src/stores/authStore');
}

async function loadAdminAuthService() {
  vi.doMock('@capacitor/core', () => ({
    Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
  }));
  vi.doMock('firebase/auth', () => ({
    signInWithEmailAndPassword: vi.fn(async () => {
      h.signInCalls += 1;
      return { user: h.currentUser };
    }),
    signOut: vi.fn(async () => {
      h.signedOut += 1;
    }),
    onAuthStateChanged: (_auth: unknown, cb: (user: any) => void) => {
      h.listeners.push(cb);
      return () => undefined;
    },
  }));
  vi.doMock('@/core/config/firebase', () => ({ auth: {}, db: {} }));
  vi.doMock('firebase/firestore', () => ({
    doc: (_db: unknown, col: string, id: string) => ({ path: `${col}/${id}` }),
    collection: (...segs: unknown[]) => ({ path: segs.join('/') }),
    getDoc: async (ref: { path: string }) => {
      const data = h.docs[ref.path];
      if (data === undefined) return { exists: () => false, data: () => undefined };
      return { exists: () => true, data: () => data };
    },
    setDoc: vi.fn(async () => undefined),
    updateDoc: vi.fn(async () => undefined),
  }));
  return await import('../src/admin/services/adminAuthService');
}

describe('Suspension at session-establishing paths', () => {
  it('signIn refuses a suspended admin: generic error, signed out, caches cleared, nothing persisted', async () => {
    h.docs['admins/uid_suspended'] = {
      role: 'branch_staff',
      branchIds: ['branch_surat_01'],
      active: false,
    };
    h.currentUser = makeFirebaseUser('uid_suspended');
    h.auth.currentUser = h.currentUser;
    const mod = await loadAuthStore();

    await expect(
      mod.useAuthStore.getState().signIn('op@example.com', 'correct-password')
    ).rejects.toThrow(GENERIC_AUTH_ERROR);

    const state = mod.useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.firebaseUser).toBeNull();
    expect(state.error).toBe(GENERIC_AUTH_ERROR);
    expect(h.signedOut).toBeGreaterThanOrEqual(1);
    expect(h.clearedAppCaches).toBeGreaterThanOrEqual(1);
    expect(h.store[CACHED_PROFILE_KEY]).toBeUndefined();
  });

  it('session restore (initialize) with a suspended admin resolves to a null session', async () => {
    h.docs['admins/uid_suspended'] = {
      role: 'branch_staff',
      branchIds: ['branch_surat_01'],
      active: false,
    };
    const mod = await loadAuthStore();

    mod.useAuthStore.getState().initialize();
    await h.listeners[0](makeFirebaseUser('uid_suspended'));
    // Allow the async resolve/sign-out to settle.
    await new Promise((r) => setTimeout(r, 0));

    const state = mod.useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(h.signedOut).toBeGreaterThanOrEqual(1);
    expect(h.clearedAppCaches).toBeGreaterThanOrEqual(1);
    expect(h.store[CACHED_PROFILE_KEY]).toBeUndefined();
  });

  it('signIn still admits an explicitly active admin (control)', async () => {
    h.docs['admins/uid_active'] = {
      role: 'branch_owner',
      fullName: 'Owner',
      branchIds: ['branch_surat_01'],
      active: true,
    };
    h.currentUser = makeFirebaseUser('uid_active');
    h.auth.currentUser = h.currentUser;
    const mod = await loadAuthStore();

    await mod.useAuthStore.getState().signIn('owner@example.com', 'correct-password');

    const state = mod.useAuthStore.getState();
    expect(state.user?.role).toBe('branch_owner');
    expect(state.error).toBeNull();
  });

  it('adminAuthService.login refuses a suspended admin with the generic credential copy and mints no session', async () => {
    h.docs['admins/uid_suspended'] = {
      role: 'branch_owner',
      fullName: 'Owner',
      active: false,
    };
    h.currentUser = makeFirebaseUser('uid_suspended');
    const mod = await loadAdminAuthService();
    const { secureStorage } = await import('../src/core/storage/secureStorage');

    await expect(mod.adminAuthService.login('owner@example.com', 'correct-password')).rejects.toThrow(
      'Invalid email or password.'
    );
    expect(h.signedOut).toBeGreaterThanOrEqual(1);
    // Session tracking runs only after the suspension gate: nothing persisted.
    await expect(secureStorage.get('admin_session_id')).resolves.toBeNull();
  });

  it('adminAuthService.checkAuthState resolves null for a suspended admin and signs out', async () => {
    h.docs['admins/uid_suspended'] = { role: 'branch_owner', active: false };
    const mod = await loadAdminAuthService();

    const pending = mod.adminAuthService.checkAuthState();
    await h.listeners[0](makeFirebaseUser('uid_suspended'));
    await expect(pending).resolves.toBeNull();
    expect(h.signedOut).toBeGreaterThanOrEqual(1);
  });

  it('adminAuthService.login still admits an explicitly active admin (control)', async () => {
    h.docs['admins/uid_active'] = { role: 'brand_owner', fullName: 'Owner', active: true };
    h.currentUser = makeFirebaseUser('uid_active');
    const mod = await loadAdminAuthService();

    const res = await mod.adminAuthService.login('owner@example.com', 'correct-password');
    expect(res.admin.role.name).toBe('brand_owner');
  });
});
