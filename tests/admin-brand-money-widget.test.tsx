import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The dashboard mount is reachable by regional_manager. `PaymentOverview`
 * reads brand-only money ledgers, so it must not render for that role even
 * though the nav already hides the money pages.
 */
const state = vi.hoisted(() => ({ role: 'regional_manager' }));

vi.mock('@/admin/hooks/useAdmin', () => ({
  useAdmin: () => ({
    role: state.role,
    hasPermission: (permission: string) =>
      permission === 'admin.developer' &&
      (state.role === 'brand_owner' || state.role === 'developer'),
  }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useIsFetching: () => 0,
}));
vi.mock('@/admin/dashboard/hooks/useDashboardData', () => ({
  useStores: () => ({ data: [] }),
  useAnalyticsSummary: () => ({ data: undefined, dataUpdatedAt: 0, isFetching: false }),
  useSystemHealth: () => ({ data: undefined }),
}));
vi.mock('@/admin/dashboard/components/widgets/KpiSection', () => ({
  KpiSection: () => null,
  formatFreshness: () => '',
}));
vi.mock('@/admin/dashboard/components/widgets/LiveOperations', () => ({
  LiveOperations: () => null,
}));
vi.mock('@/admin/dashboard/components/widgets/StoreOverview', () => ({
  StoreOverview: () => null,
}));
vi.mock('@/admin/dashboard/components/widgets/PetpoojaStatus', () => ({
  PetpoojaStatus: () => null,
}));
vi.mock('@/admin/dashboard/components/widgets/CustomerInsights', () => ({
  CustomerInsights: () => null,
}));
vi.mock('@/admin/dashboard/components/widgets/MenuInsights', () => ({
  MenuInsights: () => null,
}));
vi.mock('@/admin/dashboard/components/widgets/PaymentOverview', () => ({
  PaymentOverview: () => <div>Brand-only payment overview content</div>,
}));
vi.mock('@/admin/components/Badges', () => ({ RoleChip: () => null }));
vi.mock('@/admin/components/Headers', () => ({ PageHeader: () => null }));

import { AdminDashboardPlaceholder } from '../src/admin/pages/AdminDashboardPlaceholder';

const renderDashboard = () => renderToStaticMarkup(<AdminDashboardPlaceholder />);

beforeEach(() => {
  state.role = 'regional_manager';
});

describe('PaymentOverview on the admin dashboard', () => {
  it('is absent for regional_manager, whose role cannot read the money ledgers', () => {
    const html = renderDashboard();
    expect(html).not.toContain('Brand-only payment overview content');
  });

  it('is present for brand_owner', () => {
    state.role = 'brand_owner';
    const html = renderDashboard();
    expect(html).toContain('Brand-only payment overview content');
  });
});
