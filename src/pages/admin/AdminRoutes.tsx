import React, { Suspense, lazy } from "react";
import { Capacitor } from "@capacitor/core";
import { Routes, Route, Outlet, Navigate, Link } from "react-router-dom";
import { useAuthStore } from "@/stores/authStore";
import { canAccessRoute } from "@/core/auth/routePolicy";
import { ADMIN_PORTAL_ROLES } from "@/core/auth/adminPortalRoles";
import type { UserRole } from "@/types";
import { AdminLayout } from "@/admin/layouts/AdminLayout";
import { BrandMoneyRouteGate } from "@/admin/components/BrandMoneyAccess";
import { BrandOnlyRouteGate } from "@/admin/components/BrandOnlyAccess";
import { PetpoojaOperationsLayout } from "@/admin/layouts/PetpoojaOperationsLayout";
import { SystemOperationsLayout } from "@/admin/layouts/SystemOperationsLayout";
import { ThemeProvider } from "@/admin/theme/ThemeContext";
import { AdminPortalBootScreen } from "@/components/ui/AdminPortalBootScreen";

// Admin Pages — KDS/store-critical pages stay eager (kitchen + outlet ops
// must render with zero lazy delay). Everything else is route-level
// code-split via lazyPage below.
import { AdminDashboardPlaceholder } from "@/admin/pages/AdminDashboardPlaceholder";
import { AdminOrdersPage, AdminOrderDeepLinkPage } from "@/admin/pages/AdminOrdersPage";
import { AdminStoresPage } from "@/admin/pages/AdminStoresPage";

// Heavy recharts pages are code-split so the initial admin bundle stays lean.
// (Previously every chart page loaded upfront → 1.2MB+ admin-analytics chunk.)
// NOTE: the marketing dashboard is intentionally absent — /admin/marketing is a
// retired mock route (see RETIRED_MOCK_ROUTES) and is never imported, so its
// recharts bundle stays out of the shipped app entirely.
const AdminCustomerAnalyticsPage = lazy(
  () => import("@/admin/pages/AdminCustomerAnalyticsPage")
);
const SettlementIssuesPage = lazy(
  () => import("@/admin/pages/SettlementIssuesPage")
);
const AdminPaymentHealthPage = lazy(
  () => import("@/admin/pages/AdminPaymentHealthPage")
);
const AdminAnalyticsPage = lazy(() =>
  import("@/admin/pages/AdminAnalyticsPage").then((m) => ({
    default: m.AdminAnalyticsPage,
  }))
);

function AdminLazyFallback() {
  return (
    <div
      className="flex h-64 w-full flex-col items-center justify-center"
      role="status"
      aria-label="Loading analytics view"
    >
      <div className="h-10 w-10 animate-pulse rounded-2xl bg-primary font-bold text-white flex items-center justify-center">
        B
      </div>
      <span className="mt-3 text-xs font-bold uppercase tracking-widest text-accent animate-pulse">
        Loading analytics view...
      </span>
    </div>
  );
}
// Route-level code-split helper: wraps a lazy page so route JSX stays
// unchanged (<Route element={<AdminXPage />} />) while the page loads on
// demand with a consistent fallback.
function lazyPage<Props extends object>(
  loader: () => Promise<{ default: React.ComponentType<Props> }>,
  displayName: string
): React.FC<Props> {
  const LazyComponent = lazy(loader);
  const Wrapped: React.FC<Props> = (props) => (
    <Suspense fallback={<AdminLazyFallback />}>
      <LazyComponent {...props} />
    </Suspense>
  );
  Wrapped.displayName = displayName;
  return Wrapped;
}

// Adapter for pages with named-only exports (no default export). Typed
// loosely: page modules also export helpers/constants, so indexing cannot
// narrow to a component type without a cast.
const named = (
  importer: () => Promise<Record<string, any>>,
  exportName: string
): Promise<{ default: React.ComponentType<any> }> =>
  importer().then((m) => ({ default: m[exportName] as React.ComponentType<any> }));

const AdminCouponsPage = lazyPage(
  () => named(() => import("@/admin/pages/AdminCouponsPage"), "AdminCouponsPage"),
  "AdminCouponsPage"
);
// The localStorage-only offers board (AdminOffersPage) is retired: nothing it
// persisted ever reached Firestore or the customer coupon authority — the
// server-backed coupon console (/admin/coupons) is the operational store, so
// the legacy /admin/offers entry redirects there. The module is intentionally
// not imported, keeping the fixture bundle out of the shipped app.
// The campaigns / templates / automation / notifications-hub surfaces below are
// retired mock routes: every path that used to mount them now redirects to
// /admin/orders (see the route table). Their lazy loaders were dropped so the
// bundles stop shipping — a lazy import that no route references is still a
// real dynamic import and still emitted. The same applies to the retired
// localStorage offers board and segment workspace (see the route table).

