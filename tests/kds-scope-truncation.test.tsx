import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import React from 'react';

/**
 * F6 — the KDS reads only the first 10 outlets a scoped role owns (Firestore
 * `in` cap). That truncation used to be silent; the header must say so.
 */
const h = vi.hoisted(() => ({
  scopeBranchIds: [] as string[],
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
  it('shows the truncation notice when more than 10 outlets are assigned', () => {
    h.scopeBranchIds = Array.from({ length: 12 }, (_, i) => `branch_${i}`);
    const html = renderToString(<KDSPage />);

    expect(html).toContain('role="note"');
    expect(html).toContain('first 10 of 12 assigned outlets');
    expect(html).toMatch(/narrow the outlet filter/i);
  });

  it('stays silent when the whole scope fits', () => {
    h.scopeBranchIds = ['branch_1', 'branch_2'];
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
