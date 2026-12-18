import type { UserRole } from "@/types";

/**
 * How a `support_tickets/{id}/staff_notes` list read must be constrained.
 *
 * W10-R5-F1: the subcollection rules are document-scoped — a `branch_owner`
 * arm is the owner-only `ownsBranchAsOwner(resource.data.branchId)` (never the
 * staff-inclusive `ownsBranch`) and a `regional_manager` arm is
 * `regionalOrderRead(resource.data.branchId)`. Rules are not filters, so an
 * unfiltered `getDocs(collection(...))` is DENIED for those roles; the note
 * query must carry the same `branchId` predicate the rules evaluate.
 *
 *   brand     — brand_owner / developer / support read the whole estate (the
 *               rules grant them an unconditional arm), so no constraint.
 *   scoped    — read only the caller's own branches, in `in`-chunks.
 *   none      — no readable arm exists (branch_staff, unknown roles, signed-out
 *               sessions): issue NO query, so a denial is not mistaken for an
 *               empty thread.
 */
export type StaffNotesReadMode = "brand" | "scoped" | "none";

export interface StaffNotesReadPlan {
  mode: StaffNotesReadMode;
  /** Branch ids the query must be constrained to (only when mode === "scoped"). */
  branchIds: string[];
}

export function planStaffNotesRead(
  role: UserRole | undefined,
  branchIds: readonly string[],
): StaffNotesReadPlan {
  if (role === "brand_owner" || role === "developer" || role === "support") {
    return { mode: "brand", branchIds: [] };
  }
  if (role === "branch_owner" || role === "regional_manager") {
    const usable = [...new Set(branchIds.filter((id) => typeof id === "string" && id.trim() === id && id.length > 0))];
    return usable.length > 0 ? { mode: "scoped", branchIds: usable } : { mode: "none", branchIds: [] };
  }
  return { mode: "none", branchIds: [] };
}
