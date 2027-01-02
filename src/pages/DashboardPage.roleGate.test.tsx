/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  user: { id: 'u1', role: 'support', branchIds: ['b1'] } as {
    id: string;
    role: string;
    branchIds: string[];
  },
  selectedBranchId: 'b1',
  applyStaffStoreStatus: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: h.user }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({
    selectedBranchId: h.selectedBranchId,
    setSelectedBranchId: vi.fn(),
  }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    orders: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    dataUpdatedAt: Date.now(),
    windowCapped: false,
    aliasStoreDegraded: false,
    aliasStoreError: null,
  }),
  aliasStoreDegradedNotice: () => null,
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [
      { id: 'b1', name: 'HL Road', city: 'Ahmedabad', active: true, acceptingOrdersStatus: 'open' },
    ],
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/features/dashboard', async (original) => {
  const actual = await original<typeof import('@/features/dashboard')>();
  return {
    ...actual,
    ActiveOrdersPulse: () => null,
    LiveStatsGrid: () => null,
    QuickActionsBar: () => null,
  };
});

vi.mock('@/components/dashboard/RecentOrders', () => ({
  RecentOrders: () => null,
}));

vi.mock('@/components/ui/Spinner', () => ({ Spinner: () => null }));

vi.mock('@/utils/analyticsMath', () => ({
  summarizeIstDaySales: () => ({ revenue: 0, orderCount: 0, averageOrderValue: 0 }),
  orderPaymentChannel: () => 'cash',
}));

vi.mock('@/features/stores/services/storeOperatingStatus', () => ({
  applyStaffStoreStatus: h.applyStaffStoreStatus,
  refreshBranchCache: vi.fn(),
}));

vi.mock('@/features/stores/services/operatingGate', () => ({
  isStoreClosedByStaff: () => false,
}));

import { DashboardPage } from './DashboardPage';

describe('DashboardPage store open/close role gating', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    h.applyStaffStoreStatus.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container.remove();
  });

  async function renderForRole(role: string) {
    h.user = { id: `u_${role}`, role, branchIds: ['b1'] };
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>,
      );
    });
  }

  it.each(['support', 'regional_manager'])(
    'does not expose clickable store open/close toggle to %s',
    async (role) => {
      await renderForRole(role);

      const toggleButton = Array.from(container.querySelectorAll('button')).find((b) =>
        /Store Online|Store Paused/i.test(b.textContent ?? ''),
      );
      expect(toggleButton).toBeUndefined();

      const readonlyStatus = container.querySelector('[data-testid="store-status-readonly"]');
      expect(readonlyStatus).not.toBeNull();
      expect(readonlyStatus?.textContent).toContain('View only');
      expect(h.applyStaffStoreStatus).not.toHaveBeenCalled();
    },
  );

  it.each(['brand_owner', 'developer', 'branch_owner', 'branch_staff'])(
    'exposes store open/close toggle to %s',
    async (role) => {
      await renderForRole(role);

      const toggleButton = Array.from(container.querySelectorAll('button')).find((b) =>
        /Store Online|Store Paused/i.test(b.textContent ?? ''),
      );
      expect(toggleButton).toBeDefined();
      expect(toggleButton!.disabled).toBe(false);
    },
  );
});
