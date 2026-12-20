// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/**
 * Client-vs-rules audit (PARTNER lane): regional_manager / branch roles reach
 * the Control Room, but several pages read brand-only collections
 * (`allow read: if isBrandOwner()` = brand_owner + developer):
 *
 *   app/admin Petpooja sync logs  -> petpooja_sync_logs
 *   app/admin Petpooja webhooks   -> petpooja_webhook_logs
 *   admin developer audit page    -> admin_audit_logs
 *   outlet registration URL       -> admin_stores create
 *
 * The nav hid some of these links already; a typed URL still mounted the page.
 * These tests visit each URL directly: a non-brand role must see the shared
 * fail-closed access state (never a denied/empty data board), brand roles keep
 * their pages.
 */
const state = vi.hoisted(() => ({ role: 'regional_manager' }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'operator', role: state.role },
    loading: false,
    signOut: vi.fn(),
  }),
}));
vi.mock('@/admin/hooks/useAdmin', () => ({
  useAdmin: () => ({
    role: state.role,
    hasPermission: (permission: string) =>
      permission === 'admin.developer' &&
      (state.role === 'brand_owner' || state.role === 'developer'),
  }),
}));
vi.mock('@/admin/layouts/AdminLayout', () => ({
  AdminLayout: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
// The Petpooja route owns an Outlet for its sub-pages; the mocked shell must
// forward nested routes rather than swallow them.
vi.mock('@/admin/layouts/PetpoojaOperationsLayout', async () => {
  const ReactModule = await import('react');
  const { Outlet } = await import('react-router-dom');
  return {
    PetpoojaOperationsLayout: () => ReactModule.createElement(Outlet),
  };
});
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
// Sentinels are built inside the (hoisted) factories: a top-level helper is
// in the temporal dead zone when these factories run.
vi.mock('@/admin/pages/AdminStoresPage', async () => {
  const ReactModule = await import('react');
  return {
    AdminStoresPage: () =>
      ReactModule.createElement('div', null, 'Outlet registration form content'),
  };
});
vi.mock('@/pages/DeliveryQueuePage', () => ({ DeliveryQueuePage: () => null }));
vi.mock('@/admin/pages/AdminDeveloperPage', async () => {
  const ReactModule = await import('react');
  return {
    AdminDeveloperPage: () =>
      ReactModule.createElement('div', null, 'Developer audit board content'),
  };
});
vi.mock('@/admin/pages/petpooja/PetpoojaLogsPage', async () => {
  const ReactModule = await import('react');
  return {
    PetpoojaLogsPage: () => ReactModule.createElement('div', null, 'Sync logs board content'),
  };
});
vi.mock('@/admin/pages/petpooja/PetpoojaWebhooksPage', async () => {
  const ReactModule = await import('react');
  return {
    PetpoojaWebhooksPage: () =>
      ReactModule.createElement('div', null, 'Webhook monitor board content'),
  };
});

import { AdminRoutes } from '../src/pages/admin/AdminRoutes';

const routes: Array<[string, string, string]> = [
  ['/admin/developer', 'Developer audit board', 'Developer audit log is unavailable for this role'],
  [
    '/admin/petpooja/logs',
    'Sync logs board',
    'Petpooja sync logs and webhooks are unavailable for this role',
  ],
  [
    '/admin/petpooja/webhooks',
    'Webhook monitor board',
    'Petpooja sync logs and webhooks are unavailable for this role',
  ],
  [
    '/admin/stores/create',
    'Outlet registration form',
    'Outlet registration is unavailable for this role',
  ],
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

describe('brand-only admin surfaces fail closed on a typed URL', () => {
  it.each(routes)('%s blocks regional_manager with an honest message', async (path, pattern, blockedTitle) => {
    const text = await visit(path);
    expect(text).toContain(blockedTitle);
    expect(text).toContain('brand-only');
    expect(text).not.toContain(`${pattern} content`);
  });

  it.each(routes)('%s still renders for brand_owner', async (path, pattern, blockedTitle) => {
    state.role = 'brand_owner';
    const text = await visit(path);
    expect(text).toContain(`${pattern} content`);
    expect(text).not.toContain(blockedTitle);
  });

  it.each(routes)('%s still renders for developer', async (path, pattern) => {
    state.role = 'developer';
    const text = await visit(path);
    expect(text).toContain(`${pattern} content`);
  });
});
