import { describe, expect, it } from "vitest";
import { environmentBadge } from "./environmentBadge";

/**
 * W10-R3-F10 — the Control Room header printed a hardcoded "PROD-A" badge on
 * every build. The badge is now derived from the build configuration; this pins
 * the mapping so a static label cannot creep back.
 */
describe("environmentBadge", () => {
  it("shows PROD only for a production bundle built in production mode", () => {
    expect(environmentBadge("production", true)).toBe("PROD");
  });

  it("does not claim production for a dev-mode build even with a production env name", () => {
    expect(environmentBadge("production", false)).toBe("DEV");
  });

  it("labels staging and development honestly", () => {
    expect(environmentBadge("staging", true)).toBe("STAGING");
    expect(environmentBadge("development", false)).toBe("DEV");
  });
});
