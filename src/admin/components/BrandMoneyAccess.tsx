import React from "react";
import { Link, Outlet } from "react-router-dom";
import { useAdmin } from "../hooks/useAdmin";

/**
 * Single permission source for brand-only money surfaces. `admin.developer`
 * is the permission AdminLayout uses to show the Refunds nav item, so URL
 * deep links and the dashboard widget now follow the same gate as the nav.
 */
export function useBrandMoneyAccess(): boolean {
  const { hasPermission } = useAdmin();
  return hasPermission("admin.developer");
}

/** Honest fail-closed state: no data, no money actions, no silent empty board. */
export function BrandMoneyUnavailable(): React.ReactElement {
  return (
    <div
      role="alert"
      className="mx-auto max-w-xl space-y-4 py-16 px-6 text-center font-sans"
    >
      <h1 className="text-lg font-black text-gray-900 dark:text-white">
        This money view is unavailable for this role
      </h1>
      <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
        Refunds, reconciliation and payment health are brand-only surfaces.
        Your role keeps the order and outlet operations in the Control Room.
      </p>
      <Link
        to="/admin"
        className="inline-block rounded-xl bg-[#0E4825] px-4 py-2 text-xs font-bold text-white"
      >
        Back to dashboard (/admin)
      </Link>
    </div>
  );
}

/** Pathless layout route: blocks the Outlet before a money page can mount. */
export const BrandMoneyRouteGate: React.FC = () =>
  useBrandMoneyAccess() ? <Outlet /> : <BrandMoneyUnavailable />;
