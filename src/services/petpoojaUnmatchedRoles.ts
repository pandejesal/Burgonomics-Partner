import type { UserRole } from '@/types';

/**
 * Canonical Petpooja PARKED-EVENT review role matrix — MIRRORS the Cloud
 * Functions gate.
 *
 * Source of truth (functions/src/index.ts:2183):
 *   GET  /petpooja/unmatched
 *   POST /petpooja/unmatched/orders/:id/review
 *   POST /petpooja/unmatched/stock/:id/review
 *     requireRole(["brand_owner", "developer", "support"])
 *
 * WHY THIS MODULE EXISTS: the review panel lives on the admin Queue Dashboard,
 * which regional managers can reach but the server refuses for exactly these
 * routes. Offering "Mark reviewed"/"Ignore" to them would make every tap a
 * guaranteed 403 that reads like a broken queue. The list below is the client's
 * copy of the server's rule, nothing more — it decides whether to OFFER a
 * control, never to grant anything.
 *
 * Fails CLOSED: an absent, unknown, or unlisted role is never granted.
 */
export const PETPOOJA_UNMATCHED_REVIEW_ROLES: readonly UserRole[] = [
  'brand_owner',
  'developer',
  'support',
];

/** May this role record a decision on a parked Petpooja event? Fails closed. */
export function canReviewPetpoojaUnmatched(role: string | null | undefined): boolean {
  if (!role) return false;
  return (PETPOOJA_UNMATCHED_REVIEW_ROLES as readonly string[]).includes(role);
}

/** Copy shown in place of the decision controls when the role may not review. */
export const UNMATCHED_REVIEW_DENIED_COPY =
  'Recording a decision on parked Petpooja events is reserved for brand owners, developers and support — your role can read this queue but cannot clear it.';
