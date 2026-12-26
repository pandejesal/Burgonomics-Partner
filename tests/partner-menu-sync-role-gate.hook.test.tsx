// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * P1 — a menu SYNC is a privileged, explicit manual action; a menu READ is not.
 *
 * `POST /petpooja/syncMenu` accepts exactly brand_owner, developer,
 * regional_manager and branch_owner (functions/src/index.ts:1931-1934), and
 * `src/services/petpoojaMenuSyncRoles.ts` already mirrors that allowlist and
 * fails closed. Under the vendor push model (inbound `POST /petpooja/menu-sync`
 * webhook + hourly server cron), mounting `useMenu` NEVER auto-runs a POS sync
 * — neither on an empty catalog nor as a background staleness check — for any
 * role. Only the explicit manual mutation (and `PetpoojaStatusBadge`) may reach
 * `syncPetpoojaMenuForBranch`.
 *
 * These tests drive the REAL hook with the REAL role helper; only Firestore and
 * the two sync service entry points are stubbed. The oracle is the service
 * boundary: mounting produces ZERO calls on either service for every role, a
 * refused role must produce ZERO calls even on manual sync, and permitted roles
 * still enforce live ownership/session fences on manual sync.
 *
 * Demo-seed honesty (Runbook §8) is preserved and asserted: a genuinely empty
 * catalog still yields [DEMO]-marked rows in DEV, and no seed row may claim a
 * POS-sync timestamp.
 *
 * Live re-check: the hook renders from `useAuth()` and the async continuation
 * re-checks the CURRENT identity through the auth store. Both are fed by the same
 * `h.user` here, so a test can swap the operator mid-flight exactly as a real
 * demotion would.
 */

const h = vi.hoisted(() => ({
  user: null as any,
  selectedBranchId: 'demo' as string | null,
  /** Product rows the (faked) canonical read returns. */
  rows: [] as Array<{ id: string; data: Record<string, any> }>,
  getDocsCalls: 0,
  /** Per-call override, so a test can hold the first read open. */
  getDocsImpl: null as null | ((call: number) => Promise<unknown>),
  syncCalls: [] as Array<{ branchId: string }>,
  autoSyncCalls: [] as string[],
  syncImpl: null as null | ((branchId: string) => Promise<unknown>),
  invalidated: [] as unknown[],
  /**
   * Store listener registries. The real zustand stores notify subscribers
   * synchronously inside `set()`, so a faithful double must expose `subscribe`
   * and let a test fire it. Without this, an A->B->A transition would look
   * invisible to the hook and the ownership tests below could not fail.
   */
  authListeners: [] as Array<() => void>,
  appListeners: [] as Array<() => void>,
}));

/**
 * Fire every registered store listener, exactly as `set()` would. Called after
 * a mutation of `h.user`/`h.selectedBranchId` so the hook observes a real
 * transition rather than a silent field assignment.
 */
const notifyStores = () => {
  [...h.authListeners].forEach((fn) => fn());
  [...h.appListeners].forEach((fn) => fn());
};

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('firebase/firestore', () => {
  const snapshot = (rows: Array<{ id: string; data: Record<string, any> }>) => {
    const docs = rows.map((row) => ({ id: row.id, data: () => row.data }));
    return { docs, empty: docs.length === 0, size: docs.length };
  };
  /**
   * The fake honours `where` so a cross-branch leak would be visible. Without
   * this, "the new outlet's rows are its own" could pass while the query was
   * silently answered with whatever rows the test last assigned.
   */
  const applyWhere = (q: any) => {
    const wheres: any[] = (q?.constraints ?? []).filter((c: any) => c?.kind === 'where');
    return h.rows.filter((row) =>
      wheres.every((c) =>
        c.op === '=='
          ? row.data[c.field] === c.value
          : c.op === 'in'
            ? (c.value as unknown[]).includes(row.data[c.field])
            : true,
      ),
    );
  };
  return {
    collection: (_db: unknown, name: string) => ({ name }),
    where: (field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value }),
    query: (ref: unknown, ...constraints: unknown[]) => ({ ref, constraints }),
    // Needed only so the REAL petpoojaSync module graph imports cleanly; its
    // write path is stubbed, so these are never exercised.
    doc: (_db: unknown, name: string, id: string) => ({ name, id }),
    writeBatch: () => ({ set: vi.fn(), commit: async () => undefined }),
    getDocs: vi.fn(async (q?: unknown) => {
      h.getDocsCalls += 1;
      if (h.getDocsImpl) return h.getDocsImpl(h.getDocsCalls);
      return snapshot(applyWhere(q));
    }),
    Timestamp: { now: () => ({ toMillis: () => Date.now(), toDate: () => new Date() }) },
  };
});

/**
 * The sync services are the privilege boundary under test. Everything else in
 * this module (the demo catalog the hook re-exports) stays REAL, so a seed row
 * must pass the same honesty assertions as in production.
 */
