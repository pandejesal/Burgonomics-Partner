import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * W8-R3-F13 — two controls called the same `flushCache()` with different
 * claims: one said it invalidated THIS store's menu cache, the other claimed to
 * delete "token mappings and metrics". `flushCache()` clears the whole gateway
 * GET cache and stores no tokens or metrics. One control remains, and its copy
 * says exactly that.
 */
const SOURCE = readFileSync(
  "src/admin/pages/petpooja/PetpoojaStoresPage.tsx",
  "utf8",
);

describe("gateway cache flush copy matches what flushCache does", () => {
  it("has a single flush control", () => {
    expect(SOURCE.match(/petpoojaGateway\.flushCache\(\)/g) ?? []).toHaveLength(1);
    expect(SOURCE).not.toContain("Purge Gateway Cache State");
  });

  it("does not claim token mappings or metrics are deleted", () => {
    expect(SOURCE).not.toMatch(/token mappings and metrics/i);
    expect(SOURCE).not.toContain("Invalidate Menu Cache");
  });

  it("states that the flush covers ALL cached gateway GET reads", () => {
    expect(SOURCE).toMatch(/clears all cached gateway GET responses/i);
    expect(SOURCE).toContain("not scoped to this store");
    expect(SOURCE).toContain("does not touch stored tokens or metrics");
  });
});
