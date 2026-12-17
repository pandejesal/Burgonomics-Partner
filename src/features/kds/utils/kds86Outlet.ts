/**
 * A7 #5: which outlet the KDS 86 drawer may write to.
 *
 * These live in their own module with no component/hook imports so the page can
 * resolve the outlet without pulling the drawer's menu hook (and, in tests, the
 * whole Firestore graph behind it).
 */
import { isGlobalRole, normalizeBranchTargetId } from '@/utils/branchScope';
import type { UserRole } from '@/types';

/**
 * The makeline can show every outlet a scoped user owns. A write needs EXACTLY
 * one authorised branch, so:
 *   - `'all'`/blank is the aggregate view and is treated as no selection;
 *   - an explicit outlet selection wins only when the caller's registry
 *     contains it (a forged/foreign stored id must never become a target);
 *   - a user assigned to a single outlet is unambiguous;
 *   - an empty registry is brand-wide ONLY for a global role (brand_owner /
 *     developer / support / regional_manager). A scoped operator with no
 *     assigned branch (a branch profile whose scope failed to load) must
 *     receive `null` — the old empty-registry branch let them write to any
 *     selected outlet;
 *   - anything else (two or more outlets, or a scoped role with none) returns
 *     `null` — callers must refuse instead of writing to branchIds[0] or to
 *     the aggregate sentinel.
 */
export function resolveKds86BranchId(
  selectedBranchId: string | null | undefined,
  assignedBranchIds: readonly string[] | null | undefined,
  role?: UserRole | null,
): string | null {
  const selected = normalizeBranchTargetId(selectedBranchId);
  const assigned = Array.isArray(assignedBranchIds)
    ? [
        ...new Set(
          assignedBranchIds
            .map((id) => normalizeBranchTargetId(id))
            .filter((id): id is string => id !== null),
        ),
      ]
    : [];
  if (selected) {
    // Empty registry = brand-wide operator ONLY when the role is global.
    if (assigned.length === 0) return isGlobalRole(role ?? undefined) ? selected : null;
    if (assigned.includes(selected)) return selected;
    // Forged/foreign id: fall back only to an unambiguous own outlet.
    return assigned.length === 1 ? assigned[0] : null;
  }
  return assigned.length === 1 ? assigned[0] : null;
}

/** The outlet name to stamp on the drawer, if the board knows it. */
export function kds86BranchName(
  branchId: string | null,
  orders: ReadonlyArray<{ branchId?: string; branchName?: string }> | null | undefined,
): string | null {
  if (!branchId) return null;
  const hit = (orders ?? []).find((o) => o.branchId === branchId && o.branchName);
  return hit?.branchName ? String(hit.branchName) : null;
}
