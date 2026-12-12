import type { User } from '@/types';
import { resolveScopedBranchIds } from '@/utils/branchScope';

/**
 * Resolves the single outlet Settings controls may bind to.
 *
 * `selectedBranchId` is persisted in localStorage, so it is user-writable and
 * must never be trusted verbatim: a stale or forged id would otherwise bind
 * `StoreOperatingToggle` to an outlet the operator is not assigned to.
 * `resolveScopedBranchIds` clamps it — a scoped user only ever resolves to
 * their assigned branches, and a global role only to its explicit selection.
 *
 * Fallback preserves the previous defaulting rule: only when the clamped
 * scope names exactly one outlet may that outlet be used implicitly. A
 * multi-outlet account with no valid selection resolves to `null` rather
 * than silently acting on an arbitrary outlet.
 */
export function resolveSettingsBranch<Branch extends { readonly id: string }>(
  branches: readonly Branch[],
  user: Pick<User, 'role' | 'branchIds'> | null | undefined,
  selectedBranchId: string | null,
): Branch | null {
  const scopedBranchIds = resolveScopedBranchIds(user, selectedBranchId);
  const clampedBranchId =
    selectedBranchId && selectedBranchId !== 'all' && scopedBranchIds.includes(selectedBranchId)
      ? selectedBranchId
      : null;

  if (clampedBranchId) {
    const selectedBranch = branches.find((branch) => branch.id === clampedBranchId);
    if (selectedBranch) return selectedBranch;
  }

  return scopedBranchIds.length === 1
    ? (branches.find((branch) => branch.id === scopedBranchIds[0]) ?? null)
    : null;
}
