/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const loadingStream = {
  isOnline: false,
  isLoading: true,
  streamError: null,
  streamStatus: 'connecting',
  dataVerified: false,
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
  lastRefreshAt: null,
  scopeBranchIds: ['b1'],
  readsCompleteScope: true,
  windowTruncationNotice: null,
};

vi.mock('@/features/kds', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/kds')>();
  return {
    ...actual,
    KDSQuick86Drawer: () => null,
    useKDSRealtimeStream: () => loadingStream,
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

let container: HTMLDivElement;
let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

describe('KDSPage loading placeholder a11y', () => {
  it('announces each busy column through a role=status live region without a prohibited aria-label', async () => {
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

    const wrappers = Array.from(container.querySelectorAll<HTMLElement>('[aria-busy="true"]'));
    expect(wrappers).toHaveLength(3);

    const expectedLabels = [
      'Loading new KOTs',
      'Loading grill orders',
      'Loading ready orders',
    ];

    wrappers.forEach((wrapper, index) => {
      // aria-label on an unlabelled generic div is aria-prohibited-attr.
      expect(wrapper.hasAttribute('aria-label')).toBe(false);
      expect(wrapper.querySelector('[role="status"]')).not.toBeNull();

      const status = wrapper.querySelector<HTMLElement>('p[role="status"]');
      expect(status).not.toBeNull();
      expect(status?.textContent).toBe(expectedLabels[index]);
      expect(status?.classList.contains('sr-only')).toBe(true);
      expect(status?.getAttribute('aria-live')).toBe('polite');
      expect(status?.getAttribute('aria-atomic')).toBe('true');
      // aria-busy on a status region can suppress the announcement itself.
      expect(status?.hasAttribute('aria-busy')).toBe(false);

      // The visible placeholder and hidden spinner are unchanged.
      expect(wrapper.querySelector('p.text-xs.font-bold')?.textContent).toBe('Loading…');
      expect(wrapper.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    });
  });

  it('shows one makeline column at a time on phones without unmounting the others', async () => {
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

    const nav = container.querySelector<HTMLElement>('nav[aria-label="Makeline columns"]');
    expect(nav).not.toBeNull();
    const buttons = Array.from(nav!.querySelectorAll('button'));
    expect(buttons).toHaveLength(3);
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      'false',
    ]);

    const newColumn = () => container.querySelector<HTMLElement>('section[aria-label="New KOTs"]')!;
    const grillColumn = () =>
      container.querySelector<HTMLElement>('section[aria-label="On The Grill"]')!;
    const readyColumn = () =>
      container.querySelector<HTMLElement>('section[aria-label="Ready at Counter"]')!;

    // Portrait tablets (md) keep the one-column-at-a-time switcher too:
    // the 3-column makeline only starts at lg, so inactive columns stay
    // hidden below lg (`hidden lg:flex`), not md.
    expect(newColumn().className).not.toContain('hidden lg:flex');
    expect(grillColumn().className).toContain('hidden lg:flex');
    expect(readyColumn().className).toContain('hidden lg:flex');

    await act(async () => buttons[1].click());

    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(newColumn().className).toContain('hidden lg:flex');
    expect(grillColumn().className).not.toContain('hidden lg:flex');

    // All three stay mounted: CSS visibility, not conditional rendering.
    expect(container.querySelectorAll('section[aria-label]')).toHaveLength(3);
  });
});
