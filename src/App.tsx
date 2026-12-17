import { BrowserRouter, HashRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Suspense, lazy, useEffect, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { PrivacyPage, SupportPage } from '@/pages/PrivacyPage';
import { TermsPage } from '@/pages/TermsPage';
import { LoginPage } from '@/pages/LoginPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { OrdersPage } from '@/pages/OrdersPage';
import { OrderDetailPage } from '@/pages/OrderDetailPage';
import { DeliveryQueuePage } from '@/pages/DeliveryQueuePage';
import { KDSPage } from '@/pages/KDSPage';
import { AppLayout } from '@/components/layout/AppLayout';
import { ProtectedRoute } from '@/core/auth/ProtectedRoute';
import { ADMIN_PORTAL_ROLES } from '@/core/auth/adminPortalRoles';
import { REFUND_CONSOLE_ROLES } from '@/core/auth/routePolicy';
import { ThemeProvider } from '@/admin/theme/ThemeContext';
import { AdminPortalBootScreen } from '@/components/ui/AdminPortalBootScreen';
import { RouteChunkFallback } from '@/components/ui/RouteChunkFallback';
import { titleForPath } from '@/utils/routeTitle';
import { GlobalOfflineBanner } from '@/components/ui/OfflineBanner';
import { registerRouterGoHome } from '@/shared/platform/hardwareBackButton';
import { DeepLinkRouter } from '@/shared/platform/appLinkRouter';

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
 * The refunds page is a till task: branch roles must close their own counter
 * UPI returns, but they never enter the brand-only Control Room. This exact
 * path is mounted outside the /admin/* portal with its own narrow role gate;
 * every other /admin path still goes through the portal gate above.
 */
const AdminRefundsPage = lazy(() => import('@/admin/pages/AdminRefundsPage'));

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

/**
 * Route-level split for the console pages that are NOT on a boot path.
 *
 * Measured (rolldown `renderedLength` per module, 2026-12 build): these 11
 * pages and their exclusive subtrees were ~50% of the 629 kB `App-*.js`
 * chunk — e.g. ChatPage 38.5 kB, TicketDetailPage 37.3 kB, SettlementsPage
 * 35.7 kB, MenuPage 19.7 kB, BranchesPage 19.1 kB — yet none of them can be
 * reached before sign-in or from the KDS tablet. The eager set is the
 * documented zero-lazy-delay one: `/login`, `/kds`, `/dashboard`, `/orders`
 * (+ `/orders/:id`), the delivery queue (live ops — see AdminRoutes.tsx) and
 * the `AppLayout` shell. Everything else waits for its route.
 *
 * `lazy()` only fetches when the element actually renders, so a role that
 * cannot enter a gated route (`/branches`, `/settlements`, `/users`) never
 * downloads it at all. The Suspense boundary is the `<Outlet />` in
 * `AppLayout`, so the sidebar/header frame never unmounts while a page chunk
 * arrives.
 */
const ChatPage = lazy(() =>
  import('@/pages/ChatPage').then((m) => ({ default: m.ChatPage }))
);
const TicketsPage = lazy(() =>
  import('@/pages/TicketsPage').then((m) => ({ default: m.TicketsPage }))
);
const TicketDetailPage = lazy(() =>
  import('@/pages/TicketDetailPage').then((m) => ({ default: m.TicketDetailPage }))
);
const SettlementsPage = lazy(() =>
  import('@/pages/SettlementsPage').then((m) => ({ default: m.SettlementsPage }))
);
const BranchesPage = lazy(() =>
  import('@/pages/BranchesPage').then((m) => ({ default: m.BranchesPage }))
);
const UsersPage = lazy(() =>
  import('@/pages/UsersPage').then((m) => ({ default: m.UsersPage }))
);
const MenuPage = lazy(() =>
  import('@/pages/MenuPage').then((m) => ({ default: m.MenuPage }))
);
const CustomersPage = lazy(() =>
  import('@/pages/CustomersPage').then((m) => ({ default: m.CustomersPage }))
);
const CustomerDetailPage = lazy(() =>
  import('@/pages/CustomerDetailPage').then((m) => ({ default: m.CustomerDetailPage }))
);
const NotificationsPage = lazy(() =>
  import('@/pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage }))
);
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);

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
      {/* MotionConfig reducedMotion="user" lives at the motion boundary
          (AdminLayout + AdminRefundsPage, inside the lazy admin chunk):
          a static root import here would put the motion runtime back on
          the boot path of every session, incl. the KDS tablet. */}
      <AuthProvider>
        <AppErrorBoundary>
          <Router>
          <GlobalOfflineBanner />
          <RouteTitle />
          <RouterBackBridge />
          <DeepLinkRouter />
          <RouteErrorBoundary>
          <Routes>
          {/* Public routes — single sign-in lives here. The legacy
              second login at /admin/login is gone (redirects to /login). */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/support" element={<SupportPage />} />

          {/* Protected partner routes — one Firebase session for everything,
              including the migrated Control Room (/admin/*). */}
          <Route element={<ProtectedRoute />}>
            {/* Exact-path static route outranks the /admin/* portal below.
                No AppLayout/AdminLayout shell: branch staff get the refund
                console only, never the brand portal navigation. */}
            <Route
              path="/admin/refunds"
              element={
                <ProtectedRoute allowedRoles={[...REFUND_CONSOLE_ROLES]}>
                  <ThemeProvider>
                    <Suspense fallback={<AdminPortalBootScreen />}>
                      <AdminRefundsPage />
                    </Suspense>
                  </ThemeProvider>
                </ProtectedRoute>
              }
            />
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
                    allowedRoles={['brand_owner', 'developer']}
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
