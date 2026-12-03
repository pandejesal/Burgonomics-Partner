import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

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
  useSyncHealth: () => ({ data: null }),
}));

import { MenuPage } from './MenuPage';

/**
 * Lane 2 (4): the search input had only a placeholder, and the Jain toggle +
 * category tabs were colour-only. State must be programmatic.
 */
describe('MenuPage search and filter accessible names', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <MenuPage />
    </MemoryRouter>
  );

  it('gives the search input an accessible name', () => {
    expect(html).toContain('aria-label="Search menu items"');
  });

  it('exposes the Jain toggle pressed state', () => {
    const jainButton = html.match(/<button[^>]*aria-pressed="[^"]*"[^>]*>Jain Friendly Only<\/button>/);
    expect(jainButton?.[0]).toContain('aria-pressed="false"');
  });

  it('exposes the selected category as pressed state', () => {
    const allButton = html.match(/<button[^>]*aria-pressed="[^"]*"[^>]*>All Items \(0\)<\/button>/);
    expect(allButton?.[0]).toContain('aria-pressed="true"');
    const catButton = html.match(/<button[^>]*aria-pressed="[^"]*"[^>]*>Burgers<\/button>/);
    expect(catButton?.[0]).toContain('aria-pressed="false"');
  });
});
