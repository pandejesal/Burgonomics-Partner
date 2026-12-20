import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { ReactNode } from 'react';

/**
 * R22 — admin demo-route repair (R09 PA-01 / PA-02).
 *
 * /admin/menu used to mount a hardcoded 5-item demo and /admin/customers a
 * localStorage-only CRM. Both entry routes now navigate to the authoritative
 * partner console (/menu → Firestore `products` + Petpooja bridge; /customers
 * → Firestore `customers`), and the /admin/customers/:id deep-link fails
 * closed with an honest unavailable page because local CRM ids were never
 * Firestore doc ids.
 *
 * These tests are hermetic and node-env: the route tree's ~40 page modules
 * are stubbed at the import boundary, the wiring is pinned at the source
 * level (repo convention for router structure), and the unavailable page is
 * verified through a real static render.
 */

const authState = vi.hoisted(() => ({ role: null as string | null }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: authState.role ? { role: authState.role } : null,
    loading: false,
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
  AdminDashboardPlaceholder: () => null,
}));
vi.mock('@/admin/pages/AdminOrdersPage', () => ({
  AdminOrdersPage: () => null,
  AdminOrderDeepLinkPage: () => null,
}));
vi.mock('@/admin/pages/AdminStoresPage', () => ({ AdminStoresPage: () => null }));
vi.mock('@/pages/DeliveryQueuePage', () => ({ DeliveryQueuePage: () => null }));

import {
  ADMIN_PORTAL_ROLES,
  AdminCustomerDirectoryUnavailable,
  AdminCustomerRecordUnavailable,
  customerCrmEntryTarget,
} from '../src/pages/admin/AdminRoutes';
import { canAccessRoute } from '../src/core/auth/routePolicy';

const adminRoutesSrc = readFileSync(
  fileURLToPath(new URL('../src/pages/admin/AdminRoutes.tsx', import.meta.url)),
  'utf8'
);
const adminLayoutSrc = readFileSync(
  fileURLToPath(new URL('../src/admin/layouts/AdminLayout.tsx', import.meta.url)),
  'utf8'
);
const appSrc = readFileSync(
  fileURLToPath(new URL('../src/App.tsx', import.meta.url)),
  'utf8'
);

