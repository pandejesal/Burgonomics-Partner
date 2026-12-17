import { Suspense, useEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { RouteChunkFallback } from '@/components/ui/RouteChunkFallback';
import { useAppStore } from '@/stores/appStore';

export function AppLayout() {
  const { sidebarOpen, setSidebarOpen } = useAppStore();
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const isFirstRenderRef = useRef(true);

  // Every route change leaves focus on the sidebar/nav link that was
  // activated. Move focus to the main content once per navigation so
  // keyboard and screen-reader users start at the new page, not behind.
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div className="min-h-screen bg-bg">
      {/* First focusable element: jumps keyboard users past sidebar + header. */}
      <a
        href="#main-content"
        onClick={(e) => {
          // Under HashRouter a bare #main-content href rewrites the route
          // hash and navigates to /dashboard. Prevent that and move focus
          // directly, like AdminLayout.
          e.preventDefault();
          mainRef.current?.focus();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:top-2 focus:left-2 focus:px-4 focus:py-2 focus:rounded-lg focus:bg-[#0E4825] focus:text-white focus:font-bold focus:text-sm"
      >
        Skip to main content
      </a>
      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <Sidebar />

      {/* Main content */}
      <div className="lg:ml-64">
        <Header />
        <main id="main-content" ref={mainRef} tabIndex={-1} className="p-4 lg:p-6">
          {/* One Suspense boundary for every route-level `lazy()` page: the
              sidebar + header stay mounted while the page chunk arrives, so a
              cold navigation shows the real frame with a spinner in it rather
              than a blank screen. The eager routes (dashboard, orders, the
              delivery queue) never suspend, so their render path is unchanged. */}
          <Suspense fallback={<RouteChunkFallback />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}
