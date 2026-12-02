import { BrowserRouter, HashRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Suspense, lazy, useEffect, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { PrivacyPage, SupportPage } from '@/pages/PrivacyPage';
import { LoginPage } from '@/pages/LoginPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { OrdersPage } from '@/pages/OrdersPage';
import { OrderDetailPage } from '@/pages/OrderDetailPage';
import { CustomersPage } from '@/pages/CustomersPage';
import { CustomerDetailPage } from '@/pages/CustomerDetailPage';
import { TicketsPage } from '@/pages/TicketsPage';
import { TicketDetailPage } from '@/pages/TicketDetailPage';
import { MenuPage } from '@/pages/MenuPage';
import { SettlementsPage } from '@/pages/SettlementsPage';
import { BranchesPage } from '@/pages/BranchesPage';
import { UsersPage } from '@/pages/UsersPage';
import { NotificationsPage } from '@/pages/NotificationsPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { DeliveryQueuePage } from '@/pages/DeliveryQueuePage';
import { KDSPage } from '@/pages/KDSPage';
import { AppLayout } from '@/components/layout/AppLayout';
import { ProtectedRoute } from '@/core/auth/ProtectedRoute';
import { ADMIN_PORTAL_ROLES } from '@/core/auth/adminPortalRoles';
import { AdminPortalBootScreen } from '@/components/ui/AdminPortalBootScreen';
import { Spinner } from '@/components/ui/Spinner';
import { ChatPage } from '@/pages/ChatPage';
import { titleForPath } from '@/utils/routeTitle';
import { GlobalOfflineBanner } from '@/components/ui/OfflineBanner';
import { registerRouterGoHome } from '@/shared/platform/hardwareBackButton';

import { AuthProvider } from '@/core/auth/AuthContext';
import { Toaster } from 'sonner';
import { AppErrorBoundary } from '@/core/errors/AppErrorBoundary';
import { queryClient } from '@/core/query/queryClient';

// `queryClient` (with the global query/mutation failure wiring) lives in
// `@/core/query/queryClient` so its real callbacks are testable without
// mounting the router. Re-exported here because `clearAppCaches` imports it
// from this module.
export { queryClient };

// Router shell only: BrowserRouter breaks on native file:/// URLs (no server
// to resolve deep paths on cold start). HashRouter keeps routing client-side
// on-device; web keeps BrowserRouter. No route/logic changes.
const Router = Capacitor.isNativePlatform() ? HashRouter : BrowserRouter;

/**
 * The Control Room (/admin/*, 44 pages) is a separate portal that only
 * brand_owner / developer / regional_manager reach. Loading it eagerly meant
 * every partner-console session — branch staff on a phone, the KDS tablet —
 * downloaded the whole admin surface before the dashboard painted. The role
 * gate below renders its children only for a permitted role, so roles that
 * cannot enter /admin never fetch this chunk at all.
 */
const AdminRoutes = lazy(() =>
  import('@/pages/admin/AdminRoutes').then((m) => ({ default: m.AdminRoutes }))
);

/**
 * `/analytics` is the only consumer of recharts (~430 kB minified, ~121 kB
 * gzipped). Importing the page statically put that chart bundle on the
 * first-paint path for every session — sign-in, the dashboard, the KDS tablet —
 * none of which draw a chart. It is the one heavy partner route nobody lands
 * on, so it loads on demand.
 */
const AnalyticsPage = lazy(() =>
  import('@/pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage }))
);

/** Outlet-level placeholder while a code-split route chunk arrives. */
function RouteChunkFallback() {
  return (
    <div
      className="flex min-h-[60vh] items-center justify-center"
      role="status"
      aria-label="Loading page"
    >
      <Spinner size="lg" />
    </div>
  );
}

/**
 * Inner error boundary INSIDE the router (P0-2): a thrown render/effect error
 * in any route renders the boundary fallback within the router shell instead
 * of unmounting <Router> itself (the outer AppErrorBoundary still owns
 * boot/render failures around the router and is unchanged). Keyed to the
 * current pathname so navigating (e.g. browser back) remounts it and resets
 * the error state. AppErrorBoundary is a plain class component — no router
 * hooks — so nesting it under useLocation is safe.
 */
function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation();
  return <AppErrorBoundary key={location.pathname}>{children}</AppErrorBoundary>;
}

/**
 * One central place for the document title (A11Y-L5): every route used to
 * render the static "Burgonomics Partner" title from index.html.
 */
function RouteTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = titleForPath(pathname);
  }, [pathname]);
  return null;
}