describe('Admin entry routes are authoritative (R22 / PA-01 / PA-02)', () => {
  it('menu entry navigates to console /menu; the demo page is no longer routed or imported', () => {
    expect(adminRoutesSrc).toContain(
      '<Route path="menu" element={<Navigate to="/menu" replace />} />'
    );
    // No import (eager or lazy) and no route element may reference the demo page.
    expect(adminRoutesSrc).not.toMatch(/import[^\n]*AdminMenuPage/);
    expect(adminRoutesSrc).not.toMatch(/element=\{<AdminMenuPage/);
  });

  it('customers entry routes by role instead of bouncing a denied role (PAR-03b)', () => {
    // brand admins still land on the authoritative CRM; every role the
    // Firestore gate denies gets the honest fallback, never a silent
    // /customers → /dashboard dead end.
    expect(adminRoutesSrc).toContain(
      '<Route path="customers" element={<CustomerCrmEntry />} />'
    );
    expect(adminRoutesSrc).not.toContain(
      '<Route path="customers" element={<Navigate to="/customers" replace />} />'
    );
    expect(adminRoutesSrc).toContain('function CustomerCrmEntry()');
    for (const role of ['brand_owner', 'developer'] as const) {
      expect(customerCrmEntryTarget(role)).toBe('crm');
    }
    expect(customerCrmEntryTarget('regional_manager')).toBe('unavailable');
    expect(customerCrmEntryTarget(undefined)).toBe('unavailable');
    expect(adminRoutesSrc).not.toMatch(/import[^\n]*AdminCustomersPage/);
    expect(adminRoutesSrc).not.toMatch(/import[^\n]*customersData/);
    expect(adminRoutesSrc).not.toMatch(/element=\{<AdminCustomersPage/);
  });

  it('no redirect loop: both targets are console leaf pages registered in App.tsx, never /admin paths', () => {
    // The entry redirects point exactly at the console routes (pinned above),
    // and App.tsx mounts those paths as real pages — not as Navigate elements
    // that could bounce back into /admin/*:
    expect(appSrc).toContain('<Route path="/menu" element={<MenuPage />} />');
    expect(appSrc).toContain('<Route path="/customers" element={<CustomersPage />} />');
    expect(appSrc).toContain('<Route path="/customers/:id" element={<CustomerDetailPage />} />');
    expect(appSrc).not.toMatch(/path="\/menu"[^>]*element=\{<Navigate/);
    expect(appSrc).not.toMatch(/path="\/customers"[^>]*element=\{<Navigate/);
    // Loop guard: an /admin target would re-enter this router and the
    // wildcard `*` → /admin bounce could cycle. Neither target is under /admin.
    for (const target of ['/menu', '/customers']) {
      expect(target.startsWith('/admin')).toBe(false);
    }
  });

  it('customer detail deep-link fails closed: unavailable page, id never forwarded', () => {
    expect(adminRoutesSrc).toContain(
      '<Route path="customers/:id" element={<AdminCustomerRecordUnavailable />} />'
    );
    // Never bridge a local-CRM id to the console profile — that would presume
    // a backend record for a browser-local reference.
    expect(adminRoutesSrc).not.toMatch(/to=\{`\/customers\/\$\{/);
    expect(adminRoutesSrc).not.toMatch(/element=\{<AdminCustomerProfilePage/);
    expect(adminRoutesSrc).not.toMatch(/import[^\n]*AdminCustomerProfilePage/);
  });
});

describe('AdminCustomerRecordUnavailable renders honestly', () => {
  // Brand admins are the only role the CRM gate admits; the link below is
  // role-aware, so pin the allowed case here and the denied case next.
  beforeEach(() => {
    authState.role = 'brand_owner';
  });
  afterEach(() => {
    authState.role = null;
  });

  const renderAt = (entry: string) =>
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/admin/customers/:id" element={<AdminCustomerRecordUnavailable />} />
        </Routes>
      </MemoryRouter>
    );

  it('states the local-only limitation and links to the authoritative CRM', () => {
    const html = renderAt('/admin/customers/LEGACY-LOCAL-9');
    expect(html).toContain('Customer profile unavailable from the admin portal');
    expect(html).toContain('were never real customer records');
    expect(html).toContain('no backend record is assumed for it');
    expect(html).toContain('href="/customers"');
  });

  it('never echoes the local id or renders any customer data', () => {
    const html = renderAt('/admin/customers/LEGACY-LOCAL-9');
    expect(html).not.toContain('LEGACY-LOCAL-9');
    // The component takes no data props and renders no record fields.
    expect(html).not.toMatch(/loyalty|phone|email|totalSpent/i);
  });

  it('sends a denied role to the orders board instead of the denied CRM (PAR-03b)', () => {
    authState.role = 'regional_manager';
    const html = renderAt('/admin/customers/LEGACY-LOCAL-9');
    expect(html).toContain('href="/admin/orders"');
    expect(html).not.toContain('href="/customers"');
  });
});

describe('AdminCustomerDirectoryUnavailable is an honest role fallback (PAR-03b)', () => {
  it('explains the rules limit and links only to a reachable screen', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AdminCustomerDirectoryUnavailable />
      </MemoryRouter>
    );
    expect(html).toContain('Customer directory unavailable for this role');
    expect(html).toContain('brand owners and developers');
    expect(html).toContain('href="/admin/orders"');
    expect(html).not.toContain('href="/customers"');
  });
});

describe('Dead hardcoded dashboard QuickActions tile (PAR-03b)', () => {
  const srcRoot = fileURLToPath(new URL('../src', import.meta.url));
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = path.join(dir, entry);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
  const files = walk(srcRoot);

  it('the unused QuickActions component is gone', () => {
    expect(existsSync(path.join(srcRoot, 'components', 'dashboard', 'QuickActions.tsx'))).toBe(
      false
    );
  });

  it('nothing in src still imports or references it', () => {
    const offenders = files.filter((file) => {
      const source = readFileSync(file, 'utf8');
      return (
        source.includes('components/dashboard/QuickActions') ||
        /\bQuickActions\b(?!Bar)/.test(source)
      );
    });
    expect(offenders).toEqual([]);
  });
});

describe('Role boundaries unchanged — no RBAC widening (R22)', () => {
  it('admin portal still admits exactly brand_owner, developer, regional_manager', () => {
    expect([...ADMIN_PORTAL_ROLES]).toEqual(['brand_owner', 'developer', 'regional_manager']);
  });

  it('all three admin-portal roles already had console access to the navigation targets', () => {
    // The redirects reuse existing console reachability under the single
    // source of truth (routePolicy) — no new grant is introduced here.
    // /customers is excluded for regional_manager: firestore.rules gates the
    // customers collection on isAdmin() (brand_owner/developer only).
    for (const role of ['brand_owner', 'developer', 'regional_manager'] as const) {
      expect(canAccessRoute(role, '/menu')).toBe(true);
    }
    for (const role of ['brand_owner', 'developer'] as const) {
      expect(canAccessRoute(role, '/customers')).toBe(true);
      expect(canAccessRoute(role, '/customers/any_doc_id')).toBe(true);
    }
    expect(canAccessRoute('regional_manager', '/customers')).toBe(false);
  });

  it('non-admin roles remain denied the admin portal (fail-closed, unchanged)', () => {
    for (const role of ['branch_owner', 'branch_staff', 'support'] as const) {
      expect(canAccessRoute(role, '/admin')).toBe(false);
      expect(canAccessRoute(role, '/admin/menu')).toBe(false);
    }
    // customer sessions can never hold a partner-console route.
    expect(canAccessRoute('customer', '/menu')).toBe(false);
    expect(canAccessRoute('customer', '/customers')).toBe(false);
  });

  it('disallowed-role and unauthenticated bounces are preserved in AdminPortalLayout', () => {
    expect(adminRoutesSrc).toContain('<Navigate to="/login" replace />');
    expect(adminRoutesSrc).toContain('<Navigate to="/dashboard" replace />');
  });
});

describe('Other admin routes preserved (R22)', () => {
  it('keeps core ops, payments, reconciliation, petpooja, system and the wildcard bounce', () => {
    expect(adminRoutesSrc).toContain('<Route index element={<AdminDashboardPlaceholder />} />');
    for (const pin of [
      '<Route path="orders" element={<AdminOrdersPage />} />',
      '<Route path="orders/live" element={<AdminOrdersPage />} />',
      '<Route path="orders/:orderId" element={<AdminOrderDeepLinkPage />} />',
      '<Route path="stores" element={<AdminStoresPage />} />',
      '<Route path="payments" element={<AdminPaymentsPage />} />',
      '<Route path="payments/:id" element={<AdminPaymentDetailsPage />} />',
      '<Route path="reconciliation" element={<AdminReconciliationPage />} />',
      '<Route path="petpooja" element={<PetpoojaOperationsLayout />}>',
      '<Route path="system" element={<SystemOperationsLayout />}>',
      'path="delivery-queue"',
      '<Route path="*" element={<Navigate to="/admin" replace />} />',
    ]) {
      expect(adminRoutesSrc).toContain(pin);
    }
  });

  it('mounts refunds as an exact-path till route outside the brand-only portal', () => {
    expect(appSrc).toContain('path="/admin/refunds"');
    expect(appSrc).toContain('allowedRoles={[...REFUND_CONSOLE_ROLES]}');
    expect(adminRoutesSrc).not.toContain('path="refunds"');
  });

  it('keeps the customers sub-routes (static paths rank above the :id fallback)', () => {
    for (const pin of [
      'path="customers/analytics"',
      'path="customers/segments"',
      'path="customers/loyalty"',
      'path="segments"',
    ]) {
      expect(adminRoutesSrc).toContain(pin);
    }
  });
});

describe('Retired localStorage boards redirect to real consoles (review 5)', () => {
  it('offers routes to the server coupon console; the fake board is unmounted and unimported', () => {
    // Nothing the local board persisted ever reached Firestore or the
    // customer coupon authority — /admin/coupons (server /coupons/*) is the
    // operational store, so the legacy entry redirects there.
    expect(adminRoutesSrc).toContain(
      '<Route path="offers" element={<Navigate to="/admin/coupons" replace />} />'
    );
    expect(adminRoutesSrc).toContain('<Route path="coupons" element={<AdminCouponsPage />} />');
    expect(adminRoutesSrc).not.toMatch(/import[^\n]*AdminOffersPage/);
    expect(adminRoutesSrc).not.toMatch(/element=\{<AdminOffersPage/);
  });

  it('segments routes to the orders board; the browser-local copy is unmounted and unimported', () => {
    expect(adminRoutesSrc).toContain(
      '<Route path="customers/segments" element={<Navigate to="/admin/orders" replace />} />'
    );
    expect(adminRoutesSrc).toContain(
      '<Route path="segments" element={<Navigate to="/admin/orders" replace />} />'
    );
    expect(adminRoutesSrc).not.toMatch(/import[^\n]*AdminSegmentsPage/);
    expect(adminRoutesSrc).not.toMatch(/element=\{<AdminSegmentsPage/);
    // The retired modules ship no bundle while unreferenced.
    expect(adminRoutesSrc).not.toMatch(/from "@\/admin\/pages\/AdminOffersPage"/);
    expect(adminRoutesSrc).not.toMatch(/from "@\/admin\/pages\/AdminSegmentsPage"/);
  });

  it('the nav lists the real coupon console instead of the fake offers board', () => {
    expect(adminLayoutSrc).toContain('label: "Coupons"');
    expect(adminLayoutSrc).toContain('to: "/admin/coupons"');
    expect(adminLayoutSrc).not.toContain('/admin/offers');
    expect(adminLayoutSrc).not.toContain('Offers & Banners');
  });
});

describe('Control Room stays route-level code-split (bundle guard)', () => {
  // The portal is ~44 pages of admin-only UI. It is imported lazily so partner
  // console sessions (branch staff on a phone, the KDS tablet) do not download
  // it. A static import here silently puts ~290 kB back in the entry chunk, and
  // nothing else in the suite would notice — hence this pin.
  it('App.tsx imports the admin route tree lazily, never statically', () => {
    expect(appSrc).toContain("import('@/pages/admin/AdminRoutes')");
    expect(appSrc).not.toMatch(/import\s+\{[^}]*\bAdminRoutes\b[^}]*\}\s+from/);
    expect(appSrc).not.toMatch(/import\s+AdminRoutes\s+from/);
  });

  it('the role allowlist comes from the standalone module, not the route tree', () => {
    // Importing the allowlist from AdminRoutes would drag the portal back into
    // the entry chunk as surely as importing the component.
    expect(appSrc).toContain("from '@/core/auth/adminPortalRoles'");
    expect(appSrc).not.toMatch(/import\s+\{[^}]*ADMIN_PORTAL_ROLES[^}]*\}\s+from\s+'@\/pages\/admin\/AdminRoutes'/);
    // …and the route tree still re-exports it, so the value has one home.
    expect(adminRoutesSrc).toContain('export { ADMIN_PORTAL_ROLES };');
  });

  it('the lazy boundary has a fallback, so a permitted role never sees a blank frame', () => {
    expect(appSrc).toContain('<Suspense fallback={<AdminPortalBootScreen />}>');
  });
});
