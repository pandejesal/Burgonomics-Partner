/**
 * A recalled ticket returns to pending with an id the makeline has seen before.
 *
 * The seen-set deliberately never forgets a pending id, so a recall was not an
 * "arrival" and no cue fired; the acknowledge latch only releases when the
 * pending count RISES, so the board could sit silent indefinitely with the
 * recalled ticket on it. `selectReturnedPendingIds` is the missing signal.
 */
import { describe, expect, it } from "vitest";
import { selectReturnedPendingIds } from "./useKDSRealtimeStream";

describe("selectReturnedPendingIds", () => {
  it("detects a ticket that came BACK to pending after being bumped away", () => {
    const seen = new Set(["ord_a", "ord_b"]);
    const previousPending = new Set(["ord_b"]); // ord_a was preparing on the last tick
    expect(selectReturnedPendingIds(["ord_a", "ord_b"], previousPending, seen)).toEqual(["ord_a"]);
  });

  it("does not treat a brand-new ticket as a recall", () => {
    const seen = new Set(["ord_a"]);
    expect(selectReturnedPendingIds(["ord_a", "ord_new"], new Set(["ord_a"]), seen)).toEqual([]);
  });

  it("does not fire for a ticket that was already pending on the previous tick", () => {
    const seen = new Set(["ord_a"]);
    expect(selectReturnedPendingIds(["ord_a"], new Set(["ord_a"]), seen)).toEqual([]);
  });

  it("ignores ids that were never seen (a first snapshot)", () => {
    expect(selectReturnedPendingIds(["ord_x"], new Set(), new Set())).toEqual([]);
  });
});
