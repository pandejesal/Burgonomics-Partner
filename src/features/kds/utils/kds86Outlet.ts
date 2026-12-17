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

export interface KdsOutletOption {
  id: string;
  /** Human name when any source knows one; the id is the honest fallback. */
  name: string | null;
}

/**
 * W4-R3-F1: the outlets a makeline can offer as an 86 write target.
 *
 * The board is reachable at `/kds` OUTSIDE the app shell, so the header's
 * BranchSwitcher is not there — this list is the only outlet picker on the
 * screen. It used to be `assignedBranchIds`, so a brand-wide account (whose
 * `branchIds` is empty BY DESIGN) got no picker at all while the drawer refused
 * every toggle and pointed at a selector that did not exist.
 *
 * Sources, in order:
 *  - a scoped operator: their own `assignedBranchIds` (never the directory);
 *  - a brand-wide operator: the branch directory (the same source the admin
 *    ratings page uses, because a global role's `branchIds` is empty), merged
 *    with any outlet the live board is already showing so a directory read that
 *    is still loading cannot hide an outlet with live tickets.
 *
 * Names prefer the directory, then an order row on the board, then the id.
 */
export function kdsOutletOptions(
  assignedBranchIds: readonly string[] | null | undefined,
  directory: ReadonlyArray<{ id?: string; name?: string | null }> | null | undefined,
  role: UserRole | null | undefined,
  orders: ReadonlyArray<{ branchId?: string; branchName?: string }> | null | undefined,
): KdsOutletOption[] {
  const assigned = (Array.isArray(assignedBranchIds) ? assignedBranchIds : [])
    .map((id) => normalizeBranchTargetId(id))
    .filter((id): id is string => id !== null);

  const names = new Map<string, string | null>();
  for (const entry of directory ?? []) {
    const id = normalizeBranchTargetId(entry?.id);
    if (!id) continue;
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    names.set(id, name || null);
  }

  const ids = new Set<string>(assigned);
  if (assigned.length === 0 && isGlobalRole(role ?? undefined)) {
    // Brand-wide: the directory, plus whatever the board is actually showing.
    for (const id of names.keys()) ids.add(id);
    for (const order of orders ?? []) {
      const id = normalizeBranchTargetId(order?.branchId);
      if (id) ids.add(id);
    }
  }

  return [...ids].map((id) => ({
    id,
    name: names.get(id) ?? kds86BranchName(id, orders) ?? null,
  }));
}
