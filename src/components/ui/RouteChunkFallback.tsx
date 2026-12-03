import { Spinner } from '@/components/ui/Spinner';

/**
 * Outlet-level placeholder while a code-split route chunk arrives.
 *
 * Shared by every route-level `lazy()` boundary (the partner shell's
 * `<Outlet />` in `AppLayout`, and `/analytics` in `App.tsx`) so a page that
 * is still downloading never flashes a blank content pane or shifts the
 * sidebar/header frame.
 */
export function RouteChunkFallback() {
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
