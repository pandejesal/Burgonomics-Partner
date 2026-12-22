import type { UserRole } from '@/types';

/**
 * Client mirror of the server ticket-write role matrices.
 *
 * `POST /tickets/resolve` and `POST /tickets/resolveNote` admit
 * brand_owner/developer/support/branch_owner; `POST /tickets/escalate` also
 * admits branch_staff (and excludes regional_manager). Roles outside these
 * lists may read tickets but their writes are refused by the server, so the UI
 * must not offer them actions that can only fail. Fails closed for
 * absent/unknown roles.
 */
export const TICKET_RESOLVE_ROLES: readonly UserRole[] = Object.freeze([
  'brand_owner',
  'developer',
  'support',
  'branch_owner',
]);

export const TICKET_ESCALATE_ROLES: readonly UserRole[] = Object.freeze([
  'brand_owner',
  'developer',
  'support',
  'branch_owner',
  'branch_staff',
]);

export function canResolveTicketRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return (TICKET_RESOLVE_ROLES as readonly string[]).includes(role);
}

export function canEscalateTicketRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return (TICKET_ESCALATE_ROLES as readonly string[]).includes(role);
}