// R22 (PA-01): the localStorage-only CRM pages (AdminCustomersPage /
// AdminCustomerProfilePage) are intentionally NOT routed here anymore —
// /admin/customers now navigates to the authoritative console CRM, and the
// :id deep-link fails closed with an honest unavailable page (see
// AdminCustomerRecordUnavailable below).
// (AdminOffersPage / AdminSegmentsPage loaders were removed with their routes;
// see the route table — the modules ship no bundle while unreferenced.)
const AdminPaymentsPage = lazyPage(
  () => import("@/admin/pages/AdminPaymentsPage"),
  "AdminPaymentsPage"
);
const AdminPaymentDetailsPage = lazyPage(
  () => import("@/admin/pages/AdminPaymentDetailsPage"),
  "AdminPaymentDetailsPage"
);
// Refunds is intentionally absent here: App.tsx mounts /admin/refunds as an
// exact-path route outside this brand-only portal so branch staff can close
// their own till returns without entering the admin portal.
const AdminReconciliationPage = lazyPage(
  () => import("@/admin/pages/AdminReconciliationPage"),
  "AdminReconciliationPage"
);
const AdminSettingsPage = lazyPage(
  () => named(() => import("@/admin/pages/AdminSettingsPage"), "AdminSettingsPage"),
  "AdminSettingsPage"
);
const AdminProfilePage = lazyPage(
  () => named(() => import("@/admin/pages/AdminProfilePage"), "AdminProfilePage"),
  "AdminProfilePage"
);
const AdminDeveloperPage = lazyPage(
  () => named(() => import("@/admin/pages/AdminDeveloperPage"), "AdminDeveloperPage"),
  "AdminDeveloperPage"
);
const AdminSystemPage = lazyPage(
  () => import("@/admin/pages/AdminSystemPage"),
  "AdminSystemPage"
);
// Guest ratings read (GET /admin/ratings): a reporting view, not live ops, so
// it stays route-level code-split like the other analytics surfaces.
const AdminRatingsPage = lazyPage(
  () => import("@/admin/pages/AdminRatingsPage"),
  "AdminRatingsPage"
);

// Petpooja pages — direct file imports, never via the barrel (which would
// drag them back into the eager bundle). Dashboard carries its own recharts
// bundle; monitor pages follow the same route-level split.
const PetpoojaDashboardPage = lazyPage(
  () => named(() => import("@/admin/pages/petpooja/PetpoojaDashboardPage"), "PetpoojaDashboardPage"),
  "PetpoojaDashboardPage"
);
const PetpoojaStoresPage = lazyPage(
  () => named(() => import("@/admin/pages/petpooja/PetpoojaStoresPage"), "PetpoojaStoresPage"),
  "PetpoojaStoresPage"
);
const PetpoojaLogsPage = lazyPage(
  () => named(() => import("@/admin/pages/petpooja/PetpoojaLogsPage"), "PetpoojaLogsPage"),
  "PetpoojaLogsPage"
);
const PetpoojaWebhooksPage = lazyPage(
  () => named(() => import("@/admin/pages/petpooja/PetpoojaWebhooksPage"), "PetpoojaWebhooksPage"),
  "PetpoojaWebhooksPage"
);
const PetpoojaQueuesPage = lazyPage(
  () => named(() => import("@/admin/pages/petpooja/PetpoojaQueuesPage"), "PetpoojaQueuesPage"),
  "PetpoojaQueuesPage"
);
const PetpoojaHealthPage = lazyPage(
  () => named(() => import("@/admin/pages/petpooja/PetpoojaHealthPage"), "PetpoojaHealthPage"),
  "PetpoojaHealthPage"
);
// Delivery dispatch queue stays eager (live ops, like KDS).
import { DeliveryQueuePage } from "@/pages/DeliveryQueuePage";

/**
 * Roles permitted inside the admin portal (/admin/*).
 *
 * Re-exported from `@/core/auth/adminPortalRoles` (which owns the value) so the
 * entry chunk can import the allowlist without pulling this route tree in.
 */
export { ADMIN_PORTAL_ROLES };

