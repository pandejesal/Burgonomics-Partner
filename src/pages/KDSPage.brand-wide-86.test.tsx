/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '@/types';

/**
 * W4-R3-F1 — a brand-wide account must be able to 86 from `/kds`.
 *
 * The audited dead end: `/kds` is routed OUTSIDE the app shell (no header
 * BranchSwitcher), and the toolbar outlet picker only rendered when
 * `assignedBranchIds.length > 1`. A brand-wide operator has `branchIds: []` BY
 * DESIGN, so no picker rendered at all; `resolveKds86BranchId(null, [], role)`
 * returned null, every toggle was disabled, and the copy said "Pick one outlet
 * in the toolbar outlet selector above (or below)" — a control that did not
 * exist on the page.
 *
 * A brand-wide account now gets its outlet list from the branch directory, and
 * the drawer's refusal copy only points at a selector that is really rendered.
 */

const h = vi.hoisted(() => ({
  directory: [] as Array<{ id: string; name: string }>,
  items: [
    { id: 'item-1', name: 'Paneer Tikka', price: 259, categoryId: 'mains', inStock: true },
  ] as MenuItem[],
  mutate: vi.fn(),
  branchIds: [] as Array<string | null | undefined>,
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: h.directory, isLoading: false }),
}));

vi.mock('@/features/menu/hooks/useBranchMenu', () => ({
  useBranchMenu: (branchId?: string | null) => {
    h.branchIds.push(branchId);
    return {
      branchId,
      items: h.items,
      toggleAvailability: { mutate: h.mutate, isPending: false },
      markItem86: { mutate: vi.fn(), isPending: false },
    };
  },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    // Brand-wide: empty assignment is the design, not a failed scope read.
    user: { id: 'u_owner', role: 'brand_owner', name: 'Owner', branchIds: [] },
  }),
}));

vi.mock('@/utils/kdsAudio', () => {
  const acknowledgeState = { acknowledged: false, pendingCount: null };
  return {
    isKDSAudioMuted: () => true,
    setKDSAudioMuted: vi.fn(),
    unlockKDSAudio: vi.fn(async () => true),
    isKDSAudioUnlocked: () => true,
    refreshKDSAudioUnlocked: () => true,
    acknowledgeKDSAlarm: vi.fn(),
    syncKDSAlarmState: vi.fn(),
    getKDSAlarmAcknowledgeState: () => acknowledgeState,
    subscribeKDSAlarmAcknowledge: () => () => {},
  };
});

const stream = vi.hoisted(() => ({
  isOnline: true,
  isLoading: false,
  streamError: null,
  streamStatus: 'live' as const,
  dataVerified: true,
  activeOrders: [
    { id: 'ord_a', status: 'pending', orderType: 'delivery', branchId: 'branch_a', branchName: 'Adajan', items: [], total: 250 },
    { id: 'ord_b', status: 'pending', orderType: 'takeaway', branchId: 'branch_b', branchName: 'Pal Road', items: [], total: 250 },
  ] as any[],
  pendingOrders: [] as any[],
  preparingOrders: [] as any[],
  readyOrders: [] as any[],
  bumpOrder: vi.fn(),
  bumpingIds: {},
  recallLastOrder: vi.fn(),
  canRecall: false,
  lastBumpedOrder: null,
  newOrderIds: [] as string[],
  newOrderTotal: 0,
  dismissNewOrderAlert: vi.fn(),
  refresh: vi.fn(),
  lastRefreshAt: Date.now(),
  scopeBranchIds: [] as string[],
  readsCompleteScope: true,
  windowTruncationNotice: null,
  audiblePendingCount: 0,
}));

vi.mock('@/features/kds', async () => {
  const drawer = await vi.importActual<any>(
    '@/features/kds/components/KDSQuick86Drawer',
  );
  const columns = await vi.importActual<any>('@/features/kds/hooks/useKDSRealtimeStream');
  return {
    deriveKdsColumnState: columns.deriveKdsColumnState,
    formatKdsDataAge: columns.formatKdsDataAge,
    useKDSRealtimeStream: () => stream,
    AcousticChimePlayer: () => null,
    KDSAudioUnlockModal: () => null,
    KDSNewOrderAlert: () => null,
    KDSOrderCard: () => null,
    // The REAL drawer: the write target is what this regression is about.
    KDSQuick86Drawer: drawer.KDSQuick86Drawer,
  };
});

vi.mock('@/features/kds/hooks/keepAwake', () => ({ useKeepAwake: () => {} }));

import { KDSPage } from './KDSPage';
import { useAppStore } from '@/stores/appStore';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  h.mutate.mockClear();
  h.branchIds = [];
  h.directory = [
    { id: 'branch_a', name: 'Adajan' },
    { id: 'branch_b', name: 'Pal Road' },
  ];
  window.localStorage.clear();
  const { setSelectedBranchId } = useAppStore.getState();
  await act(async () => setSelectedBranchId(null));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function mountPage() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <KDSPage />
      </MemoryRouter>,
    );
  });
}

function outletSelect(): HTMLSelectElement {
  const el = container.querySelector<HTMLSelectElement>('[data-testid="kds-outlet-select"]');
  expect(el, 'a brand-wide account must get an outlet picker on /kds').not.toBeNull();
  return el!;
}

describe('KDSPage — brand-wide 86 outlet picker (W4-R3-F1)', () => {
  it('renders the outlet picker from the branch directory', async () => {
    await mountPage();

    const select = outletSelect();
    expect(select.value).toBe('');
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      '',
      'branch_a',
      'branch_b',
    ]);
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'Select outlet',
      'Adajan',
      'Pal Road',
    ]);
  });

  it('picks an outlet and 86s an item against it (one tap, real target)', async () => {
    await mountPage();

    const select = outletSelect();
    await act(async () => {
      select.value = 'branch_b';
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    expect(useAppStore.getState().selectedBranchId).toBe('branch_b');

    const open86 = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('86 / Stock'),
    );
    expect(open86).toBeTruthy();
    await act(async () => open86!.click());

    // The drawer names the picked outlet, not "no single outlet".
    const drawerOutlet = document.body.querySelector('[data-testid="86-drawer-outlet"]');
    expect(drawerOutlet).not.toBeNull();
    expect(drawerOutlet!.textContent).toContain('Outlet: Pal Road');

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const toggle = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="86-toggle-item-1"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle!.disabled).toBe(false);
    await act(async () => toggle!.click());

    expect(String(confirmSpy.mock.calls[0]?.[0] ?? '')).toContain('out of stock at Pal Road?');
    expect(h.mutate).toHaveBeenCalledWith({ itemId: 'item-1', available: false });
    expect(h.branchIds.at(-1)).toBe('branch_b');
  });

  it('offers a single directory outlet instead of dead-ending', async () => {
    h.directory = [{ id: 'branch_only', name: 'Sole Outlet' }];
    await mountPage();

    const select = outletSelect();
    await act(async () => {
      select.value = 'branch_only';
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    });

    await act(async () => {
      const open86 = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('86 / Stock'),
      );
      open86!.click();
    });
    expect(
      document.body.querySelector('[data-testid="86-drawer-outlet"]')!.textContent,
    ).toContain('Outlet: Sole Outlet');
  });
});
