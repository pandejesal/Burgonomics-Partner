/**
 * KDS page role gate for the 86/Stock drawer: support and regional_manager
 * cannot write products, so the trigger must not render and the drawer must
 * receive canEdit=false. Write roles keep the trigger and can edit.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  role: 'support' as string,
  stream: null as any,
}));

vi.mock('@/features/kds', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/kds')>();
  return {
    ...actual,
    KDSQuick86Drawer: (props: { isOpen: boolean; canEdit?: boolean }) => (
      <div
        data-testid="quick86-drawer-stub"
        data-open={String(props.isOpen)}
        data-can-edit={String(props.canEdit)}
      />
    ),
    useKDSRealtimeStream: () => h.stream,
  };
});

vi.mock('@/utils/kdsAudio', () => {
  const acknowledgeState = { acknowledged: false, pendingCount: null };
  return {
    isKDSAudioMuted: () => false,
    setKDSAudioMuted: vi.fn(),
    unlockKDSAudio: async () => true,
    isKDSAudioUnlocked: () => true,
    refreshKDSAudioUnlocked: () => true,
    acknowledgeKDSAlarm: vi.fn(),
    syncKDSAlarmState: vi.fn(),
    getKDSAlarmAcknowledgeState: () => acknowledgeState,
    subscribeKDSAlarmAcknowledge: () => () => {},
  };
});

vi.mock('@/features/kds/hooks/keepAwake', () => ({ useKeepAwake: () => {} }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', role: h.role, name: 'Op', branchIds: ['b1'] },
  }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'b1', setSelectedBranchId: vi.fn() }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [], isLoading: false }),
}));

import { KDSPage } from './KDSPage';
import type { Order } from '@/types';

const pendingOrder = {
  id: 'ord_page_1',
  branchId: 'b1',
  orderType: 'delivery',
  status: 'pending',
  customerName: 'Asha',
  createdAt: new Date(Date.now() - 60_000),
  items: [{ itemId: 'i1', name: 'Fries', quantity: 1, price: 99 }],
} as unknown as Order;

function makeStream() {
  return {
    isOnline: true,
    isLoading: false,
    streamError: null,
    streamStatus: 'live',
    dataVerified: true,
    activeOrders: [pendingOrder],
    pendingOrders: [pendingOrder],
    preparingOrders: [],
    readyOrders: [],
    bumpOrder: vi.fn(),
    bumpingIds: {},
    recallLastOrder: vi.fn(async () => true),
    canRecall: true,
    lastBumpedOrder: pendingOrder,
    newOrderIds: [],
    newOrderTotal: 0,
    dismissNewOrderAlert: vi.fn(),
    refresh: vi.fn(),
    lastRefreshAt: Date.now(),
    scopeBranchIds: ['b1'],
    readsCompleteScope: true,
    windowTruncationNotice: null,
    aliasStoreDegraded: false,
    deliveryAliasExcluded: false,
    audiblePendingCount: 1,
  };
}

let container: HTMLDivElement;
let root: Root | null = null;

async function mountPage(role: string) {
  h.role = role;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <KDSPage />
      </MemoryRouter>,
    );
  });
}

function trigger(): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes('86 / Stock'),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  h.stream = makeStream();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  window.localStorage.clear();
});

describe('KDSPage 86/Stock role gate', () => {
  it.each(['support', 'regional_manager'])(
    'hides the 86/Stock trigger and disables drawer edits for %s',
    async (role) => {
      await mountPage(role);
      expect(trigger()).toBeUndefined();
      expect(container.textContent).not.toContain('86 / Stock');
      const drawer = container.querySelector('[data-testid="quick86-drawer-stub"]');
      expect(drawer?.getAttribute('data-can-edit')).toBe('false');
      expect(drawer?.getAttribute('data-open')).toBe('false');
    },
  );

  it.each(['brand_owner', 'developer', 'branch_owner', 'branch_staff'])(
    'shows the 86/Stock trigger and enables drawer edits for %s',
    async (role) => {
      await mountPage(role);
      const btn = trigger();
      expect(btn).not.toBeUndefined();
      const drawer = container.querySelector('[data-testid="quick86-drawer-stub"]');
      expect(drawer?.getAttribute('data-can-edit')).toBe('true');
      await act(async () => btn!.click());
      expect(
        container.querySelector('[data-testid="quick86-drawer-stub"]')?.getAttribute('data-open'),
      ).toBe('true');
    },
  );
});
