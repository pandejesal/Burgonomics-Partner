import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const authState = vi.hoisted(() => ({
  role: 'branch_owner' as string,
  branchId: 'b1' as string | null,
}));

vi.mock('@/features/menu/hooks/useBranchMenu', () => ({
  useBranchMenu: () => ({
    branchId: authState.branchId,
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
  useAuthStore: () => ({ user: { role: authState.role, branchIds: ['b1'] } }),
}));

vi.mock('@/admin/dashboard/hooks/useDashboardData', () => ({
  useSyncHealth: () => ({ data: null }),
}));

vi.mock('@/features/menu/components/MenuItemToggleRow', () => ({
  MenuItemToggleRow: ({ item, canEdit }: { item: { id: string }; canEdit: boolean }) => (
    <div data-testid={`row-${item.id}`} data-can-edit={String(canEdit)} />
  ),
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
    authState.role = 'branch_owner';
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <MenuPage />
      </MemoryRouter>,
    );
    expect(html).toContain('aria-label="Retry sync for Paneer Burger"');
    expect(html).toContain('aria-label="Retry sync for Peri Peri Fries"');
  });

  it('allows branch_staff to toggle stock while keeping Combo Builder gated', () => {
    authState.branchId = 'b1';
    authState.role = 'branch_staff';
    const staffHtml = renderToStaticMarkup(
      <MemoryRouter>
        <MenuPage />
      </MemoryRouter>,
    );
    expect(staffHtml).toContain('data-can-edit="true"');
    expect(staffHtml).not.toContain('Combo Builder');

    authState.role = 'branch_owner';
    const ownerHtml = renderToStaticMarkup(
      <MemoryRouter>
        <MenuPage />
      </MemoryRouter>,
    );
    expect(ownerHtml).toContain('data-can-edit="true"');
    expect(ownerHtml).toContain('Combo Builder');

    authState.role = 'regional_manager';
    const regionalHtml = renderToStaticMarkup(
      <MemoryRouter>
        <MenuPage />
      </MemoryRouter>,
    );
    expect(regionalHtml).toContain('data-can-edit="false"');
    expect(regionalHtml).not.toContain('Combo Builder');
  });

  it('disables 86 switches, hides Combo Builder, disables Sync POS, and shows outlet hint in All Outlets mode (branchId === null)', () => {
    authState.role = 'brand_owner';
    authState.branchId = null;
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <MenuPage />
      </MemoryRouter>,
    );
    expect(html).toContain('data-can-edit="false"');
    expect(html).not.toContain('data-can-edit="true"');
    expect(html).not.toContain('Combo Builder');
    expect(html).toContain('data-testid="all-outlets-menu-banner"');
    expect(html).toContain('select a single outlet');
    const syncButtonMatch = html.match(/<button[^>]*>[^]*?Sync POS[^]*?<\/button>/);
    expect(syncButtonMatch?.[0]).toContain('disabled=""');
    authState.branchId = 'b1';
  });
});