export function AdminPortalLayout() {
  const { user, loading } = useAuthStore();

  if (loading) {
    return <AdminPortalBootScreen />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!(ADMIN_PORTAL_ROLES as readonly string[]).includes(user.role)) {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <ThemeProvider>
      <AdminLayout>
        <Outlet />
      </AdminLayout>
    </ThemeProvider>
  );
}

/**
 * R22 (PA-01) honest fail-closed stand-in for /admin/customers/:id.
 *
 * The retired admin CRM profile page rendered browser-local entries whose ids
 * were never Firestore `customers` documents: the CRM shipped no seed, has no
 * creation path, and persisted only to localStorage, so no local id can be
 * mapped to a real backend record. This route therefore never forwards the id
 * to the console /customers/:id profile (that would presume a backend record
 * exists for a local-only reference) and renders no customer data at all —
 * it states the limitation and points at the authoritative CRM list.
 *
 * PAR-03b: the CRM link is role-aware. Firestore only admits brand admins to
 * `customers`, so a regional_manager gets the orders board instead of a
 * /customers → /dashboard bounce.
 */
export function AdminCustomerRecordUnavailable() {
  const { user } = useAuthStore();
  const canOpenCrm = canAccessRoute(user?.role, "/customers");
  return (
    <div className="mx-auto max-w-xl space-y-4 py-16 text-center font-sans">
      <h1 className="text-lg font-black text-gray-900 dark:text-white">
        Customer profile unavailable from the admin portal
      </h1>
      <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
        Customer profiles in the former admin demo CRM were stored only in
        this browser and were never real customer records. This link cannot be
        opened as a customer profile, and no backend record is assumed for it.
      </p>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        {canOpenCrm
          ? "Open the authoritative customer CRM to find and view real customer records:"
          : "The customer directory is readable only by brand owners and developers. Review the order record instead:"}
      </p>
      <Link
        to={canOpenCrm ? "/customers" : "/admin/orders"}
        className="inline-block rounded-xl bg-[#0E4825] px-4 py-2 text-xs font-bold text-white"
      >
        {canOpenCrm ? "Open Customer CRM (/customers)" : "Open orders (/admin/orders)"}
      </Link>
    </div>
  );
}

/**
 * PAR-03b: where the /admin/customers entry can land for an admin-portal role.
 * Kept as a pure function so the gate is pinned by tests.
 */
export function customerCrmEntryTarget(
  role: UserRole | undefined
): "crm" | "unavailable" {
  return canAccessRoute(role, "/customers") ? "crm" : "unavailable";
}

/**
 * Honest fallback for portal roles the customer directory is not readable for
 * (regional_manager). Sending them to /customers would only bounce off the
 * route guard to /dashboard — a silent dead end.
 */
export function AdminCustomerDirectoryUnavailable() {
  return (
    <div className="mx-auto max-w-xl space-y-4 py-16 text-center font-sans">
      <h1 className="text-lg font-black text-gray-900 dark:text-white">
        Customer directory unavailable for this role
      </h1>
      <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
        Customer records are readable only by brand owners and developers
        (Firestore rules gate the customers collection on brand-admin access).
        This role keeps the order records, including each order&apos;s customer
        details.
      </p>
      <Link
        to="/admin/orders"
        className="inline-block rounded-xl bg-[#0E4825] px-4 py-2 text-xs font-bold text-white"
      >
        Open orders (/admin/orders)
      </Link>
    </div>
  );
}

function CustomerCrmEntry() {
  const { user } = useAuthStore();
  if (customerCrmEntryTarget(user?.role) === "crm") {
    return <Navigate to="/customers" replace />;
  }
  return <AdminCustomerDirectoryUnavailable />;
}

