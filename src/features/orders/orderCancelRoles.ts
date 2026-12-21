import type { UserRole } from '@/types';
import { REFUND_RELEASE_ROLES } from '@/admin/pages/refundRoles';
import {
  isStalePrivilegedSession,
  type SessionSnapshot,
} from '@/features/auth/sessionSafety';

/**
 * Canonical order-CANCELLATION role matrix — single source for the order
 * detail action and the cancel/refund modal.
 *
 * Mirrors the server gate exactly (functions `requireRole` on
 * POST /orders/bumpStatus, the route a cancel posts through):
 * brand_owner, developer, branch_owner, branch_staff. support and
 * regional_manager have /orders READ access (routePolicy) but the server
 * refuses their writes — offering them a Cancel button only opened a
 * dead-end "Manager Authorization Required" wall. No client-only role
 * (superadmin/manager/…) is ever privileged here: the server never admits
 * it, so the UI must never offer the action.
 *
 * DELIBERATELY DISTINCT from the refund-release matrix: money movement
 * (POST /payments/refund: brand_owner/developer/support) is a SEPARATE,
 * stricter gate — branch_staff may cancel but never release a refund,
 * support may release a refund but never cancel. Do not merge the two
 * lists. The refund list itself stays canonically defined in
 * `@/admin/pages/refundRoles` and is re-exported below so order surfaces
 * cannot drift onto a client-invented privileged role.
 *
 * Fails CLOSED: absent, unknown, unlisted, or stale-session roles are
 * never granted.
 */
export const CANCEL_ORDER_ROLES: readonly UserRole[] = Object.freeze([
  'brand_owner',
  'developer',
  'branch_owner',
  'branch_staff',
]);

/** Server refund-release roles (POST /payments/refund), canonical source: refundRoles. */
export { REFUND_RELEASE_ROLES };

/**
 * May this role cancel an order? Fails closed. When a session snapshot is
 * supplied, a stale/unverified session (cached offline grace or a profile
 * with no live Firebase user) denies even an otherwise-privileged role —
 * the operator must re-login rather than act from cached privileged UI.
 */
export function canCancelOrder(
  role: string | null | undefined,
  session?: SessionSnapshot,
): boolean {
  if (!role) return false;
  if (session && isStalePrivilegedSession(session)) return false;
  return (CANCEL_ORDER_ROLES as readonly string[]).includes(role);
}

/** May this role release the refund leg of a cancellation? Fails closed, stale sessions denied. */
export function canReleaseOrderRefund(
  role: string | null | undefined,
  session?: SessionSnapshot,
): boolean {
  if (!role) return false;
  if (session && isStalePrivilegedSession(session)) return false;
  return (REFUND_RELEASE_ROLES as readonly string[]).includes(role);
}

/**
 * The roles the server admits to order-status WRITES
 * (POST /orders/bumpStatus: accept/prepare/ready/dispatch/complete/void).
 * Same server gate as cancellation, so it derives from the one matrix above:
 * regional_manager and support can READ the board but their writes are
 * refused, and a UI that offers them only opens a 403 wall.
 */
export const ORDER_STATUS_WRITE_ROLES: readonly UserRole[] = CANCEL_ORDER_ROLES;

/** May this role change an order's status at all? Fails closed, stale sessions denied. */
export function canWriteOrderStatus(
  role: string | null | undefined,
  session?: SessionSnapshot,
): boolean {
  if (!role) return false;
  if (session && isStalePrivilegedSession(session)) return false;
  return (ORDER_STATUS_WRITE_ROLES as readonly string[]).includes(role);
}
