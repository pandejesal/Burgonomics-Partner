import { describe, expect, it } from "vitest";
import { classifyBumpFailure } from "./bumpFailure";

/**
 * The KDS bump must queue only when the outcome is UNKNOWN. A 4xx means the
 * server refused (do not replay, show the error); everything else may have
 * been applied, so a replay with `expectedStatus` is the safe recovery.
 */
describe("classifyBumpFailure", () => {
  it("treats a 4xx refusal as rejected (never queued)", () => {
    expect(classifyBumpFailure({ status: 409, message: "stale" }, true)).toBe("rejected");
    expect(classifyBumpFailure({ status: 403, message: "forbidden" }, true)).toBe("rejected");
    expect(classifyBumpFailure({ status: 400, message: "Firestore rejected this" }, true)).toBe(
      "rejected",
    );
  });

  it("treats transport loss, timeouts, 5xx and offline as an unknown outcome", () => {
    expect(classifyBumpFailure(new TypeError("Failed to fetch"), true)).toBe("unknown");
    expect(
      classifyBumpFailure(
        new Error("Request timed out - no changes were confirmed. Retry safely."),
        true,
      ),
    ).toBe("unknown");
    expect(classifyBumpFailure({ status: 503, message: "Firestore unavailable" }, true)).toBe(
      "unknown",
    );
    const abort = new Error("aborted");
    abort.name = "AbortError";
    expect(classifyBumpFailure(abort, true)).toBe("unknown");
    expect(classifyBumpFailure({ status: 500 }, false)).toBe("unknown");
  });

  it("does not queue an unrelated application error", () => {
    expect(classifyBumpFailure(new Error("Invalid order id"), true)).toBe("rejected");
  });
});
