/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '@/types';

/**
 * F6 / A7 #5 — the KDS 86 drawer must write to the outlet the makeline is
 * actually showing, and refuse when there is no single outlet.
 *
 * The audited defect: `useBranchMenu()` resolved
 * `selectedBranchId || user.branchIds[0]`, so a two-outlet owner watching the
 * "all outlets" makeline 86'd outlet A's paneer while outlet B — the one that
 * had really run out — kept selling it. The drawer named no outlet and offered
 * no selector.
 *
 * W3-R3-F1 (page level): the toolbar picker kept its own `selectedOutletId`,
 * so a change made in the header's BranchSwitcher (which writes only
 * `selectedBranchId`) moved the board to outlet B while the 86 drawer kept
 * writing outlet A's products/POS SKUs. The picker is now a view of the one
 * app-wide selection.
 */

const h = vi.hoisted(() => ({
  items: [
    { id: 'item-1', name: 'Paneer Tikka', price: 259, categoryId: 'mains', inStock: true },
  ] as MenuItem[],
  mutate: vi.fn(),
  /** Every branchId the drawer (via useBranchMenu) asked for. */
  branchIds: [] as Array<string | null | undefined>,
}));

vi.mock('@/features/menu/hooks/useBranchMenu', () => ({
  useBranchMenu: (branchId?: string | null) => {
    // The hook is handed the drawer's target; the drawer must pass the BOARD's.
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
    user: { id: 'u1', role: 'branch_owner', name: 'Op', branchIds: ['branch_a', 'branch_b'] },
  }),
}));

// Real app store (the ONE source of truth this test is about), stubbed stream
// so the page renders without Firestore.
// W4-R3-F1: a scoped operator's picker comes from their assigned outlets; the
// branch-directory read is stubbed empty so no Firestore call is attempted.
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [], isLoading: false }),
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
vi.mock('@/features/kds', async () => {
  const hooks = await vi.importActual<any>('@/features/kds/hooks/useKDSRealtimeStream');
  const drawer = await vi.importActual<any>('@/features/kds/components/KDSQuick86Drawer');
  return {
    deriveKdsColumnState: hooks.deriveKdsColumnState,
    formatKdsDataAge: hooks.formatKdsDataAge,
    useKDSRealtimeStream: () => ({
      isOnline: true,
      isLoading: false,
      streamError: null,
      streamStatus: 'live',
      dataVerified: true,
      activeOrders: [
        {
          id: 'ord_1',
          status: 'pending',
          orderType: 'delivery',
          branchId: 'branch_a',
          branchName: 'Adajan',
          customerName: 'Aarav Patel',
          items: [],
          total: 250,
        },
        {
          id: 'ord_2',
          status: 'pending',
          orderType: 'delivery',
          branchId: 'branch_b',
          branchName: 'Pal Road',
          customerName: 'Aarav Patel',
          items: [],
          total: 250,
        },
      ],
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
      scopeBranchIds: ['branch_a', 'branch_b'],
      readsCompleteScope: true,
      windowTruncationNotice: null,
      audiblePendingCount: 0,
    }),
    AcousticChimePlayer: () => null,
    KDSAudioUnlockModal: () => null,
    KDSNewOrderAlert: () => null,
    KDSOrderCard: () => null,
    KOTTimerBadge: () => null,
    // The REAL drawer: the write target is what this regression is about.
    KDSQuick86Drawer: drawer.KDSQuick86Drawer,
  };
});

import {
  KDSQuick86Drawer,
  filter86Items,
  isItemInStock,
} from '../src/features/kds/components/KDSQuick86Drawer';
import {
  kds86BranchName,
  resolveKds86BranchId,
} from '../src/features/kds/utils/kds86Outlet';
import { useAppStore } from '../src/stores/appStore';
import { KDSPage } from '../src/pages/KDSPage';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => {
  h.mutate.mockClear();
  h.branchIds = [];
});

/**
 * Client render helper: the drawer portals into `<body>`, and the React server
 * renderer rejects portals — so this file (jsdom) mounts it for real and reads
 * the resulting DOM.
 */
async function renderDrawerClient(
  props: React.ComponentProps<typeof KDSQuick86Drawer>,
): Promise<{ host: HTMLDivElement; root: Root }> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<KDSQuick86Drawer {...props} />));
  return { host, root };
}

