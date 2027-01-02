/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const session = vi.hoisted(() => ({
  user: null as { role: string; branchIds: string[] } | null,
  dataUpdatedAt: 0,
  aliasStoreDegraded: false,
  aliasStoreError: null as string | null,
  setSelectedBranchId: vi.fn(),
  orders: [
    { id: 'o-b1', branchId: 'b1', status: 'pending', paymentStatus: 'completed' },
    { id: 'o-b2', branchId: 'b2', status: 'pending', paymentStatus: 'completed' },
  ] as Array<Record<string, unknown>>,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: session.user }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({
    selectedBranchId: 'all',
    setSelectedBranchId: session.setSelectedBranchId,
  }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    orders: session.orders,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    dataUpdatedAt: session.dataUpdatedAt,
    windowCapped: false,
    aliasStoreDegraded: session.aliasStoreDegraded,
    aliasStoreError: session.aliasStoreError,
  }),
  aliasStoreDegradedNotice: ({ degraded, error }: { degraded: boolean; error: string | null }) =>
    degraded ? `Delivery-linked orders unavailable: ${error ?? 'unknown error'}` : null,
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [
      { id: 'b1', name: 'One', city: 'X', active: true, acceptingOrdersStatus: 'open' },
      { id: 'b2', name: 'Two', city: 'Y', active: true, acceptingOrdersStatus: 'open' },
    ],
    isLoading: false,
  }),
}));

vi.mock('@/features/dashboard', () => ({
  BranchSwitcher: ({ selectedBranchId }: { selectedBranchId: string }) => (
    <div data-testid="active-branch">{selectedBranchId}</div>
  ),
  ActiveOrdersPulse: ({
    pendingKotCount,
    inPrepCount,
  }: {
    pendingKotCount: number;
    inPrepCount: number;
  }) => (
    <div
      data-testid="active-orders-pulse"
      data-pending={String(pendingKotCount)}
      data-in-prep={String(inPrepCount)}
    />
  ),
  LiveStatsGrid: () => null,
  QuickActionsBar: () => null,
}));

vi.mock('@/components/dashboard/RecentOrders', () => ({
  RecentOrders: ({ orders }: { orders: Array<{ id: string }> }) => (
    <div data-testid="recent">{orders.map((o) => o.id).join(',')}</div>
  ),
}));

vi.mock('@/components/ui/Spinner', () => ({ Spinner: () => null }));

vi.mock('@/utils/analyticsMath', () => ({
  summarizeIstDaySales: (orders: unknown[]) => ({
    revenue: orders.length * 100,
    orderCount: orders.length,
    averageOrderValue: orders.length ? 100 : 0,
  }),
  orderPaymentChannel: () => 'cash',
}));

vi.mock('@/features/stores/services/storeOperatingStatus', () => ({
  applyStaffStoreStatus: vi.fn(),
  refreshBranchCache: vi.fn(),
}));

vi.mock('@/features/stores/services/operatingGate', () => ({
  isStoreClosedByStaff: () => false,
}));

import { DashboardPage, ageLabel, isOrdersDataStale } from './DashboardPage';

let container: HTMLDivElement;
let root: Root | null = null;

async function renderDashboard() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<DashboardPage />);
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  vi.useRealTimers();
});

beforeEach(() => {
  session.user = null;
  session.dataUpdatedAt = Date.now();
  session.aliasStoreDegraded = false;
  session.aliasStoreError = null;
  session.orders = [
    { id: 'o-b1', branchId: 'b1', status: 'pending', paymentStatus: 'completed' },
    { id: 'o-b2', branchId: 'b2', status: 'pending', paymentStatus: 'completed' },
  ];
  session.setSelectedBranchId.mockClear();
});

describe('DashboardPage data honesty', () => {
  it('scopes staff to their assigned branch when the auth profile arrives after mount', async () => {
    // Profile still loading: user is null, so the mount-time default is 'all'.
    await renderDashboard();
    expect(container.querySelector('[data-testid="active-branch"]')?.textContent).toBe('all');
    expect(container.querySelector('[data-testid="recent"]')?.textContent).toContain('o-b1');

    // Profile resolves with a single assigned branch — scope must follow.
    session.user = { role: 'branch_staff', branchIds: ['b2'] };
    await act(async () => {
      root!.render(<DashboardPage />);
    });

    expect(container.querySelector('[data-testid="active-branch"]')?.textContent).toBe('b2');
    expect(container.querySelector('[data-testid="recent"]')?.textContent).toBe('o-b2');
  });

  it('flags the data-age label stale as time passes instead of freezing at render time', async () => {
    vi.useFakeTimers();
    session.user = { role: 'brand_owner', branchIds: [] };
    session.dataUpdatedAt = Date.now();
    await renderDashboard();
    expect(container.textContent).toContain('0s ago');
    expect(container.textContent).not.toContain('Stale');

    await act(async () => {
      vi.advanceTimersByTime(61_000);
    });

    expect(container.textContent).toContain('1m ago');
    expect(container.textContent).toContain('Stale: refresh overdue');
  });

  it('does not dress a future dataUpdatedAt up as fresh', async () => {
    session.user = { role: 'brand_owner', branchIds: [] };
    session.dataUpdatedAt = Date.now() + 3_600_000;
    await renderDashboard();
    expect(container.textContent).toContain('timestamp in future');
    expect(container.textContent).toContain('Stale');
  });

  it('ageLabel/isOrdersDataStale handle invalid and future stamps honestly', () => {
    const now = 1_000_000_000_000;
    expect(ageLabel(Number.NaN, now)).toBe('unknown time');
    expect(ageLabel(0, now)).toBe('unknown time');
    expect(ageLabel(now + 60_000, now)).toBe('timestamp in future (clock skew?)');
    expect(ageLabel(now - 30_000, now)).toBe('30s ago');
    expect(ageLabel(now - 7_200_000, now)).toBe('2h ago');
    expect(isOrdersDataStale(now - 30_000, now)).toBe(false);
    expect(isOrdersDataStale(now - 61_000, now)).toBe(true);
    expect(isOrdersDataStale(now + 60_000, now)).toBe(true);
  });

  it('renders an alert banner when the alias store read is degraded', async () => {
    session.user = { role: 'brand_owner', branchIds: [] };
    session.aliasStoreDegraded = true;
    session.aliasStoreError = 'permission-denied';
    await renderDashboard();
    const alertText = container.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alertText).toContain('Delivery-linked orders unavailable: permission-denied');
  });

  it('passes accepted and placed orders to Pending KOTs and only preparing to In Kitchen', async () => {
    session.user = { role: 'brand_owner', branchIds: [] };
    session.orders = [
      { id: 'o-pending', branchId: 'b1', status: 'pending', paymentStatus: 'completed' },
      { id: 'o-accepted', branchId: 'b1', status: 'accepted', paymentStatus: 'completed' },
      { id: 'o-placed', branchId: 'b1', status: 'placed', paymentStatus: 'completed' },
      { id: 'o-preparing', branchId: 'b1', status: 'preparing', paymentStatus: 'completed' },
    ];
    await renderDashboard();
    const pulse = container.querySelector('[data-testid="active-orders-pulse"]');
    expect(pulse?.getAttribute('data-pending')).toBe('3');
    expect(pulse?.getAttribute('data-in-prep')).toBe('1');
  });
});
