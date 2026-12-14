import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Privacy lane — the offline profile cache must carry only the fields the
 * offline UI actually needs. Email and phone are PII and must never be written
 * to localStorage, even though the in-memory `User` still carries them online.
 *
 * UID fencing, the 12h TTL and cache clearing are pinned here too: redacting the
 * payload must not turn offline grace into an open session.
 */

const KEY = 'burg.partner.auth.cachedProfile';

const h = vi.hoisted(() => {
  const store: Record<string, string> = {};
  const listeners: Array<(user: unknown) => void> = [];
  const auth: { currentUser?: unknown } = {};
  return {
    store,
    listeners,
    auth,
    transient: false,
    signIn: vi.fn(async () => {
      const user = {
        uid: 'uid_pii',
        email: 'operator@example.com',
        displayName: 'Operator PII',
        getIdToken: vi.fn(async () => 'token'),
      };
      // The real SDK sets auth.currentUser on a successful sign-in; the
      // production stale-callback guard compares against it.
      auth.currentUser = user;
      return { user };
    }),
    firebaseUser: {
      uid: 'uid_pii',
      email: 'operator@example.com',
      displayName: 'Operator PII',
      getIdToken: vi.fn(async () => 'token'),
    },
  };
});

vi.mock('firebase/auth', () => ({
  signInWithEmailAndPassword: h.signIn,
  signOut: vi.fn(async () => undefined),
  onAuthStateChanged: (_auth: unknown, cb: (user: unknown) => void) => {
    h.listeners.push(cb);
    return () => undefined;
  },
}));

vi.mock('@/config/firebase', () => ({ auth: h.auth, db: {} }));
vi.mock('@/core/session/clearAppCaches', () => ({ clearAppCaches: vi.fn() }));

vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, collection: string, id: string) => ({ path: `${collection}/${id}` }),
  getDoc: async (ref: { path: string }) => {
    if (h.transient) {
      throw Object.assign(new Error('network request failed'), {
        code: 'auth/network-request-failed',
      });
    }
    if (ref.path === 'admins/uid_pii') {
      return {
        exists: () => true,
        data: () => ({
          role: 'branch_owner',
          fullName: 'Operator PII',
          email: 'operator@example.com',
          phone: '9999999999',
          branchIds: ['branch_a'],
        }),
      };
    }
    return { exists: () => false, data: () => undefined };
  },
  Timestamp: { now: () => ({ seconds: 1, nanoseconds: 0 }) },
}));

beforeEach(() => {
  for (const key of Object.keys(h.store)) delete h.store[key];
  h.listeners.length = 0;
  h.transient = false;
  delete h.auth.currentUser;
  (globalThis as any).window = {
    localStorage: {
      getItem: (key: string) => h.store[key] ?? null,
      setItem: (key: string, value: string) => {
        h.store[key] = value;
      },
      removeItem: (key: string) => {
        delete h.store[key];
      },
    },
  };
});

afterEach(() => {
  delete (globalThis as any).window;
  vi.resetModules();
});

describe('PII — offline profile cache payload', () => {
  it('signIn caches only id, name, role and branchIds — never email or phone', async () => {
    const mod = await import('../src/stores/authStore');

    await mod.useAuthStore.getState().signIn('operator@example.com', 'password');

    expect(h.store[KEY]).toBeTypeOf('string');
    const cached = JSON.parse(h.store[KEY]);
    expect(cached.uid).toBe('uid_pii');
    expect(cached.profile).toEqual({
      id: 'uid_pii',
      name: 'Operator PII',
      role: 'branch_owner',
      branchIds: ['branch_a'],
    });
    const serialized = JSON.stringify(cached);
    expect(serialized).not.toContain('operator@example.com');
    expect(serialized).not.toContain('9999999999');
  });

  it('still refuses a cache stamped for another uid', async () => {
    h.transient = true;
    const mod = await import('../src/stores/authStore');
    h.store[KEY] = JSON.stringify({
      uid: 'uid_someone_else',
      profile: { id: 'uid_someone_else', name: 'Other', role: 'branch_owner', branchIds: [] },
      savedAt: Date.now(),
    });

    mod.useAuthStore.getState().initialize();
    await h.listeners[0](h.firebaseUser);

    expect(mod.useAuthStore.getState().user).toBeNull();
    expect(mod.useAuthStore.getState().offlineNotice).toBeNull();
  });

  it('still refuses a cache older than the 12h grace window', async () => {
    h.transient = true;
    const mod = await import('../src/stores/authStore');
    h.store[KEY] = JSON.stringify({
      uid: 'uid_pii',
      profile: { id: 'uid_pii', name: 'Operator PII', role: 'branch_owner', branchIds: [] },
      savedAt: Date.now() - (13 * 60 * 60 * 1000),
    });

    mod.useAuthStore.getState().initialize();
    await h.listeners[0](h.firebaseUser);

    expect(mod.useAuthStore.getState().user).toBeNull();
    expect(mod.useAuthStore.getState().offlineNotice).toBeNull();
  });
});
