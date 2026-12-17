/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const { overdueOrder } = vi.hoisted(() => {
  const overdueOrder = {
    id: 'ord_sla_9',
    orderType: 'delivery',
    status: 'pending',
    customerName: 'SLA Test',
    createdAt: new Date(Date.now() - 11 * 60_000),
    items: [{ itemId: 'i1', name: 'Fries', quantity: 1, price: 99 }],
  };
  return { overdueOrder };
});

vi.mock('@/features/kds', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/kds')>();
  return {
    ...actual,
    KDSQuick86Drawer: () => null,
    useKDSRealtimeStream: () => ({
      isOnline: true,
      isLoading: false,
      streamError: null,
      streamStatus: 'live',
      dataVerified: true,
      activeOrders: [overdueOrder],
      pendingOrders: [overdueOrder],
      preparingOrders: [],
      readyOrders: [],
      bumpOrder: vi.fn(),
      bumpingIds: {},
      recallLastOrder: vi.fn(),
      canRecall: false,
      lastBumpedOrder: null,
      newOrderIds: [],
      newOrderTotal: 0,
      dismissNewOrderAlert: vi.fn(),
      refresh: vi.fn(),
      lastRefreshAt: Date.now(),
      scopeBranchIds: ['b1'],
      readsCompleteScope: true,
      windowTruncationNotice: null,
    }),
  };
});

vi.mock('@/utils/kdsAudio', () => {
  // useSyncExternalStore requires a STABLE snapshot reference between changes.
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
    user: { id: 'u1', role: 'branch_owner', name: 'Op', branchIds: ['b1'] },
  }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'b1', setSelectedBranchId: vi.fn() }),
}));

// W4-R3-F1: brand-wide outlet picker reads the branch directory.
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [], isLoading: false }),
}));

import { KDSPage } from './KDSPage';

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
      </MemoryRouter>
    );
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

/**
 * Lane 2 (2): an SLA breach was never announced — colour + pulse only. The
 * page now owns a single polite live region fed by each card's breach.
 */
describe('KDSPage SLA breach announcer', () => {
  it('announces each breached order once through a single live region', async () => {
    await mountPage();
    const announcer = container.querySelector(
      '[data-testid="kds-sla-breach-live-region"]'
    );
    expect(announcer).not.toBeNull();
    expect(announcer?.getAttribute('role')).toBe('status');
    expect(announcer?.textContent).toContain('is overdue, over 10 minutes');

    // A re-render (parent state churn, timer ticks) must not re-announce.
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <KDSPage />
        </MemoryRouter>
      );
    });
    const again = container.querySelector(
      '[data-testid="kds-sla-breach-live-region"]'
    );
    expect(again?.textContent).toBe(announcer?.textContent);
    expect(again?.textContent?.match(/is overdue/g)?.length).toBe(1);
  });
});
