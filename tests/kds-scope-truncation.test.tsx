import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';

/**
 * F6/W27-R3 — the KDS header discloses a scope truncation only when the stream
 * says its read plan is INCOMPLETE (`readsCompleteScope`). The branch `in`
 * dimension is queried chunk by chunk now, so a >10-outlet scope is complete;
 * the page must pass the hook's fact through instead of re-deriving it from the
 * raw outlet count (which produced a false "first 10 of N" notice).
 */
const h = vi.hoisted(() => ({
  scopeBranchIds: [] as string[],
  readsCompleteScope: true,
  aliasDegraded: false,
  deliveryAliasExcluded: false,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', role: 'branch_owner', branchIds: h.scopeBranchIds },
  }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: null, setSelectedBranchId: vi.fn() }),
}));
// W4-R3-F1: brand-wide outlet picker reads the branch directory.
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [], isLoading: false }),
}));
vi.mock('react-router-dom', () => ({
  Link: (props: any) => React.createElement('a', { href: props.to }, props.children),
}));
vi.mock('@/utils/kdsAudio', () => {
  const acknowledgeState = { acknowledged: false, pendingCount: null };
  return {
    isKDSAudioMuted: () => false,
    setKDSAudioMuted: vi.fn(),
    unlockKDSAudio: vi.fn(async () => true),
    isKDSAudioUnlocked: () => true,
    acknowledgeKDSAlarm: vi.fn(),
    syncKDSAlarmState: vi.fn(),
    getKDSAlarmAcknowledgeState: () => acknowledgeState,
    subscribeKDSAlarmAcknowledge: () => () => {},
  };
});
vi.mock('@/features/kds', async () => {
  const actual = await vi.importActual<any>('@/features/kds/hooks/useKDSRealtimeStream');
  return {
    deriveKdsColumnState: actual.deriveKdsColumnState,
    formatKdsDataAge: actual.formatKdsDataAge,
    useKDSRealtimeStream: () => ({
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
    recallLastOrder: vi.fn(),
    canRecall: false,
    lastBumpedOrder: null,
    newOrderIds: [],
    newOrderTotal: 0,
    dismissNewOrderAlert: vi.fn(),
    refresh: vi.fn(),
    lastRefreshAt: Date.now(),
    scopeBranchIds: h.scopeBranchIds,
    readsCompleteScope: h.readsCompleteScope,
    aliasStoreDegraded: h.aliasDegraded,
    deliveryAliasExcluded: h.deliveryAliasExcluded,
  }),
  AcousticChimePlayer: () => null,
  KDSAudioUnlockModal: () => null,
  KDSNewOrderAlert: () => null,
  KDSOrderCard: () => null,
  KDSQuick86Drawer: () => null,
  KOTTimerBadge: () => null,
  };
});

import { KDSPage } from '../src/pages/KDSPage';

describe('KDSPage header — scope truncation is stated (F6)', () => {
  it('stays silent when the hook reads every assigned chunk (W27-R3)', () => {
    h.scopeBranchIds = Array.from({ length: 12 }, (_, i) => `branch_${i}`);
    h.readsCompleteScope = true;
    const html = renderToString(<KDSPage />);

    // The stream fans the branch `in` dimension out in <=10-id chunks, so a
    // 12-outlet scope is fully queried: the old "first 10 of 12" claim lied.
    expect(html).not.toContain('first 10 of');
    expect(html).not.toMatch(/narrow the outlet filter/i);
  });

  it('still discloses when the hook reports an incomplete read plan', () => {
    h.scopeBranchIds = Array.from({ length: 12 }, (_, i) => `branch_${i}`);
    h.readsCompleteScope = false;
    try {
      const html = renderToString(<KDSPage />);

      expect(html).toContain('role="note"');
      expect(html).toContain('first 10 of 12 assigned outlets');
      expect(html).toMatch(/narrow the outlet filter/i);
    } finally {
      h.readsCompleteScope = true;
    }
  });

  it('stays silent when the whole scope fits', () => {
    h.scopeBranchIds = ['branch_1', 'branch_2'];
    h.readsCompleteScope = true;
    const html = renderToString(<KDSPage />);

    expect(html).not.toContain('first 10 of');
  });

  it('discloses a failed Delivery alias merge with a Retry beside the window notice', () => {
    h.scopeBranchIds = ['branch_1'];
    h.aliasDegraded = true;
    try {
      const html = renderToString(<KDSPage />);
      expect(html).toContain('Delivery orders for linked outlets could not be loaded');
      expect(html).toMatch(/Delivery\s+tickets may be missing/);
      expect(html).toContain('Retry');
    } finally {
      h.aliasDegraded = false;
    }
  });

  it('says Delivery-linked tickets are excluded when the role cannot issue the alias read', () => {
    h.scopeBranchIds = ['demo'];
    h.deliveryAliasExcluded = true;
    try {
      const html = renderToString(<KDSPage />);
      expect(html).toContain('Delivery-linked orders are not counted for this role');
    } finally {
      h.deliveryAliasExcluded = false;
    }
  });

  it('stays silent about Delivery-linked tickets when the alias read is available', () => {
    h.scopeBranchIds = ['demo'];
    const html = renderToString(<KDSPage />);

    expect(html).not.toContain('Delivery-linked orders are not counted for this role');
  });
});