/**
 * Gives the native BACK handler a router-owned go-home. Registered from inside
 * <Router> because `useNavigate` is only available there; a raw history write
 * would drop react-router's idx/key and leave BACK inert afterwards.
 */
function RouterBackBridge() {
  const navigate = useNavigate();
  useEffect(() => {
    registerRouterGoHome(() => void navigate('/dashboard'));
    return () => registerRouterGoHome(null);
  }, [navigate]);
  return null;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AppErrorBoundary>
          <Router>
          <GlobalOfflineBanner />
          <RouteTitle />
          <RouterBackBridge />
          <RouteErrorBoundary>
          <Routes>
          {/* Public routes — single sign-in lives here. The legacy
              second login at /admin/login is gone (redirects to /login). */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/support" element={<SupportPage />} />

          {/* Protected partner routes — one Firebase session for everything,
              including the migrated Control Room (/admin/*). */}
          <Route element={<ProtectedRoute />}>
            {/* Control Room (migrated admin portal, 44 pages).
                Role gate lives in AdminPortalLayout; this wrapper only
                guarantees authentication. */}
            <Route
              path="/admin/*"
              element={
                <ProtectedRoute
                  allowedRoles={[...ADMIN_PORTAL_ROLES]}
                >
                  {/* Same boot screen the portal itself shows while the auth
                      session resolves, so a permitted role sees one continuous
                      "Loading Control Room..." rather than a blank frame. */}
                  <Suspense fallback={<AdminPortalBootScreen />}>
                    <AdminRoutes />
                  </Suspense>
                </ProtectedRoute>
              }
            />
            {/* Fullscreen Dedicated Kitchen Display System */}
            <Route path="/kds" element={<KDSPage />} />

            <Route element={<AppLayout />}>
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/orders" element={<OrdersPage />} />
              <Route path="/orders/:id" element={<OrderDetailPage />} />
              <Route path="/delivery-queue" element={<DeliveryQueuePage />} />
              <Route path="/customers" element={<CustomersPage />} />
              <Route path="/customers/:id" element={<CustomerDetailPage />} />
              <Route path="/chat" element={<ChatPage />} />
              <Route path="/tickets" element={<TicketsPage />} />
              <Route path="/tickets/:id" element={<TicketDetailPage />} />
              <Route path="/menu" element={<MenuPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/settings" element={<SettingsPage />} />

              {/* Brand owner, Developer, Support & Regional Manager */}
              <Route
                path="/branches"
                element={
                  <ProtectedRoute
                    allowedRoles={['brand_owner', 'developer', 'support', 'regional_manager']}
                  >
                    <BranchesPage />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/analytics"
                element={
                  <ProtectedRoute
                    allowedRoles={[
                      'brand_owner',
                      'developer',
                      'support',
                      'regional_manager',
                      'branch_owner',
                    ]}
                  >
                    <Suspense fallback={<RouteChunkFallback />}>
                      <AnalyticsPage />
                    </Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/settlements"
                element={
                  <ProtectedRoute
                    allowedRoles={['brand_owner', 'developer', 'branch_owner']}
                  >
                    <SettlementsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/users"
                element={
                  <ProtectedRoute
                    allowedRoles={['brand_owner', 'developer', 'support', 'regional_manager']}
                  >
                    <UsersPage />
                  </ProtectedRoute>
                }
              />
            </Route>
          </Route>

          {/* Default redirect */}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
        </RouteErrorBoundary>
      </Router>
      </AppErrorBoundary>
      {/* UX audit 2026-11-26 #20: `top-right` with no safe-area offset put
          toasts under the Android status bar and over the header's outlet
          switcher (and on top of the KDS audio banner). Bottom-centre with the
          gesture-bar inset matches the customer app's toaster. */}
      <Toaster
        position="bottom-center"
        richColors
        offset={{ bottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
        mobileOffset={{ bottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}
      />
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
