/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const { streamRef } = vi.hoisted(() => ({ streamRef: { current: null as any } }));

vi.mock('@/features/kds', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/kds')>();
  return {
    ...actual,
    KDSQuick86Drawer: () => null,
    useKDSRealtimeStream: () => streamRef.current,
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

function makeStream(overrides: Record<string, unknown> = {}) {
  return {
    isOnline: true,
    isLoading: false,
    streamError: null,
    streamStatus: 'live',
    dataVerified: true,
    activeOrders: [],
    pendingOrders: [],
    preparingOrders: [],
    readyOrders: [],
    bumpOrder: vi.fn(),
    bumpingIds: {},
    recallLastOrder: vi.fn(async () => true),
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
    audiblePendingCount: 0,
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
      </MemoryRouter>
    );
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  window.localStorage.clear();
});

describe('KDSPage data-verification prune fence', () => {
  it('does not wipe the persisted checklist while data is unverified (fenced-empty orders)', async () => {
    window.localStorage.setItem('kds-checklist:v1', JSON.stringify({ 'ord_1::0': true }));
    streamRef.current = makeStream({
      streamStatus: 'connecting',
      dataVerified: false,
      lastRefreshAt: 0,
    });

    await mountPage();

    // Before the fix the prune effect ran on the empty unverified list and
    // rewrote the stored checklist to {} — losing in-progress checks for
    // orders that had not been proven gone.
    expect(window.localStorage.getItem('kds-checklist:v1')).toContain('ord_1');
  });
});

describe('KDSPage recall double-fire guard', () => {
  it('fires recallLastOrder once under a double-click and disables the button in flight', async () => {
    let resolveRecall!: (value: boolean) => void;
    const recallPromise = new Promise<boolean>((resolve) => {
      resolveRecall = resolve;
    });
    const recallLastOrder = vi.fn(() => recallPromise);
    streamRef.current = makeStream({
      canRecall: true,
      lastBumpedOrder: { id: 'ord_recall_1' },
      recallLastOrder,
    });

    await mountPage();
    const button = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Recall Last KOT')
    ) as HTMLButtonElement;
    expect(button).toBeTruthy();

    await act(async () => {
      button.click();
      button.click();
    });

    expect(recallLastOrder).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      resolveRecall(true);
      await recallPromise;
    });
    expect(button.disabled).toBe(false);
  });

  it('names the recalled order with its identifying reference, not the shared ord_17 prefix', async () => {
    streamRef.current = makeStream({
      canRecall: true,
      lastBumpedOrder: { id: 'ord_17abcdef' },
    });

    await mountPage();
    const button = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Recall Last KOT')
    ) as HTMLButtonElement;

    expect(button.getAttribute('aria-label')).toContain('#ABCDEF');
    expect(button.getAttribute('title')).toContain('#ABCDEF');
    expect(button.getAttribute('aria-label')).not.toContain('ord_17');
  });

  it('prefers the server shortCode when the order carries one', async () => {
    streamRef.current = makeStream({
      canRecall: true,
      lastBumpedOrder: { id: 'ord_17abcdef', shortCode: 'BG-L29BTJ' },
    });

    await mountPage();
    const button = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Recall Last KOT')
    ) as HTMLButtonElement;

    expect(button.getAttribute('aria-label')).toContain('#BG-L29BTJ');
  });
});