afterEach(async () => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('A7 #5 — resolve the outlet the board is showing', () => {
  it('uses an explicit outlet selection when there is one', () => {
    expect(resolveKds86BranchId('branch_b', ['branch_a', 'branch_b'])).toBe('branch_b');
  });

  it('resolves the only outlet a scoped user owns', () => {
    expect(resolveKds86BranchId(null, ['branch_a'])).toBe('branch_a');
    expect(resolveKds86BranchId(undefined, ['branch_a'])).toBe('branch_a');
  });

  it('refuses when the board shows more than one outlet', () => {
    expect(resolveKds86BranchId(null, ['branch_a', 'branch_b'])).toBeNull();
    expect(resolveKds86BranchId(null, ['a', 'b', 'c'])).toBeNull();
  });

  it('refuses for a role with no assigned outlet at all', () => {
    expect(resolveKds86BranchId(null, [])).toBeNull();
    expect(resolveKds86BranchId(null, undefined)).toBeNull();
  });

  it('stamps the outlet name from the board rows when it is known', () => {
    expect(
      kds86BranchName('branch_b', [
        { branchId: 'branch_a', branchName: 'Adajan' },
        { branchId: 'branch_b', branchName: 'Pal Road' },
      ]),
    ).toBe('Pal Road');
    expect(kds86BranchName(null, [])).toBeNull();
    expect(kds86BranchName('branch_zz', [])).toBeNull();
  });
});

describe('A7 #5 — the drawer refuses an ambiguous target', () => {
  it('names the outlet it will write to', async () => {
    const { root } = await renderDrawerClient({
      isOpen: true,
      onClose: () => {},
      branchId: 'branch_b',
      branchName: 'Pal Road',
    });
    const html = document.body.innerHTML;
    expect(html).toContain('Outlet: Pal Road');
    expect(html).toContain('Paneer Tikka');
    await act(async () => root.unmount());
  });

  it('disables the toggles and refuses honestly when there is no outlet list', async () => {
    const { root } = await renderDrawerClient({
      isOpen: true,
      onClose: () => {},
      branchId: null,
      branchName: null,
    });
    const html = document.body.innerHTML;

    expect(html).toContain('Pick an outlet first');
    // W4-R3-F1: with no selector rendered, the copy must not send staff to a
    // control that does not exist on the page.
    expect(html).toContain('no outlet list to choose from');
    expect(html).not.toContain('outlet selector below');
    // Fail closed: every toggle is disabled, so no write can be attempted.
    expect(html.match(/86-toggle-/g)?.length).toBeGreaterThan(0);
    expect(html).toMatch(/disabled=""/);
    expect(h.mutate).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it('points at its own selector when one is rendered (W4-R3-F1)', async () => {
    const { root } = await renderDrawerClient({
      isOpen: true,
      onClose: () => {},
      branchId: null,
      branchName: null,
      branchOptions: [
        { id: 'branch_a', name: 'Adajan' },
        { id: 'branch_b', name: 'Pal Road' },
      ],
      onBranchChange: vi.fn(),
    });
    const html = document.body.innerHTML;

    expect(html).toContain('Pick an outlet first');
    expect(html).toContain('outlet selector below');
    expect(html).not.toContain('no outlet list to choose from');
    expect(html).toContain('86-drawer-outlet-select');
    await act(async () => root.unmount());
  });

  it('still toggles a single resolved outlet', () => {
    expect(isItemInStock(h.items[0])).toBe(true);
    expect(filter86Items(h.items, 'paneer')).toHaveLength(1);
  });
});

describe('W3-R3-F1 — picker, board and drawer share ONE selected branch', () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    window.localStorage.clear();
    useAppStore.getState().setSelectedBranchId('branch_a');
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
    expect(el).not.toBeNull();
    return el!;
  }

  it('follows the header BranchSwitcher and writes the drawer toggle to the new branch', async () => {
    await mountPage();
    expect(outletSelect().value).toBe('branch_a');

    // 1. The operator picks outlet A in the toolbar picker: the ONE app-wide
    //    selection moves (there is no local copy to drift).
    const select = outletSelect();
    await act(async () => {
      select.value = 'branch_a';
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    expect(useAppStore.getState().selectedBranchId).toBe('branch_a');

    // 2. The header's BranchSwitcher (not on this screen) selects outlet B.
    await act(async () => useAppStore.getState().setSelectedBranchId('branch_b'));

    // The toolbar picker reflects the header's choice ...
    expect(outletSelect().value).toBe('branch_b');

    // 3. The 86 drawer must now target outlet B — label and write.
    const open86 = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('86 / Stock'),
    );
    expect(open86).toBeTruthy();
    await act(async () => open86!.click());

    const drawerOutlet = document.body.querySelector('[data-testid="86-drawer-outlet"]');
    expect(drawerOutlet).not.toBeNull();
    expect(drawerOutlet!.textContent).toContain('Outlet: Pal Road');

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]');
    expect(toggle).not.toBeNull();
    await act(async () => toggle!.click());

    // The confirm names the same outlet the header does.
    expect(String(confirmSpy.mock.calls[0]?.[0] ?? '')).toContain('out of stock at Pal Road?');
    // ... and the write was handed outlet B, never the stale outlet A.
    expect(h.mutate).toHaveBeenCalledWith({ itemId: 'item-1', available: false });
    expect(h.branchIds.at(-1)).toBe('branch_b');
  });

  it('does not keep a local outlet when the app-wide selection is cleared', async () => {
    await mountPage();
    await act(async () => useAppStore.getState().setSelectedBranchId('branch_b'));
    await act(async () => useAppStore.getState().setSelectedBranchId(null));

    // No single target: the picker says "Select outlet" and the drawer refuses
    // instead of silently writing a branch the operator did not choose.
    expect(outletSelect().value).toBe('');
    await act(async () => {
      const open86 = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('86 / Stock'),
      );
      open86!.click();
    });
    expect(document.body.querySelector('[data-testid="86-drawer-outlet"]')!.textContent).toContain(
      'Pick an outlet first',
    );
    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]');
    expect(toggle!.disabled).toBe(true);
    expect(h.mutate).not.toHaveBeenCalled();
  });
});
