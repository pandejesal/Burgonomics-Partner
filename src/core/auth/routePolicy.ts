import type { UserRole } from "@/types";

/**
 * Single source of truth for partner route access.
 * Used by ProtectedRoute (enforced) and useRBAC.canAccessRoute (queries).
 * Default is DENY — every role lists what it may touch, nothing is open.
 */
/**
 * The refunds console is a till task, not a Control Room page: branch roles
 * need it to close a counter-UPI return through the server-scoped ledger.
 * This path is the ONLY /admin path they may open — the rest of the portal
 * stays brand/regional-only.
 */
export const REFUND_CONSOLE_ROLES: readonly UserRole[] = [
  "brand_owner",
  "developer",
  "branch_owner",
  "branch_staff",
];

export function canAccessRoute(
  role: UserRole | undefined,
  pathname: string,
): boolean {
  if (!role) return false;

  // Normalize: strip trailing slashes so "/orders/" polices like "/orders",
  // and lower-case because the router matches case-insensitively
  // (`caseSensitive` defaults to false). A case-sensitive prefix check let a
  // restricted role reach `/Customers` or `/Settlements` by capitalizing it.
  const path = (
    pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname
  ).toLowerCase();

  // Customer accounts can never hold a partner-console session (authStore
  // rejects them at sign-in). Deny explicitly so the full-access fallthrough
  // below can never read as a customer grant.
  if (role === "customer") return false;

  // Narrow exception to the /admin deny below: one path, no portal access.
  if (path === "/admin/refunds") return REFUND_CONSOLE_ROLES.includes(role);

  // Kitchen staff: KDS, base order views, and the branch-scoped ticket queue.
  // firestore.rules admits branch_staff to support_tickets/tickets through the
  // isBranchOwner() + ownsBranch() read/update arms, and the server ticket
  // routes scope them to their own branch, so denying the route here only
  // bounced ticket pushes to /kds while the data layer allowed the read.
  if (role === "branch_staff") {
    const allowed = [
      "/kds",
      "/orders",
      "/dashboard",
      "/menu",
      "/delivery-queue",
      "/tickets",
    ];
    return allowed.some((prefix) => path.startsWith(prefix));
  }

  // Branch owners: everything except brand-level management, the admin portal
  // and customer PII. firestore.rules gates the customers collection on
  // `isUser(customerId) || isAdmin()` (brand_owner/developer only), so a
  // branch owner reaching /customers only ever got a permission-denied page.
  //
  // /settlements is NOT restricted for a branch owner: it reads its own
  // branch's month-end statement through the authenticated API, which returns a
  // projected view (no brand staff e-mail, no internal control notes). The raw
  // `branch_settlements` document is brand-only, so that projection cannot be
  // bypassed by reading Firestore directly. Generating a month and recording a
  // payment stay brand-only, and the screen hides those actions.
  if (role === "branch_owner") {
    const restricted = ["/branches", "/users", "/admin", "/customers"];
    return !restricted.some((prefix) => path.startsWith(prefix));
  }

  // Support: tickets, no admin portal, no app settings, no team roster and
  // no customer PII (the same brand-admin-only rules gate as branch owners).
  //
  // /users is denied: firestore.rules gates `users` reads on isUser/isAdmin
  // (brand_owner/developer only), so a support account reaching /users only
  // ever got a permission-denied page.
  //
  // /settlements is denied to support and regional managers: the settlement
  // read scope admits the owner, brand roles and a branch's own owner only, so
  // offering the screen would only produce a server refusal.
  if (role === "support") {
    const restricted = [
      "/admin",
      "/settings",
      "/customers",
      "/settlements",
      "/users",
    ];
    return !restricted.some((prefix) => path.startsWith(prefix));
  }

  // Regional managers: console-wide reporting, but customer PII and the team
  // roster stay behind the brand-admin rules gate — the UI must not offer
  // /customers or /users here.
  if (role === "regional_manager") {
    const restricted = ["/customers", "/settlements", "/users"];
    return !restricted.some((prefix) => path.startsWith(prefix));
  }

  // brand_owner, developer: full partner-console access. Explicit rather than
  // a bare `return true` so a role added to UserRole later cannot silently
  // inherit the whole console (the header's "default deny" contract).
  if (role === "brand_owner" || role === "developer") return true;
  role satisfies never;
  return false;
}

/**
 * Roles the canonical firestore.rules allow to read franchise lead PII:
 * `isBrandOwner()` is brand_owner + developer ONLY. branch_owner, branch_staff,
 * support and regional_manager are denied, so franchise UI must not be offered
 * to them (a denied read otherwise looks like an empty pipeline).
 */
export const FRANCHISE_LEAD_READ_ROLES: UserRole[] = [
  "brand_owner",
  "developer",
];

/** Brand-level roles (brand_owner / developer). Branch roles never are. */
export function isBrandRole(role: UserRole | undefined): boolean {
  return !!role && FRANCHISE_LEAD_READ_ROLES.includes(role);
}

export function canReadFranchiseLeads(role: UserRole | undefined): boolean {
  return isBrandRole(role);
}

/**
 * Walk-in order create is branch-only: firestore.rules `orders` create admits
 * the `cust_walkin` arm only for isBranchOwner() (branch_owner/branch_staff)
 * with ownsBranch(branchId). Brand/support/regional roles must not be offered
 * an action that can only end in permission-denied.
 */
export function canCreateWalkInOrders(role: UserRole | undefined): boolean {
  return role === "branch_owner" || role === "branch_staff";
}

/**
 * firestore.rules branch_announcements create: globalAnnouncementWriter()
 * (brand_owner, developer, support) or ownsBranch (branch roles are not on
 * this screen). regional_manager matches no arm.
 */
export function canPublishBranchAnnouncement(
  role: UserRole | undefined,
): boolean {
  return role === "brand_owner" || role === "developer" || role === "support";
}

/**
 * firestore.rules ticket update arms: brand_owner/developer, or
 * branch_owner/branch_staff with ownsBranch. support and regional_manager may
 * only use the server ticket routes.
 */
export function canWriteTicketTimelineDirectly(
  role: UserRole | undefined,
): boolean {
  return (
    role === "brand_owner" ||
    role === "developer" ||
    role === "branch_owner" ||
    role === "branch_staff"
  );
}

/**
 * Console roles that may hold a partner session. 'customer' is excluded by
 * design (denied above) — it never appears in sidebar/header navigation.
 */
export const PARTNER_CONSOLE_ROLES: UserRole[] = [
  "brand_owner",
  "developer",
  "support",
  "regional_manager",
  "branch_owner",
  "branch_staff",
];

/**
 * Roles permitted to reach `pathname`, per the enforced policy above.
 * Navigation consumes this so nav role lists can never disagree with the
 * guard: `navItem.roles` IS `rolesForRoute(navItem.path)`.
 */
export function rolesForRoute(pathname: string): UserRole[] {
  return PARTNER_CONSOLE_ROLES.filter((role) => canAccessRoute(role, pathname));
}