vi.mock('@/services/petpoojaSync', async (original) => {
  const actual = await original<typeof import('@/services/petpoojaSync')>();
  // Explicit return types keep the factory assignable to the real module type,
  // so a RED can never be an import/type failure.
  const syncPetpoojaMenuForBranch = vi.fn(
    async (
      branchId: string,
    ): Promise<{ categoriesSynced: number; itemsSynced: number; syncedAt: Date }> => {
      h.syncCalls.push({ branchId });
      if (h.syncImpl) {
        return (await h.syncImpl(branchId)) as {
          categoriesSynced: number;
          itemsSynced: number;
          syncedAt: Date;
        };
      }
      return { categoriesSynced: 0, itemsSynced: 0, syncedAt: new Date() };
    },
  );
  const checkAndAutoSyncMenu = vi.fn(
    async (branchId: string): Promise<boolean> => {
      h.autoSyncCalls.push(branchId);
      return false;
    },
  );
  return { ...actual, syncPetpoojaMenuForBranch, checkAndAutoSyncMenu };
});

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: h.user, loading: false, error: null, isAuthenticated: !!h.user }),
}));

vi.mock('@/stores/authStore', () => {
  // Faithful shape: zustand stores are callable hooks with `getState` and
  // `subscribe`. `subscribe` matters here — the hook must OBSERVE a transition,
  // not merely compare values at the end, and a mock without it would make the
  // A->B->A cases unfalsifiable.
  const useAuthStore = Object.assign(() => ({ user: h.user }), {
    getState: () => ({ user: h.user }),
    subscribe: (listener: () => void) => {
      h.authListeners.push(listener);
      return () => {
        h.authListeners = h.authListeners.filter((fn) => fn !== listener);
      };
    },
  });
  return { useAuthStore };
});

vi.mock('@/stores/appStore', () => {
  const state = () => ({
    selectedCity: 'all',
    selectedBranchId: h.selectedBranchId,
    setSelectedBranchId: vi.fn(),
  });
  // The hook re-checks authorisation AFTER an await, so it reads the store's
  // live state rather than render scope. `subscribe` is part of the real store
  // contract and is what lets the hook latch a branch transition.
  const useAppStore = Object.assign(state, {
    getState: state,
    subscribe: (listener: () => void) => {
      h.appListeners.push(listener);
      return () => {
        h.appListeners = h.appListeners.filter((fn) => fn !== listener);
      };
    },
  });
  return { useAppStore };
});

import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { useMenu } from '@/hooks/useMenu';
import { PetpoojaStatusBadge } from '@/components/ui/PetpoojaStatusBadge';
import { syncPetpoojaMenuForBranch, checkAndAutoSyncMenu } from '@/services/petpoojaSync';

type MenuResult = ReturnType<typeof useMenu>;

const SYNC_ALLOWED = ['brand_owner', 'developer', 'regional_manager', 'branch_owner'] as const;

const identity = (
  role: string | null,
  branchIds: string[] = ['demo'],
): { id: string; role?: string; branchIds: string[]; cityIds: string[] } =>
  role === null
    ? { id: 'user_nonrole', branchIds, cityIds: [] }
    : { id: `user_${role}`, role, branchIds, cityIds: [] };

/**
 * Refused callers. `user: null` is the "missing user" case: a session without a
 * resolved operator must not inherit a manager's privilege, and its menu read
 * still works (products are world-readable per `firestore.rules:516`).
 */
const SYNC_DENIED: Array<{ label: string; user: () => any }> = [
  { label: 'branch_staff', user: () => identity('branch_staff') },
  { label: 'support', user: () => identity('support') },
  { label: 'unknown role', user: () => identity('franchise_partner') },
  { label: 'no role', user: () => identity(null) },
  { label: 'missing user', user: () => null },
];

const productRow = (id: string, branchId = 'demo') => ({
  id,
  data: {
    name: `Product ${id}`,
    price: 99,
    categoryId: 'cat_classic_burgers',
    categoryName: 'Classic Burgers',
    branchId,
    inStock: true,
  },
});

