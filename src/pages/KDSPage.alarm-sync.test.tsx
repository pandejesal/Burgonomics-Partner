/**
 * KDS page alarm sync contract: count-driven sync belongs to
 * useKDSRealtimeStream (which primes scope snapshots silently). The page
 * effect may only re-arm on a mute -> unmute transition; otherwise a scope
 * switch's pre-existing tickets were chimed/re-armed by the page after the
 * hook had deliberately primed them without sound.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  stream: null as any,
  muted: false,
  syncCalls: [] as number[],
}));

vi.mock('@/features/kds', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/kds')>();
  return {
    ...actual,
    KDSQuick86Drawer: () => null,
    useKDSRealtimeStream: () => h.stream,
  };
});

const ackState = { acknowledged: false, pendingCount: null as number | null };

vi.mock('@/utils/kdsAudio', () => ({
  isKDSAudioMuted: () => h.muted,
  setKDSAudioMuted: (value: boolean) => {
    h.muted = value;
  },
  unlockKDSAudio: async () => true,
  isKDSAudioUnlocked: () => true,
  refreshKDSAudioUnlocked: () => true,
  acknowledgeKDSAlarm: vi.fn(),
  syncKDSAlarmState: (count: number) => {
    h.syncCalls.push(count);
  },
  getKDSAlarmAcknowledgeState: () => ackState,
  subscribeKDSAlarmAcknowledge: () => () => {},
}));

vi.mock('@/features/kds/hooks/keepAwake', () => ({ useKeepAwake: () => {} }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', role: 'branch_owner', name: 'Op', branchIds: ['b1'] },
  }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'b1', setSelectedBranchId: vi.fn() }),
}));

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
    aliasStoreDegraded: false,
    deliveryAliasExcluded: false,
    audiblePendingCount: 0,
    ...overrides,
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  h.muted = false;
  h.syncCalls = [];
  h.stream = makeStream();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

async function renderWith(stream: any) {
  h.stream = stream;
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <KDSPage />
      </MemoryRouter>,
    );
  });
}

function buttonByTitle(title: string): HTMLButtonElement {
  const button = container!.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
  expect(button).not.toBeNull();
  return button!;
}

describe('KDSPage alarm sync ownership', () => {
  it('does not sync on pending-count changes; re-arms only on mute -> unmute', async () => {
    await renderWith(makeStream({ audiblePendingCount: 0 }));
    expect(h.syncCalls).toEqual([]);

    await renderWith(makeStream({ audiblePendingCount: 3 }));
    expect(h.syncCalls).toEqual([]);

    await act(async () => buttonByTitle('Mute KDS audio alarm').click());
    expect(h.syncCalls).toEqual([]);

    await act(async () => buttonByTitle('Unmute KDS audio alarm').click());
    expect(h.syncCalls).toEqual([3]);
  });
});
