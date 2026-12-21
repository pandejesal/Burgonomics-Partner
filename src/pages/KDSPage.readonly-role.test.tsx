/**
 * KDS read-only role gating at the page level: support / regional_manager may
 * open the makeline, but the server refuses their order-status writes. The
 * page must say so, hide the bump actions and hide the Recall control; a
 * write-capable role (branch_owner) keeps both.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  role: 'support' as 'support' | 'regional_manager' | 'branch_owner',
  stream: null as any,
}));

vi.mock('@/features/kds', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/kds')>();
  return {
    ...actual,
    KDSQuick86Drawer: () => null,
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

vi.mock('@/features/kds/hooks/keepAwake', () => ({
  useKeepAwake: () => {},
}));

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

function makeStream(overrides: Record<string, unknown> = {}) {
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
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root | null = null;

async function mountPage() {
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

beforeEach(() => {
  window.localStorage.clear();
  h.role = 'support';
  h.stream = makeStream();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  window.localStorage.clear();
});

describe('KDSPage read-only role gating', () => {
  it('tells support the makeline is read-only and hides bump + recall', async () => {
    h.role = 'support';
    await mountPage();

    expect(container.textContent).toContain(
      'Read-only: this role can view the KOT but cannot change its status',
    );
    expect(container.textContent).not.toContain('Accept KOT');
    expect(container.textContent).not.toContain('Recall Last KOT');
  });

  it('applies the same read-only treatment to regional_manager', async () => {
    h.role = 'regional_manager';
    await mountPage();

    expect(container.textContent).toContain(
      'Read-only: this role can view the KOT but cannot change its status',
    );
    expect(container.textContent).not.toContain('Accept KOT');
    expect(container.textContent).not.toContain('Recall Last KOT');
  });

  it('keeps bump and recall for a write-capable branch_owner', async () => {
    h.role = 'branch_owner';
    await mountPage();

    expect(container.textContent).not.toContain('Read-only: this role can view the KOT');
    expect(container.textContent).toContain('Accept KOT (Start Prep)');
    expect(container.textContent).toContain('Recall Last KOT');
  });
});
