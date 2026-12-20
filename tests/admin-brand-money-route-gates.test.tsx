// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/**
 * The reconciliation / payment-health nav items are hidden for regional
 * managers, but the URLs were still routed and their pages mounted. These
 * tests visit the URLs directly: a non-brand role must see the fail-closed
 * access state instead of the money surface; brand roles keep their pages.
 *
 * Refunds is not in this table: it moved to a narrow exact-path till route in
 * App.tsx so branch staff can close their own counter returns without opening
 * /admin. Its gate is pinned in admin-authoritative-routes and routePolicy.
 */
const state = vi.hoisted(() => ({ role: 'regional_manager' }));

const sentinel = (label: string) => () => <div>{label} content</div>;

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'operator', role: state.role },
    loading: false,
    signOut: vi.fn(),
  }),
}));
vi.mock('@/admin/hooks/useAdmin', () => ({
  useAdmin: () => ({
    hasPermission: (permission: string) =>
      permission === 'admin.developer' &&
      (state.role === 'brand_owner' || state.role === 'developer'),
  }),
}));
vi.mock('@/admin/layouts/AdminLayout', () => ({
  AdminLayout: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock('@/admin/layouts/PetpoojaOperationsLayout', () => ({
  PetpoojaOperationsLayout: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock('@/admin/layouts/SystemOperationsLayout', () => ({
  SystemOperationsLayout: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock('@/admin/theme/ThemeContext', () => ({
  ThemeProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock('@/admin/pages/AdminDashboardPlaceholder', () => ({
  AdminDashboardPlaceholder: () => <div>Dashboard content</div>,
}));
vi.mock('@/admin/pages/AdminOrdersPage', () => ({
  AdminOrdersPage: () => null,
  AdminOrderDeepLinkPage: () => null,
}));
vi.mock('@/admin/pages/AdminStoresPage', () => ({ AdminStoresPage: () => null }));
vi.mock('@/pages/DeliveryQueuePage', () => ({ DeliveryQueuePage: () => null }));
vi.mock('@/admin/pages/AdminRefundsPage', () => ({ default: sentinel('Refunds board') }));
vi.mock('@/admin/pages/AdminReconciliationPage', () => ({
  default: sentinel('Reconciliation board'),
}));
vi.mock('@/admin/pages/AdminPaymentHealthPage', () => ({
  default: sentinel('Payment health board'),
}));

import { AdminRoutes } from '../src/pages/admin/AdminRoutes';

const routes: Array<[string, string]> = [
  ['/admin/reconciliation', 'Reconciliation board'],
  ['/admin/payment-health', 'Payment health board'],
];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  state.role = 'regional_manager';
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const visit = async (path: string): Promise<string> => {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          {/* Same /admin/* mount as App.tsx — AdminRoutes uses relative paths. */}
          <Route path="/admin/*" element={<AdminRoutes />} />
        </Routes>
      </MemoryRouter>
    );
  });
  // Route modules are lazy; a second flush resolves the mocked import.
  await act(async () => undefined);
  return container.textContent ?? '';
};

describe('brand-only money routes are gated by URL as well as by nav', () => {
  it.each(routes)('%s blocks regional_manager with an honest message', async (path, label) => {
    const text = await visit(path);
    expect(text).toContain('brand-only');
    expect(text).toContain('unavailable for this role');
    expect(text).not.toContain(`${label} content`);
  });

  it.each(routes)('%s still renders for brand_owner', async (path, label) => {
    state.role = 'brand_owner';
    const text = await visit(path);
    expect(text).toContain(`${label} content`);
    expect(text).not.toContain('unavailable for this role');
  });

  it.each(routes)('%s still renders for developer', async (path, label) => {
    state.role = 'developer';
    const text = await visit(path);
    expect(text).toContain(`${label} content`);
  });
});
