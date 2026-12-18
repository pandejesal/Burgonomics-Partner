import { describe, expect, it } from "vitest";
import { planStaffNotesRead } from "./ticketNotesScope";

/**
 * W10-R5-F1 — `support_tickets/{id}/staff_notes` rules are document-scoped:
 * branch_owner reads need the owner-only `ownsBranchAsOwner(resource.data.branchId)`
 * (not staff-inclusive `ownsBranch`) and regional_manager reads need
 * `regionalOrderRead(resource.data.branchId)`. Rules are not filters, so the
 * list query must carry the branch predicate.
 */
describe("planStaffNotesRead", () => {
  it("keeps brand roles unfiltered (the rules grant them the whole estate)", () => {
    expect(planStaffNotesRead("brand_owner", [])).toEqual({ mode: "brand", branchIds: [] });
    expect(planStaffNotesRead("developer", ["b1"])).toEqual({ mode: "brand", branchIds: [] });
    expect(planStaffNotesRead("support", [])).toEqual({ mode: "brand", branchIds: [] });
  });

  it("scopes a branch_owner to its own branches", () => {
    expect(planStaffNotesRead("branch_owner", ["b1", "b2"])).toEqual({
      mode: "scoped",
      branchIds: ["b1", "b2"],
    });
  });

  it("scopes a regional_manager to its registry-resolved branches", () => {
    expect(planStaffNotesRead("regional_manager", ["blr", "hyd"])).toEqual({
      mode: "scoped",
      branchIds: ["blr", "hyd"],
    });
  });

  it("fails closed with no assignment", () => {
    expect(planStaffNotesRead("branch_owner", [])).toEqual({ mode: "none", branchIds: [] });
    expect(planStaffNotesRead("regional_manager", [])).toEqual({ mode: "none", branchIds: [] });
  });

  it("issues no query for roles with no readable arm", () => {
    expect(planStaffNotesRead("branch_staff", ["b1"])).toEqual({ mode: "none", branchIds: [] });
    expect(planStaffNotesRead(undefined, ["b1"])).toEqual({ mode: "none", branchIds: [] });
  });

  it("drops blank/whitespace ids and de-duplicates", () => {
    expect(planStaffNotesRead("branch_owner", ["b1", "b1", "", "  "])).toEqual({
      mode: "scoped",
      branchIds: ["b1"],
    });
  });
});
