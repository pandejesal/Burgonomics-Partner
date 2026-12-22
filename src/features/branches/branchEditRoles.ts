import type { UserRole } from '@/types';

/**
 * May this role edit/configure an outlet and toggle its operating status?
 *
 * Mirrors the server gate on `POST /stores/setOperatingStatus`
 * (brand_owner/developer/branch_owner/branch_staff; support and
 * regional_manager are read-only) and the existing partner branch page scope:
 * brand-wide owner/developer may manage every outlet, branch_owner only its
 * own assigned outlet(s). support/regional_manager reach /branches to read the
 * network but the server refuses their writes, so they get no Config / Go
 * Offline / Go Live controls. Fails closed for absent/unknown roles.
 */
export function canEditBranchOutlet(
  role: UserRole | string | null | undefined,
  branchId: string,
  userBranchIds?: readonly string[] | null,
): boolean {
  if (!role) return false;
  if (role === 'brand_owner' || role === 'developer') return true;
  if (role === 'branch_owner') {
    return !!branchId && !!userBranchIds && userBranchIds.includes(branchId);
  }
  return false;
}
