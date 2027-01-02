/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regression test for Finding 2:
 * With VITE_PETPOOJA_ENABLED=false (as in production builds), clicking
 * 'Sync POS' on MenuPage or the sync button on PetpoojaStatusBadge must
 * NOT throw locally at petpoojaGateway. Instead it delegates to
 * partnerFunctionsApi.syncPetpoojaMenu(branchId).
 */
const h = vi.hoisted(() => ({
  user: { id: 'u_owner', role: 'branch_owner', branchIds: ['b1'], cityIds: [] } as any,
  selectedBranchId: 'b1' as string | null,
  syncCalls: [] as string[],
  syncResponse: {
    itemCount: 8,
    categoriesCount: 2,
    catalogueReady: true,
    syncState: 'ok' as const,
  },
}));

vi.mock('@/core/config/env', async (original) => {
  const actual = await original<typeof import('@/core/config/env')>();
  return {
    ...actual,
    appConfig: {
      ...actual.appConfig,
      integrations: {
        ...actual.appConfig.integrations,
        petpoojaEnabled: false,
      },
    },
  };
});

vi.mock('@/config/firebase', () => ({ db: {}, auth: { currentUser: null } }));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ name })),
  query: vi.fn((...args: unknown[]) => ({ args })),
  where: vi.fn(),
  orderBy: vi.fn((...args: unknown[]) => ({ orderBy: args })),
  limit: vi.fn((...args: unknown[]) => ({ limit: args })),
  startAfter: vi.fn((...args: unknown[]) => ({ startAfter: args })),
  doc: vi.fn(),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  getDocs: vi.fn(async () => ({
    empty: false,
    size: 1,
    docs: [
      {
        id: 'prd_1',
        data: () => ({
          name: 'Classic Burger',
          price: 199,
          branchId: 'b1',
          categoryId: 'cat_burgers',
          categoryName: 'Burgers',
          inStock: true,
          isVeg: true,
        }),
      },
    ],
  })),
  onSnapshot: vi.fn((_q: unknown, onNext: (snap: unknown) => void) => {
    onNext({ docs: [], size: 0 });
    return () => {};
  }),
  Timestamp: { now: () => ({ toMillis: () => Date.now(), toDate: () => new Date() }) },
}));

vi.mock('@/stores/authStore', () => {
  const useAuthStore = Object.assign(() => ({ user: h.user }), {
    getState: () => ({ user: h.user }),
    subscribe: () => () => undefined,
  });
  return { useAuthStore };
});

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: h.user, loading: false, error: null, isAuthenticated: true }),
}));

vi.mock('@/stores/appStore', () => {
  const state = () => ({
    selectedCity: 'all',
    selectedBranchId: h.selectedBranchId,
    setSelectedBranchId: vi.fn(),
  });
  const useAppStore = Object.assign(state, {
    getState: state,
    subscribe: () => () => undefined,
  });
  return { useAppStore };
});

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    getPetpoojaStatus: vi.fn(async () => ({
      linked: true,
      linkSource: 'branch_secrets',
      lastSyncAt: null,
      lastSyncStatus: null,
      lastError: null,
      lastSource: null,
    })),
    syncPetpoojaMenu: vi.fn(async (branchId: string) => {
      h.syncCalls.push(branchId);
      return h.syncResponse;
    }),
  },
}));

vi.mock('@/admin/dashboard/hooks/useDashboardData', () => ({
  useSyncHealth: () => ({ data: null }),
}));

vi.mock('@/features/menu/components/Instant86ingModal', () => ({
  Instant86ingModal: () => null,
}));

vi.mock('@/features/menu/components/ComboBuilderDrawer', () => ({
  ComboBuilderDrawer: () => null,
}));

import { MenuPage } from './MenuPage';
import { PetpoojaStatusBadge } from '@/components/ui/PetpoojaStatusBadge';
import { appConfig } from '@/core/config/env';

async function flush(rounds = 20) {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      // Dynamic import() in syncPetpoojaMenuForBranch resolves on a macrotask,
      // so microtask-only flushes leave the mutation stuck in 'Syncing...'.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await Promise.resolve();
    }
  });
}

describe('Sync POS under VITE_PETPOOJA_ENABLED=false', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let client: QueryClient;
  const actFlagBefore = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    notifyManager.setScheduler(queueMicrotask);
    notifyManager.setNotifyFunction((fn) => act(fn));
    h.syncCalls = [];
    h.selectedBranchId = 'b1';
    h.user = { id: 'u_owner', role: 'branch_owner', branchIds: ['b1'], cityIds: [] };
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    client.clear();
  });

  afterAll(() => {
    notifyManager.setNotifyFunction((fn) => fn());
    notifyManager.setScheduler((cb) => setTimeout(cb, 0));
    if (actFlagBefore) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actFlagBefore);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  });

  it('MenuPage Sync POS succeeds via partnerFunctionsApi when petpoojaEnabled is false', async () => {
    expect(appConfig.integrations.petpoojaEnabled).toBe(false);

    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <MenuPage />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await flush();

    const syncButton = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Sync POS'),
    ) as HTMLButtonElement | undefined;
    expect(syncButton).toBeDefined();
    expect(syncButton!.disabled).toBe(false);

    await act(async () => {
      syncButton!.click();
    });
    await flush();

    expect(h.syncCalls).toEqual(['b1']);
    expect(container.textContent).toContain('Catalog refreshed from Petpooja POS bridge');
    expect(container.textContent).not.toContain('Menu sync failed');
  });

  it('PetpoojaStatusBadge sync button succeeds via partnerFunctionsApi when petpoojaEnabled is false', async () => {
    expect(appConfig.integrations.petpoojaEnabled).toBe(false);

    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <PetpoojaStatusBadge branchId="b1" />
        </QueryClientProvider>,
      );
    });
    await flush();

    const syncButton = container.querySelector(
      'button[aria-label="Sync menu and items from Petpooja POS"]',
    ) as HTMLButtonElement | null;
    expect(syncButton).not.toBeNull();

    await act(async () => {
      syncButton!.click();
    });
    await flush();

    expect(h.syncCalls).toEqual(['b1']);
    expect(container.textContent).toMatch(/Live/i);
    expect(container.textContent).not.toContain('Sync failed');
  });
});
