/**
 * Checklist resurrection on recall (KDS audit D15).
 *
 * Checklist ticks are keyed `${orderId}::${itemIndex}` and were only pruned when
 * an order LEFT the board. A recall (the ticket returns to the pending column)
 * brings the card back with every line already ticked, so "Mark Food Ready" was
 * one tap away without re-verifying the items. The page must clear that order's
 * checklist when its status moves BACK into a pending code.
 */
/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => {
  const state = { status: 'preparing' as string };
  const other = {
    id: 'ord_other',
    orderType: 'takeaway',
    customerName: 'Other Ticket',
    createdAt: new Date(),
    items: [{ itemId: 'i1', name: 'Coffee', quantity: 1, price: 99 }],
  };
  const order = {
    id: 'ord_recall',
    orderType: 'takeaway',
    customerName: 'Recall Test',
    createdAt: new Date(),
    items: [
      { itemId: 'i1', name: 'Burger', quantity: 1, price: 199 },
      { itemId: 'i2', name: 'Fries', quantity: 1, price: 99 },
    ],
  };
  return { state, order, other };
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
      activeOrders: [
        { ...h.order, status: h.state.status } as unknown as Order,
        { ...h.other, status: 'preparing' } as unknown as Order,
      ],
      pendingOrders: h.state.status === 'pending' ? [h.order] : [],
      preparingOrders: h.state.status === 'preparing' ? [h.order] : [],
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
  const acknowledgeState = { acknowledged: false, pendingCount: null };
  return {
    KDS_ALARM_REPEAT_MS: 10000,
    isKDSAudioMuted: () => false,
    setKDSAudioMuted: vi.fn(),
    unlockKDSAudio: async () => true,
    isKDSAudioUnlocked: () => true,
    refreshKDSAudioUnlocked: () => true,
    playKDSChime: vi.fn(),
    playKDSArrivalCue: vi.fn(),
    acknowledgeKDSAlarm: vi.fn(),
    syncKDSAlarmState: vi.fn(),
    resetKDSAlarmState: vi.fn(),
    getKDSAlarmAcknowledgeState: () => acknowledgeState,
    subscribeKDSAlarmAcknowledge: () => () => {},
  };
});

vi.mock('@/features/kds/hooks/keepAwake', () => ({ useKeepAwake: () => {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', role: 'branch_owner', name: 'Op', branchIds: ['b1'] },
  }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'b1', setSelectedBranchId: vi.fn() }),
}));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [], isLoading: false }) }));

import { KDSPage } from './KDSPage';

const CHECKLIST_KEY = 'kds-checklist:v1';
const readChecklist = (): Record<string, boolean> => {
  try {
    return JSON.parse(window.localStorage.getItem(CHECKLIST_KEY) ?? '{}');
  } catch {
    return {};
  }
};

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

async function rerender() {
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <KDSPage />
      </MemoryRouter>
    );
  });
}

beforeEach(() => {
  h.state.status = 'preparing';
  window.localStorage.clear();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

describe('KDSPage checklist and recalls', () => {
  it('clears a fully ticked checklist when the ticket is recalled to pending', async () => {
    // The card was prepared and every line ticked on this device.
    window.localStorage.setItem(
      CHECKLIST_KEY,
      JSON.stringify({ 'ord_recall::0': true, 'ord_recall::1': true, 'ord_other::0': true }),
    );
    await mountPage();
    // Preparing: the ticks are legitimate progress and must survive.
    expect(readChecklist()['ord_recall::0']).toBe(true);

    // A recall moves the ticket BACK to the pending column.
    h.state.status = 'pending';
    await rerender();
    await act(async () => {
      await Promise.resolve();
    });

    // Its checklist is gone (re-verification required); another order's ticks
    // are untouched.
    expect(readChecklist()['ord_recall::0']).toBeUndefined();
    expect(readChecklist()['ord_recall::1']).toBeUndefined();
    expect(readChecklist()['ord_other::0']).toBe(true);
  });
});
