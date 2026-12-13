import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/features/menu/hooks/useBranchMenu', () => ({
  useBranchMenu: () => ({
    categories: [],
    items: [
      { id: 'burger', name: 'Paneer Burger', categoryId: 'c1', isAvailable: true },
      { id: 'fries', name: 'Peri Peri Fries', categoryId: 'c1', isAvailable: true },
    ],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    toggleAvailability: { mutateAsync: vi.fn(), isPending: false },
    syncPetpooja: { mutateAsync: vi.fn(), isPending: false },
    markItem86: { mutateAsync: vi.fn(), isPending: false },
    createComboMeal: { mutateAsync: vi.fn(), isPending: false },
    posSyncDivergences: [
      { branchId: 'b1', itemId: 'pos-burger', productId: 'burger', wantInStock: false, attempts: 1, lastError: 'timeout', updatedAtMs: 1 },
      { branchId: 'b1', itemId: 'pos-fries', productId: 'fries', wantInStock: true, attempts: 2, lastError: 'timeout', updatedAtMs: 2 },
    ],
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

vi.mock('@/features/menu/components/MenuItemToggleRow', () => ({
  MenuItemToggleRow: () => null,
}));
vi.mock('@/features/menu/components/Instant86ingModal', () => ({
  Instant86ingModal: () => null,
}));
vi.mock('@/features/menu/components/ComboBuilderDrawer', () => ({
  ComboBuilderDrawer: () => null,
}));

import { MenuPage, describeEightSixToast } from './MenuPage';

describe('MenuPage defects', () => {
  it('renders every underscore in a multi-word 86 duration', () => {
    const toast = describeEightSixToast('Paneer Burger', 'rest_of_day', 'synced');
    expect(toast.message).toContain('rest of day');
    expect(toast.message).not.toContain('rest of_day');
  });

  it('gives each POS retry button a distinct accessible name', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <MenuPage />
      </MemoryRouter>,
    );
    expect(html).toContain('aria-label="Retry sync for Paneer Burger"');
    expect(html).toContain('aria-label="Retry sync for Peri Peri Fries"');
  });
});
