import type { UserRole } from '@/types';

/**
 * Roles permitted inside the Control Room (`/admin/*`).
 *
 * Single sign-in: the outer App router already enforces authentication via the
 * unified partner session. This is the second, role-level gate — brand owners,
 * developers and regional managers get the migrated admin surface. Branch
 * owners/staff and support keep their partner-console surface (/dashboard,
 * /orders, /menu, …) and are bounced to /dashboard.
 *
 * This lives outside `pages/admin/AdminRoutes` on purpose: `App.tsx` needs the
 * allowlist at module scope to build the route element, and importing it from
 * the route tree would pull the whole (lazily-loaded) admin portal back into
 * the entry chunk. `AdminRoutes` re-exports it so existing importers and the
 * route-policy tests keep a single source of truth.
 *
 * ADMISSION IS READ ACCESS, NOT WRITE PERMISSION. A role listed here may open
 * the page; whether it may ACT (accept/void/dispatch/bump an order) is a
 * separate server gate, mirrored by `canWriteOrderStatus` /
 * `canCancelOrder` in `@/features/orders/orderCancelRoles`. regional_manager
 * is admitted here but is read-only for order writes: every action button must
 * be gated by that matrix, never by this allowlist. (The matrix lives in the
 * feature layer so `core/auth` keeps no dependency on order features.)
 */
export const ADMIN_PORTAL_ROLES = [
  'brand_owner',
  'developer',
  'regional_manager',
] as const satisfies readonly UserRole[];
