import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// Review finding 10: the page claimed "catalog synced with POS" when the
// probe only proves the bridge answers. Both bridge states now render honest
// copy — the probe is described as a connection probe, never a sync proof.

const h = vi.hoisted(() => ({ connected: null as boolean | null }));

vi.mock('@/features/menu/hooks/useBranchMenu', () => ({
  useBranchMenu: () => ({
    categories: [{ id: 'c1', name: 'Burgers' }],
    items: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    toggleAvailability: { mutateAsync: vi.fn(), isPending: false },
    syncPetpooja: { mutateAsync: vi.fn(), isPending: false },
    markItem86: { mutateAsync: vi.fn(), isPending: false },
    createComboMeal: { mutateAsync: vi.fn(), isPending: false },
    posSyncDivergences: [],
    posSyncDeviceOnlyItemIds: new Set<string>(),
    posSyncListenerError: null,
    retryPosSync: { mutateAsync: vi.fn(), isPending: false, variables: undefined },
  }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { role: 'branch_owner', branchIds: ['b1'] } }),
}));

vi.mock('@/admin/dashboard/hooks/useDashboardData', () => ({
  useSyncHealth: () => ({
    data: h.connected === null ? null : { connected: h.connected },
  }),
}));

import { MenuPage } from './MenuPage';

describe('MenuPage POS bridge honesty copy', () => {
  const render = () =>
    renderToStaticMarkup(
      <MemoryRouter>
        <MenuPage />
      </MemoryRouter>
    );

  it('never claims the catalog synced with POS when the bridge answers', () => {
    h.connected = true;
    const html = render();
    expect(html).not.toContain('synced with POS');
    expect(html).toContain('POS bridge connected — catalog state unconfirmed');
  });

  it('says the POS link is unverified when the probe is down', () => {
    h.connected = false;
    const html = render();
    expect(html).not.toContain('synced with POS');
    expect(html).toContain('POS link not verified');
  });
});
