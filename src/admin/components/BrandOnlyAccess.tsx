import React from "react";
import { Link, Outlet } from "react-router-dom";
import { useAdmin } from "../hooks/useAdmin";

/**
 * Single permission source for brand-only surfaces.
 *
 * `admin.developer` is the permission AdminLayout grants to brand_owner and
 * developer only — the same two roles firestore.rules admits through
 * `isBrandOwner()`. Nav filtering and URL deep links therefore share one
 * predicate: a hidden nav item and a typed URL fail closed the same way.
 */
export function useBrandOnlyAccess(): boolean {
  const { hasPermission } = useAdmin();
  return hasPermission("admin.developer");
}

export interface BrandOnlyAccessCopy {
  /** One-line statement of what this role cannot open. */
  title: string;
  /** Why the surface is brand-only and what the role still has. */
  description: string;
  /** Where the back link points. Defaults to the admin dashboard. */
  backTo?: string;
  /** Back link label. Derived from `backTo` when omitted. */
  backLabel?: string;
}

function backLabelFor(backTo: string): string {
  return backTo === "/admin" ? "Back to dashboard (/admin)" : `Back to ${backTo}`;
}

/** Honest fail-closed state: no data, no actions, no silent empty board. */
export function BrandOnlyUnavailable({
  title,
  description,
  backTo = "/admin",
  backLabel,
}: BrandOnlyAccessCopy): React.ReactElement {
  return (
    <div
      role="alert"
      className="mx-auto max-w-xl space-y-4 py-16 px-6 text-center font-sans"
    >
      <h1 className="text-lg font-black text-gray-900 dark:text-white">{title}</h1>
      <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
        {description}
      </p>
      <Link
        to={backTo}
        className="inline-block rounded-xl bg-[#0E4825] px-4 py-2 text-xs font-bold text-white"
      >
        {backLabel ?? backLabelFor(backTo)}
      </Link>
    </div>
  );
}

/**
 * Pathless layout route: blocks the Outlet before a brand-only page can mount,
 * so no page effect can issue a read the rules will deny.
 */
export const BrandOnlyRouteGate: React.FC<BrandOnlyAccessCopy> = (props) =>
  useBrandOnlyAccess() ? <Outlet /> : <BrandOnlyUnavailable {...props} />;
