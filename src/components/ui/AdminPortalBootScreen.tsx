/**
 * First paint of the Control Room.
 *
 * Two waits render this screen: the auth session resolving inside
 * `AdminPortalLayout`, and — since `/admin/*` is route-level code-split — the
 * admin chunk downloading. Both use the same component so the hand-off is
 * invisible; there is never a flash of blank admin shell.
 *
 * Deliberately dependency-free and outside `src/admin/` so it can be imported
 * by the entry chunk without dragging admin code back into it.
 */
export function AdminPortalBootScreen() {
  return (
    <div className="flex h-screen w-screen flex-col items-center justify-center bg-[#F8F8F8] dark:bg-bg font-sans antialiased">
      <div className="relative flex flex-col items-center">
        <div className="flex h-16 w-16 animate-pulse items-center justify-center rounded-2xl bg-primary text-white font-bold text-2xl shadow-lg">
          B
        </div>
        <span className="mt-4 text-xs font-bold uppercase tracking-widest text-accent dark:text-accent-light animate-pulse">
          Loading Control Room...
        </span>
      </div>
    </div>
  );
}
