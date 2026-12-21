import type { UserRole } from '@/types';

/**
 * Roles the server admits to order-status WRITES (`POST /orders/bumpStatus`:
 * accept/prepare/ready/dispatch/complete/void). Kept in a dependency-free
 * module so a boot-path screen (KDS) can read the matrix without pulling the
 * session-safety/refund-role modules into the App chunk.
 *
 * Mirrors the server `requireRole` gate: regional_manager and support have
 * READ access but their writes are refused. Fails closed for absent/unknown.
 */
export const ORDER_STATUS_WRITE_ROLES: readonly UserRole[] = Object.freeze([
  'brand_owner',
  'developer',
  'branch_owner',
  'branch_staff',
]);

/** May this role change an order's status? Role-only (no session snapshot). */
export function canWriteOrderStatusRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return (ORDER_STATUS_WRITE_ROLES as readonly string[]).includes(role);
}