export function AdminRoutes() {
  return (
    <Routes>
      <Route element={<AdminPortalLayout />}>
        {/* Legacy deep-link: the standalone /admin/login no longer exists —
            single sign-in lives at /login. Keep the path as a redirect so
            bookmarks and the old handover screenshots 18-22 resolve. */}
        <Route path="login" element={<Navigate to="/login" replace />} />

        {/* Dashboard & Core Ops */}
        <Route index element={<AdminDashboardPlaceholder />} />
        <Route path="orders" element={<AdminOrdersPage />} />
        <Route path="orders/live" element={<AdminOrdersPage />} />
        {/* `/admin/orders/:orderId` is a real deep link: the adapter reads the
            param and the board opens that order once (a closed drawer is not
            reopened by the next live snapshot). */}
        <Route path="orders/:orderId" element={<AdminOrderDeepLinkPage />} />
        {/* Guest ratings report — staff roles only (the AdminPortalLayout gate
            admits brand_owner / developer / regional_manager). */}
        <Route path="ratings" element={<AdminRatingsPage />} />

        {/* Stores / Outlets */}
        <Route path="stores" element={<AdminStoresPage />} />
        {/* Outlet registration writes brand-owned store documents
            (admin_stores create is brand-only) — block the typed URL. */}
        <Route
          element={
            <BrandOnlyRouteGate
              title="Outlet registration is unavailable for this role"
              description="Registering a new outlet writes brand-only store documents (admin_stores creation is limited to brand owners and developers). Your role keeps the outlet directory, operating controls and Petpooja sync."
              backTo="/admin/stores"
            />
          }
        >
          <Route path="stores/create" element={<AdminStoresPage />} />
        </Route>
        <Route path="stores/:storeId" element={<AdminStoresPage />} />

        {/* Catalog / Menu — R22 (PA-02): the old /admin/menu mounted a
            hardcoded 5-item demo with component-state-only toggles (no
            Firestore/Petpooja backing). The authoritative catalog is the
            partner console /menu (useBranchMenu → Firestore `products`, with
            best-effort Petpooja POS propagation), which admin-portal roles
            can already reach under the existing route policy. The entry route
            navigates there instead of rendering fake inventory. */}
        <Route path="menu" element={<Navigate to="/menu" replace />} />

        {/* Marketing / Offers / Campaigns */}
        <Route path="offers" element={<Navigate to="/admin/coupons" replace />} />
        <Route path="coupons" element={<AdminCouponsPage />} />
        {/* Marketing / Campaigns / Automation (Retired mock routes -> redirect to active orders) */}
        <Route path="campaigns" element={<Navigate to="/admin/orders" replace />} />
        <Route path="campaigns/create" element={<Navigate to="/admin/orders" replace />} />
        <Route path="templates" element={<Navigate to="/admin/orders" replace />} />
        <Route path="marketing" element={<Navigate to="/admin/orders" replace />} />
        <Route path="automation" element={<Navigate to="/admin/orders" replace />} />

        {/* Customers — R22 (PA-01): the old /admin/customers CRM read and
            wrote localStorage only ("Local directory" badge; mutations with
            fabricated attribution). The authoritative CRM is the partner
            console /customers (Firestore `customers`, rules-scoped). The
            entry route navigates there. The :id deep-link fails closed with
            an honest unavailable page — local CRM ids were never Firestore
            doc ids, so forwarding them would presume a backend record.
            analytics/segments/loyalty sub-routes below are preserved
            unchanged (static paths rank above the :id fallback). */}
        <Route path="customers" element={<CustomerCrmEntry />} />
        <Route path="customers/:id" element={<AdminCustomerRecordUnavailable />} />
        <Route
          path="customers/analytics"
          element={
            <Suspense fallback={<AdminLazyFallback />}>
              <AdminCustomerAnalyticsPage />
            </Suspense>
          }
        />
        <Route path="customers/loyalty" element={<Navigate to="/admin/orders" replace />} />
        {/* The localStorage-only segment workspace (AdminSegmentsPage) reads
            and writes a browser-local customer copy that never reaches
            Firestore or any live customer directory. Both legacy entries
            redirect to the orders board instead of rendering the fixture. */}
        <Route path="customers/segments" element={<Navigate to="/admin/orders" replace />} />
        <Route path="segments" element={<Navigate to="/admin/orders" replace />} />

        {/* Payments */}
        <Route path="payments" element={<AdminPaymentsPage />} />
        <Route path="payments/:id" element={<AdminPaymentDetailsPage />} />
        {!Capacitor.isNativePlatform() && <Route
          path="settlement-issues"
          element={
            <Suspense fallback={<AdminLazyFallback />}>
              <SettlementIssuesPage />
            </Suspense>
          }
        />}
        {/* Brand-only money surfaces: the nav hides these links for non-brand
            roles, so direct URLs must fail closed through the same gate.
            Refunds is excluded: it is a till task served by its own exact-path
            route in App.tsx, not a brand-only admin surface. */}
        <Route element={<BrandMoneyRouteGate />}>
          <Route
            path="payment-health"
            element={
              <Suspense fallback={<AdminLazyFallback />}>
                <AdminPaymentHealthPage />
              </Suspense>
            }
          />
          <Route path="reconciliation" element={<AdminReconciliationPage />} />
        </Route>

        {/* Hubs / Profile / Settings */}
        <Route
          path="analytics-hub"
          element={
            <Suspense fallback={<AdminLazyFallback />}>
              <AdminAnalyticsPage />
            </Suspense>
          }
        />
        <Route path="notifications-hub" element={<Navigate to="/admin/orders" replace />} />
        <Route path="settings-hub" element={<AdminSettingsPage />} />
        <Route path="settings" element={<AdminSettingsPage />} />
        <Route path="profile" element={<AdminProfilePage />} />
        {/* admin_audit_logs is brand-only; a typed URL must fail closed. */}
        <Route
          element={
            <BrandOnlyRouteGate
              title="Developer audit log is unavailable for this role"
              description="The administrative audit trail (admin_audit_logs) is a brand-only surface. Your role keeps the order, outlet and Petpooja operations in the admin portal."
            />
          }
        >
          <Route path="developer" element={<AdminDeveloperPage />} />
        </Route>

        {/* Petpooja POS Bridge & Delivery Operations */}
        <Route path="petpooja" element={<PetpoojaOperationsLayout />}>
          <Route
            index
            element={
              <Suspense fallback={<AdminLazyFallback />}>
                <PetpoojaDashboardPage />
              </Suspense>
            }
          />
          <Route path="stores" element={<PetpoojaStoresPage />} />
          {/* Sync/webhook logs are read from brand-only collections
              (petpooja_sync_logs / petpooja_webhook_logs): URL deep links must
              fail closed for non-brand roles, not paint a denied empty table. */}
          <Route
            element={
              <BrandOnlyRouteGate
                title="Petpooja sync logs and webhooks are unavailable for this role"
                description="Sync logs and webhook payloads are brand-only surfaces (petpooja_sync_logs and petpooja_webhook_logs admit brand owners and developers only). Your role keeps the connected stores, queues and health views."
                backTo="/admin/petpooja"
              />
            }
          >
            <Route path="logs" element={<PetpoojaLogsPage />} />
            <Route path="webhooks" element={<PetpoojaWebhooksPage />} />
          </Route>
          <Route path="queues" element={<PetpoojaQueuesPage />} />
          <Route path="health" element={<PetpoojaHealthPage />} />
        </Route>

        {/* Delivery Queue (Mounted under PetpoojaOperationsLayout) */}
        <Route
          path="delivery-queue"
          element={
            <PetpoojaOperationsLayout>
              {/* The delivery queue is dark-native in the partner console.
                  Admin ThemeProvider does not add `.dark`, so give the light
                  admin frame an explicit dark canvas instead of rewriting the
                  whole page's palette for one mount. */}
              <div className="rounded-2xl bg-[#0a0f0c] p-4 text-gray-200">
                <DeliveryQueuePage />
              </div>
            </PetpoojaOperationsLayout>
          }
        />


        {/* System Diagnostics — one registered route per tab. */}
        <Route path="system" element={<SystemOperationsLayout />}>
          <Route index element={<AdminSystemPage activeView="overview" />} />
          <Route path="apis" element={<AdminSystemPage activeView="apis" />} />
          <Route path="audit" element={<AdminSystemPage activeView="audit" />} />
          <Route path="database" element={<AdminSystemPage activeView="database" />} />
          <Route path="feature-flags" element={<AdminSystemPage activeView="feature-flags" />} />
          <Route path="health" element={<Navigate to="/admin/system/metrics" replace />} />
          <Route path="jobs" element={<AdminSystemPage activeView="jobs" />} />
          <Route path="logs" element={<AdminSystemPage activeView="logs" />} />
          <Route path="metrics" element={<AdminSystemPage activeView="metrics" />} />
          <Route path="queues" element={<AdminSystemPage activeView="queues" />} />
          <Route path="cache" element={<AdminSystemPage activeView="cache" />} />
          <Route path="redis" element={<Navigate to="/admin/system/cache" replace />} />
          <Route path="security" element={<AdminSystemPage activeView="security" />} />
          <Route path="settings" element={<AdminSystemPage activeView="settings" />} />
        </Route>

        {/* Legacy/deep-link targets: the AOV KPI card and old bookmarks point at
            /admin/analytics, which was never a route — redirect to the registered
            hub instead of an empty content pane. */}
        <Route path="analytics" element={<Navigate to="/admin/analytics-hub" replace />} />
        {/* Unregistered /admin/... paths rendered an empty pane (sidebar stayed,
            content blank) — bounce them to the admin home. */}
        <Route path="*" element={<Navigate to="/admin" replace />} />
      </Route>
    </Routes>
  );
}