describe('useMenu — Petpooja sync stays a manager action', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let client: QueryClient;
  let latest: MenuResult | null = null;
  let forceRender: () => void = () => undefined;
  /**
   * A SECOND mounted consumer. The R4 review found that a shared,
   * reference-counted ledger only retires when the LAST subscriber leaves, so
   * one menu screen unmounting while another remains left the departed screen's
   * operations live. Reproducing that needs two real hook instances on one
   * query client, exactly as the app has.
   */
  let secondRoot: Root | null = null;
  let secondContainer: HTMLDivElement | null = null;
  let latestSecond: MenuResult | null = null;
  let forceRenderSecond: () => void = () => undefined;
  const actFlagBefore = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');

  function Harness(): React.ReactElement {
    const [, setTick] = useState(0);
    forceRender = () => setTick((tick) => tick + 1);
    latest = useMenu();
    return <div data-testid="count">{latest.items.length}</div>;
  }

  function SecondHarness(): React.ReactElement {
    const [, setTick] = useState(0);
    forceRenderSecond = () => setTick((tick) => tick + 1);
    latestSecond = useMenu();
    return <div data-testid="count-second">{latestSecond.items.length}</div>;
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((fn) => act(fn));
    h.user = identity('branch_owner');
    h.selectedBranchId = 'demo';
    h.rows = [productRow('prd_a'), productRow('prd_b')];
    h.getDocsCalls = 0;
    h.getDocsImpl = null;
    h.syncCalls = [];
    h.autoSyncCalls = [];
    h.syncImpl = null;
    // Drop listener registrations: every test mounts its own hook, which
    // subscribes afresh, so a carried-over listener could only ever be a stale
    // closure from an unmounted tree.
    h.authListeners = [];
    h.appListeners = [];
    h.invalidated = [];
    latest = null;
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    // Records what the hook asked react-query to invalidate, without touching a
    // cache: the assertion is "did the hook claim freshness", not cache contents.
    const recordInvalidation = (async (filters?: { queryKey?: unknown }) => {
      h.invalidated.push(filters?.queryKey ?? null);
    }) as unknown as typeof client.invalidateQueries;
    vi.spyOn(client, 'invalidateQueries').mockImplementation(recordInvalidation);
    vi.mocked(syncPetpoojaMenuForBranch).mockClear();
    vi.mocked(checkAndAutoSyncMenu).mockClear();
  });

  afterEach(async () => {
    await unmountSecond();
    latestSecond = null;
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    client.clear();
    latest = null;
    vi.restoreAllMocks();
  });

  afterAll(() => {
    notifyManager.setNotifyFunction((fn) => fn());
    notifyManager.setScheduler((cb) => setTimeout(cb, 0));
    if (actFlagBefore) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actFlagBefore);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  });

  async function flush(rounds = 18) {
    await act(async () => {
      for (let i = 0; i < rounds; i += 1) await Promise.resolve();
    });
  }

  async function mount() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    await flush();
  }

  async function rerender() {
    await act(async () => {
      forceRender();
    });
    await flush();
  }

  /** Mount a SECOND independent `useMenu` consumer on the same query client. */
  async function mountSecond() {
    secondContainer = document.createElement('div');
    document.body.appendChild(secondContainer);
    secondRoot = createRoot(secondContainer);
    await act(async () => {
      secondRoot!.render(
        <QueryClientProvider client={client}>
          <SecondHarness />
        </QueryClientProvider>,
      );
    });
    await flush();
  }

  async function unmountSecond() {
    if (!secondRoot) return;
    await act(async () => {
      secondRoot!.unmount();
    });
    secondRoot = null;
    secondContainer?.remove();
    secondContainer = null;
  }

  /**
   * Query keys the hook asked react-query to invalidate. Declared as a function
   * so it reads the CURRENT recorder, not a snapshot from setup.
   */
  const invalidatedKeys = () => h.invalidated.map((key) => JSON.stringify(key));

  /**
   * Perform a store transition the way the real app does: assignment PLUS the
   * synchronous listener notification that a zustand `set()` performs.
   *
   * The notification is the whole point. A test that only assigns the field
   * shows the hook two endpoint values, and `A -> B -> A` has identical
   * endpoints — which is exactly the blindness the ABA defect lives in. Firing
   * the listeners makes each intermediate state observable, so a fix that
   * latches transitions can be distinguished from one that compares values.
   */
  async function transition(mutate: () => void) {
    mutate();
    notifyStores();
    await rerender();
  }

  const selectBranch = (branchId: string) => transition(() => { h.selectedBranchId = branchId; });
  const setUser = (user: any) => transition(() => { h.user = user; });

  async function mountBadge(onSyncComplete = vi.fn()) {
    secondContainer = document.createElement('div');
    document.body.appendChild(secondContainer);
    secondRoot = createRoot(secondContainer);
    await act(async () => {
      secondRoot!.render(
        <QueryClientProvider client={client}>
          <PetpoojaStatusBadge branchId="demo" onSyncComplete={onSyncComplete} />
        </QueryClientProvider>,
      );
    });
    return { container: secondContainer, onSyncComplete };
  }

  it('badge offers no manual sync to a disallowed role', async () => {
    h.user = identity('branch_staff');
    const badge = await mountBadge();
    expect(badge.container.querySelector('button')).toBeNull();
    expect(h.syncCalls).toEqual([]);
  });

  it('badge rechecks a demoted role even before its old button rerenders', async () => {
    const badge = await mountBadge();
    h.user = identity('branch_staff');
    notifyStores();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await act(async () => {
        badge.container.querySelector('button')!.click();
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });
      expect(h.syncCalls).toEqual([]);
      expect(badge.onSyncComplete).not.toHaveBeenCalled();
      expect(h.invalidated).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  it('badge uses the guarded manual sync and reports an authorized completion', async () => {
    // A successful sync wrote items; a zero-item ingest must not read Live.
    h.syncImpl = async () => ({
      categoriesSynced: 6,
      itemsSynced: 63,
      catalogueReady: true,
      syncState: 'ok',
      degradedReasons: [],
      syncedAt: new Date(),
    });
    const badge = await mountBadge();
    await act(async () => {
      badge.container.querySelector('button')!.click();
      for (let i = 0; i < 24; i += 1) await Promise.resolve();
    });
    expect(vi.mocked(syncPetpoojaMenuForBranch)).toHaveBeenCalledWith(
      'demo', expect.objectContaining({ maySync: expect.any(Function) }),
    );
    expect(badge.container.textContent).toMatch(/live/i);
    expect(badge.onSyncComplete).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys()).toContain(JSON.stringify(['menuItems', 'demo']));
  });

  it('badge renders Degraded, not Live, when a manual sync writes zero items / not-ready catalogue', async () => {
    h.syncImpl = async () => ({
      categoriesSynced: 0,
      itemsSynced: 0,
      catalogueReady: false,
      syncState: 'degraded',
      degradedReasons: ['catalogue_not_ready'],
      syncedAt: new Date(),
    });
    const badge = await mountBadge();
    await act(async () => {
      badge.container.querySelector('button')!.click();
      for (let i = 0; i < 24; i += 1) await Promise.resolve();
    });
    expect(badge.container.textContent).toMatch(/degraded/i);
    expect(badge.container.textContent).not.toMatch(/live/i);
  });

  it('badge does not report or invalidate a sync retired by an outlet round trip', async () => {
    h.user = { id: 'owner', role: 'branch_owner', branchIds: ['demo', 'demo2'], cityIds: [] };
    let release: (() => void) | undefined;
    h.syncImpl = () => new Promise((resolve) => {
      release = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
    });
    const badge = await mountBadge();
    await act(async () => { badge.container.querySelector('button')!.click(); });
    expect(release).toBeDefined();
    h.selectedBranchId = 'demo2'; notifyStores();
    h.selectedBranchId = 'demo'; notifyStores();
    await act(async () => { release!(); for (let i = 0; i < 24; i += 1) await Promise.resolve(); });
    expect(badge.container.textContent).not.toMatch(/live/i);
    expect(badge.onSyncComplete).not.toHaveBeenCalled();
    expect(h.invalidated).toEqual([]);
  });

  it('badge retires a pending sync after logout and relogin of the same account', async () => {
    const operator = identity('branch_owner');
    h.user = operator;
    let release: (() => void) | undefined;
    h.syncImpl = () => new Promise((resolve) => {
      release = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
    });
    const badge = await mountBadge();
    await act(async () => { badge.container.querySelector('button')!.click(); });
    expect(release).toBeDefined();
    h.user = null; notifyStores();
    h.user = operator; notifyStores();
    await act(async () => { release!(); for (let i = 0; i < 24; i += 1) await Promise.resolve(); });
    expect(badge.container.textContent).not.toMatch(/live/i);
    expect(badge.onSyncComplete).not.toHaveBeenCalled();
    expect(h.invalidated).toEqual([]);
  });

  it('badge owner unmount retires a pending sync even while another menu owner remains', async () => {
    h.rows = [productRow('prd_a')];
    let release: (() => void) | undefined;
    h.syncImpl = () => new Promise((resolve) => {
      release = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
    });
    await mount();
    const badge = await mountBadge();
    await act(async () => { badge.container.querySelector('button')!.click(); });
    expect(release).toBeDefined();
    await unmountSecond();
    await act(async () => { release!(); for (let i = 0; i < 24; i += 1) await Promise.resolve(); });
    expect(badge.onSyncComplete).not.toHaveBeenCalled();
    expect(h.invalidated).toEqual([]);
  });

  it('an ordinary product read still works for a scoped operator', async () => {
    h.user = identity('branch_staff');
    await mount();

    expect(latest!.error).toBeNull();
    expect(latest!.items.map((item) => item.id)).toEqual(['prd_a', 'prd_b']);
    expect(latest!.branchId).toBe('demo');
  });

  describe.each(SYNC_ALLOWED)('role %s keeps manual sync and never auto-syncs on mount', (role) => {
    it('does not auto-run POS sync on an empty catalog read (vendor push model)', async () => {
      h.user = identity(role);
      h.rows = [];
      await mount();

      expect(h.syncCalls).toEqual([]);
      expect(vi.mocked(syncPetpoojaMenuForBranch)).not.toHaveBeenCalled();
      expect(h.autoSyncCalls).toEqual([]);
      expect(vi.mocked(checkAndAutoSyncMenu)).not.toHaveBeenCalled();
      // DEV-honest empty state: [DEMO] rows, no invented POS-sync claim.
      expect(latest!.items.length).toBeGreaterThan(0);
      expect(latest!.items.every((item) => item.name.startsWith('[DEMO]'))).toBe(true);
      expect(latest!.items.every((item) => item.lastSyncedAt === undefined)).toBe(true);
      expect(latest!.lastSyncedAt).toBeNull();
    });

    it('does not auto-run the background staleness check on mount (vendor push model)', async () => {
      h.user = identity(role);
      await mount();

      expect(h.autoSyncCalls).toEqual([]);
      expect(vi.mocked(checkAndAutoSyncMenu)).not.toHaveBeenCalled();
      expect(h.syncCalls).toEqual([]);
    });

    it('accepts a manual sync request', async () => {
      h.user = identity(role);
      await mount();
      h.syncCalls = [];

      await act(async () => {
        await latest!.syncPetpooja.mutateAsync();
      });

      expect(h.syncCalls.map((call) => call.branchId)).toEqual(['demo']);
      expect(invalidatedKeys()).toContain(JSON.stringify(['menuItems', 'demo']));
    });
  });

  describe.each(SYNC_DENIED)('role $label never reaches a sync service', ({ user }) => {
    beforeEach(() => {
      h.user = user();
    });

    it('an EMPTY catalog read is not turned into a sync', async () => {
      h.rows = [];
      await mount();

      expect(h.syncCalls).toEqual([]);
      expect(vi.mocked(syncPetpoojaMenuForBranch)).not.toHaveBeenCalled();
      if (h.user === null) {
        // Fail-closed: no verified session means no catalog read at all.
        expect(latest!.items).toHaveLength(0);
      } else {
        // Products stay readable and the empty state stays honest.
        expect(latest!.items.length).toBeGreaterThan(0);
        expect(latest!.items.every((item) => item.name.startsWith('[DEMO]'))).toBe(true);
        expect(latest!.items.every((item) => item.lastSyncedAt === undefined)).toBe(true);
      }
    });

    it('the background staleness effect never starts a sync', async () => {
      await mount();

      expect(h.autoSyncCalls).toEqual([]);
      expect(vi.mocked(checkAndAutoSyncMenu)).not.toHaveBeenCalled();
      expect(h.syncCalls).toEqual([]);
    });

    it('a manual sync request fails visibly instead of resolving as success', async () => {
      await mount();

      let caught: unknown = null;
      await act(async () => {
        try {
          await latest!.syncPetpooja.mutateAsync();
        } catch (err) {
          caught = err;
        }
      });

      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toMatch(
        /manager|role|permission|not permitted|outlet|sign in|session/i,
      );
      // Local refusal: no request was sent and nothing claimed freshness.
      expect(h.syncCalls).toEqual([]);
      expect(vi.mocked(syncPetpoojaMenuForBranch)).not.toHaveBeenCalled();
      expect(invalidatedKeys().filter((key) => key.includes('menuItems'))).toEqual([]);
    });
  });

  it('a canonical read that FAILS never becomes a seed success (honesty preserved)', async () => {
    h.user = identity('branch_owner');
    h.getDocsImpl = async () => {
      throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
    };
    await mount();

    // The hook's own `retry: 1` overrides the client default, so the error is
    // only exposed once the retry is exhausted — wait for that instead of
    // reading the in-flight (not yet failed) state. The assertion itself is
    // unchanged: a failure must surface, and must not become a seed success.
    await vi.waitFor(() => expect(latest!.error).toBeInstanceOf(Error), { timeout: 5000 });
    expect(latest!.items).toEqual([]);
    expect(h.syncCalls).toEqual([]);
  });

  /**
   * R3 — the ABA gap: value equality cannot express "never left".
   *
   * `isSameMenuSyncScope` compares (userId, role, branchId). `A -> B -> A`
   * restores exactly that triple, so an operation started BEFORE the excursion
   * looks current again on return and its completion spends the privilege again.
   *
   * Under the vendor push model, mounting `useMenu` no longer fires an
   * empty-catalog recovery sync or a background staleness check, so the manual
   * sync mutation is the single sync path inside `useMenu` that must retire
   * across excursions. Every transition goes through `selectBranch`/`setUser`,
   * which fire the store listeners exactly as zustand's `set()` does.
   */
  describe.each(SYNC_ALLOWED)('R3 role %s — A → B → A retires the pre-excursion manual sync', (role) => {
    const twoOutlets = () => ({ id: `user_${role}`, role, branchIds: ['demo', 'demo2'], cityIds: [] });

    it('a manual sync accepted before the excursion cannot claim freshness on return', async () => {
      h.user = twoOutlets();
      h.selectedBranchId = 'demo';
      h.rows = [productRow('prd_a'), productRow('prd_b', 'demo2')];
      let releaseSync: (() => void) | null = null;
      h.syncImpl = () =>
        new Promise((resolve) => {
          releaseSync = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
        });

      await mount();
      await act(async () => {
        void latest!.syncPetpooja.mutateAsync();
      });
      expect(releaseSync).not.toBeNull();
      expect(h.syncCalls).toHaveLength(1);

      await selectBranch('demo2');
      await selectBranch('demo');
      h.invalidated = [];

      await act(async () => {
        releaseSync!();
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });

      // The request itself cannot be recalled, but its completion belongs to the
      // retired generation and must not claim freshness.
      expect(invalidatedKeys()).not.toContain(JSON.stringify(['menuItems', 'demo']));
      expect(h.invalidated).toEqual([]);
      expect(h.syncCalls).toHaveLength(1);
    });
  });

  /**
   * R3 CONTROL — retiring the old generation must not freeze the outlet.
   *
   * A fix that made the excursion permanently fatal would satisfy every test
   * above while breaking the feature. After returning, a NEW operation on the
   * same outlet must work normally.
   */
  it('CONTROL: an operation started AFTER the excursion still syncs and invalidates', async () => {
    h.user = { id: 'user_brand_owner', role: 'brand_owner', branchIds: ['demo', 'demo2'], cityIds: [] };
    h.selectedBranchId = 'demo';
    h.rows = [productRow('prd_a')];

    await mount();
    await selectBranch('demo2');
    await selectBranch('demo');
    h.syncCalls = [];
    h.invalidated = [];

    await act(async () => {
      await latest!.syncPetpooja.mutateAsync();
    });

    expect(h.syncCalls.map((call) => call.branchId)).toEqual(['demo']);
    expect(invalidatedKeys()).toContain(JSON.stringify(['menuItems', 'demo']));
  });

  /**
   * R3 — the same-account relogin is an ABA at the IDENTITY level.
   */
  describe.each(['brand_owner', 'branch_owner'] as const)(
    'R3 role %s — logout/relogin of the same operator retires the pre-logout manual sync',
    (role) => {
      const operator = () => ({ id: `user_${role}`, role, branchIds: ['demo'], cityIds: [] });

      it('a manual sync accepted before the logout cannot claim freshness after relogin', async () => {
        h.user = operator();
        h.selectedBranchId = 'demo';
        h.rows = [productRow('prd_a')];
        let releaseSync: (() => void) | null = null;
        h.syncImpl = () =>
          new Promise((resolve) => {
            releaseSync = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
          });

        await mount();
        await act(async () => {
          void latest!.syncPetpooja.mutateAsync();
        });
        expect(releaseSync).not.toBeNull();

        await setUser(null);
        await setUser(operator());
        h.invalidated = [];

        await act(async () => {
          releaseSync!();
          for (let i = 0; i < 24; i += 1) await Promise.resolve();
        });

        expect(invalidatedKeys()).not.toContain(JSON.stringify(['menuItems', 'demo']));
        expect(h.invalidated).toEqual([]);
      });
    },
  );

  /**
   * R3 — a role excursion away and back is an ABA on the PRIVILEGE.
   */
  describe.each(['brand_owner', 'branch_owner'] as const)(
    'R3 role %s — a demotion and restore retires the pre-demotion manual sync',
    (role) => {
      it('a manual sync accepted before the demotion cannot claim freshness after the restore', async () => {
        h.user = { id: `user_${role}`, role, branchIds: ['demo'], cityIds: [] };
        h.selectedBranchId = 'demo';
        h.rows = [productRow('prd_a')];
        let releaseSync: (() => void) | null = null;
        h.syncImpl = () =>
          new Promise((resolve) => {
            releaseSync = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
          });

        await mount();
        await act(async () => {
          void latest!.syncPetpooja.mutateAsync();
        });
        expect(releaseSync).not.toBeNull();

        await setUser({ id: `user_${role}`, role: 'branch_staff', branchIds: ['demo'], cityIds: [] });
        await setUser({ id: `user_${role}`, role, branchIds: ['demo'], cityIds: [] });
        h.invalidated = [];

        await act(async () => {
          releaseSync!();
          for (let i = 0; i < 24; i += 1) await Promise.resolve();
        });

        expect(invalidatedKeys()).not.toContain(JSON.stringify(['menuItems', 'demo']));
        expect(h.invalidated).toEqual([]);
      });
    },
  );

  /**
   * R3 CONTROL — retiring on unmount must not fire on React's own remount.
   *
   * `main.tsx` renders inside `<StrictMode>`, whose development build deliberately
   * runs every effect setup → cleanup → setup on mount. Mounting never auto-syncs
   * under the vendor push model, and a manual sync triggered on the live screen
   * must still succeed and invalidate.
   */
  it('CONTROL: a StrictMode remount does not retire the live screen’s work', async () => {
    h.user = identity('brand_owner');
    h.rows = [productRow('prd_a')];

    const strictContainer = document.createElement('div');
    document.body.appendChild(strictContainer);
    const strictRoot = createRoot(strictContainer);
    try {
      await act(async () => {
        strictRoot.render(
          <React.StrictMode>
            <QueryClientProvider client={client}>
              <Harness />
            </QueryClientProvider>
          </React.StrictMode>,
        );
      });
      await flush();

      expect(h.syncCalls).toEqual([]);
      expect(h.autoSyncCalls).toEqual([]);

      await act(async () => {
        await latest!.syncPetpooja.mutateAsync();
      });

      expect(h.syncCalls.map((call) => call.branchId)).toEqual(['demo']);
      expect(invalidatedKeys()).toContain(JSON.stringify(['menuItems', 'demo']));
    } finally {
      await act(async () => strictRoot.unmount());
      strictContainer.remove();
    }
  });

  /**
   * R4 (review r3, finding M2-lifecycle) — the ledger tracked whether ANY hook
   * existed, not whether the OWNING hook existed.
   *
   * These tests mount two real consumers on one query client — the app's actual
   * shape — and require the owner's own lifetime to fence its manual sync
   * regardless of who else is mounted.
   */
  describe('R4 — a departing OWNER retires its work even while another consumer stays mounted', () => {
    it('unmounting one consumer retires its pending manual sync without affecting the survivor', async () => {
      h.user = identity('branch_owner');
      h.rows = [productRow('prd_a')];
      let releaseSync: (() => void) | null = null;
      h.syncImpl = () =>
        new Promise((resolve) => {
          releaseSync = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
        });

      await mount();
      await mountSecond();
      expect(latestSecond).not.toBeNull();

      let settled: any = null;
      await act(async () => {
        latest!.syncPetpooja.mutateAsync().then((value) => {
          settled = value;
        });
      });
      expect(releaseSync).not.toBeNull();

      // Only the OWNER unmounts; the other screen is still live.
      await act(async () => {
        root!.unmount();
      });
      root = null;
      h.invalidated = [];

      await act(async () => {
        releaseSync!();
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });

      expect(settled).toMatchObject({ status: 'retired' });
      expect(invalidatedKeys()).not.toContain(JSON.stringify(['menuItems', 'demo']));
      expect(h.invalidated).toEqual([]);
      expect(latestSecond).not.toBeNull();
    });

    it('a DIFFERENT consumer replacing the owner in the same turn cannot revive its work', async () => {
      h.user = identity('branch_owner');
      h.rows = [productRow('prd_a')];
      let releaseSync: (() => void) | null = null;
      h.syncImpl = () =>
        new Promise((resolve) => {
          releaseSync = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
        });

      await mount();
      await mountSecond();

      let settled: any = null;
      await act(async () => {
        latest!.syncPetpooja.mutateAsync().then((value) => {
          settled = value;
        });
      });
      expect(releaseSync).not.toBeNull();

      await act(async () => {
        root!.unmount();
        root = null;
        forceRenderSecond();
      });
      await flush();
      h.invalidated = [];

      await act(async () => {
        releaseSync!();
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });

      expect(settled).toMatchObject({ status: 'retired' });
      expect(h.invalidated).toEqual([]);
    });

    it('a completion already queued when the owner unmounts is still refused', async () => {
      h.user = identity('branch_owner');
      h.rows = [productRow('prd_a')];
      let releaseSync: (() => void) | null = null;
      h.syncImpl = () =>
        new Promise((resolve) => {
          releaseSync = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
        });

      await mount();
      await mountSecond();

      let settled: any = null;
      await act(async () => {
        latest!.syncPetpooja.mutateAsync().then((value) => {
          settled = value;
        });
      });
      expect(releaseSync).not.toBeNull();

      const before = h.invalidated.length;
      releaseSync!();
      await act(async () => {
        root!.unmount();
      });
      root = null;

      await act(async () => {
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });

      expect(settled).toMatchObject({ status: 'retired' });
      expect(h.invalidated.slice(before)).toEqual([]);
    });
  });

  /**
   * R4 (review r3, finding M2-outcome) — the manual mutation suppressed stale
   * invalidation but still RESOLVED AS SUCCESS.
   *
   * `MenuPage.handleManualSync` awaits `mutateAsync()` and then paints the chip
   * online and announces "Catalog refreshed". So an accepted A sync completing
   * after the operator moved to B claimed B was refreshed. The reviewer's
   * `manual-outcome-proof-r3.json` executed both callbacks and recorded outcome
   * `ok` with that toast on B.
   *
   * The fix is a typed retired outcome the caller can recognise, so the page can
   * release pending state without asserting freshness on the WRONG outlet — a
   * rejection would instead paint a misleading failure.
   */
  describe('R4 — a manual sync that no longer owns its outlet reports a retired outcome', () => {
    const deferredSync = () => {
      let release: (() => void) | null = null;
      h.syncImpl = () =>
        new Promise((resolve) => {
          release = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
        });
      return () => release!();
    };

    it('switching outlet mid-sync yields the retired outcome, not success', async () => {
      h.user = { id: 'user_owner', role: 'branch_owner', branchIds: ['demo', 'demo2'], cityIds: [] };
      h.selectedBranchId = 'demo';
      h.rows = [productRow('prd_a'), productRow('prd_b', 'demo2')];
      const release = deferredSync();

      await mount();
      let settled: any = null;
      let rejected: unknown = null;
      await act(async () => {
        latest!.syncPetpooja.mutateAsync().then(
          (value) => {
            settled = value;
          },
          (err) => {
            rejected = err;
          },
        );
      });

      await selectBranch('demo2');
      h.invalidated = [];

      await act(async () => {
        release();
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });

      // Retirement is a RESULT, never a rejection: a rejection would let the page
      // paint a failure on an outlet whose sync may well have succeeded.
      expect(rejected).toBeNull();
      expect(settled).toMatchObject({ status: 'retired' });
      expect(invalidatedKeys()).not.toContain(JSON.stringify(['menuItems', 'demo']));
      expect(h.invalidated).toEqual([]);
    });

    it('an A → B → A round trip also yields the retired outcome', async () => {
      h.user = { id: 'user_owner', role: 'branch_owner', branchIds: ['demo', 'demo2'], cityIds: [] };
      h.selectedBranchId = 'demo';
      h.rows = [productRow('prd_a'), productRow('prd_b', 'demo2')];
      const release = deferredSync();

      await mount();
      let settled: any = null;
      await act(async () => {
        latest!.syncPetpooja.mutateAsync().then((value) => {
          settled = value;
        });
      });

      await selectBranch('demo2');
      await selectBranch('demo');
      h.invalidated = [];

      await act(async () => {
        release();
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });

      expect(settled).toMatchObject({ status: 'retired' });
      expect(h.invalidated).toEqual([]);
    });

    it('a logout and same-account relogin also yields the retired outcome', async () => {
      const operator = { id: 'user_brand_owner', role: 'brand_owner', branchIds: ['demo'], cityIds: [] };
      h.user = operator;
      h.selectedBranchId = 'demo';
      h.rows = [productRow('prd_a')];
      const release = deferredSync();

      await mount();
      let settled: any = null;
      await act(async () => {
        latest!.syncPetpooja.mutateAsync().then((value) => {
          settled = value;
        });
      });

      await setUser(null);
      await setUser(operator);
      h.invalidated = [];

      await act(async () => {
        release();
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });

      expect(settled).toMatchObject({ status: 'retired' });
      expect(h.invalidated).toEqual([]);
    });

    it('the owner unmounting mid-sync also yields the retired outcome', async () => {
      h.user = identity('branch_owner');
      h.selectedBranchId = 'demo';
      h.rows = [productRow('prd_a')];
      const release = deferredSync();

      await mount();
      let settled: any = null;
      await act(async () => {
        latest!.syncPetpooja.mutateAsync().then((value) => {
          settled = value;
        });
      });

      await act(async () => {
        root!.unmount();
      });
      root = null;
      h.invalidated = [];

      await act(async () => {
        release();
        for (let i = 0; i < 24; i += 1) await Promise.resolve();
      });

      expect(settled).toMatchObject({ status: 'retired' });
      expect(h.invalidated).toEqual([]);
    });

    it.each(['switch', 'round-trip', 'relogin', 'unmount', 'current'] as const)(
      'a deferred rejection is neutral only after ownership retirement: %s',
      async (transitionKind) => {
        const operator = {
          id: 'user_owner', role: 'branch_owner', branchIds: ['demo', 'demo2'], cityIds: [],
        };
        h.user = operator;
        h.selectedBranchId = 'demo';
        h.rows = [productRow('prd_a'), productRow('prd_b', 'demo2')];
        const outage = new Error('simulated backend outage');
        let failSync: (() => void) | null = null;
        h.syncImpl = () => new Promise((_resolve, reject) => {
          failSync = () => reject(outage);
        });

        await mount();
        let settled: any = null;
        let rejected: unknown = null;
        await act(async () => {
          latest!.syncPetpooja.mutateAsync().then(
            (value) => { settled = value; },
            (error) => { rejected = error; },
          );
        });
        expect(failSync).not.toBeNull();

        if (transitionKind === 'switch' || transitionKind === 'round-trip') {
          await selectBranch('demo2');
          if (transitionKind === 'round-trip') await selectBranch('demo');
        } else if (transitionKind === 'relogin') {
          await setUser(null);
          await setUser(operator);
        } else if (transitionKind === 'unmount') {
          await act(async () => root!.unmount());
          root = null;
        }
        h.invalidated = [];

        await act(async () => {
          failSync!();
          for (let i = 0; i < 24; i += 1) await Promise.resolve();
        });

        if (transitionKind === 'current') {
          expect(rejected).toBe(outage);
          expect(settled).toBeNull();
        } else {
          expect(rejected).toBeNull();
          expect(settled).toMatchObject({ status: 'retired', branchId: 'demo' });
        }
        expect(h.invalidated).toEqual([]);
      },
    );

    it('CONTROL: a sync that still owns its outlet reports a real success', async () => {
      h.user = identity('branch_owner');
      h.selectedBranchId = 'demo';
      h.rows = [productRow('prd_a')];

      await mount();
      let settled: any = null;
      await act(async () => {
        settled = await latest!.syncPetpooja.mutateAsync();
      });

      expect(settled).toMatchObject({ status: 'ok' });
      expect(invalidatedKeys()).toContain(JSON.stringify(['menuItems', 'demo']));
    });
  });

  /**
   * P1.4 (CONTROL) — a sync the server already accepted cannot be recalled by
   * the UI, and its late completion must not claim freshness for a DIFFERENT
   * outlet. Switching outlet mid-flight must leave the new outlet's rows and
   * freshness label untouched, and must not start a second (repeat) sync.
   */
  it('a late completion never claims freshness for a different outlet', async () => {
    h.user = { id: 'user_owner', role: 'branch_owner', branchIds: ['demo', 'demo2'], cityIds: [] };
    h.rows = [productRow('prd_a')];
    let releaseSync: (() => void) | null = null;
    h.syncImpl = () =>
      new Promise((resolve) => {
        releaseSync = () => resolve({ categoriesSynced: 1, itemsSynced: 1, syncedAt: new Date() });
      });

    await mount();
    await act(async () => {
      void latest!.syncPetpooja.mutateAsync();
    });
    expect(releaseSync).not.toBeNull();
    expect(h.syncCalls).toHaveLength(1);

    h.selectedBranchId = 'demo2';
    h.rows = [productRow('prd_z', 'demo2')];
    await rerender();
    h.invalidated = [];

    await act(async () => {
      releaseSync!();
      for (let i = 0; i < 24; i += 1) await Promise.resolve();
    });

    // The completed sync belongs to the OLD outlet. It must not repaint, refetch
    // or invalidate the new outlet's cache entry, and must not start a repeat.
    expect(latest!.branchId).toBe('demo2');
    expect(latest!.items.map((item) => item.id)).toEqual(['prd_z']);
    expect(invalidatedKeys()).not.toContain(JSON.stringify(['menuItems', 'demo2']));
    expect(latest!.lastSyncedAt).toBeNull();
    expect(h.syncCalls).toHaveLength(1);
    expect(latest!.error).toBeNull();
  });
});
