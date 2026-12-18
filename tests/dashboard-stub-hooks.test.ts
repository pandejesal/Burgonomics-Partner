import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";

/**
 * W8-R3-F6 — `useAuditLogs` polled every 30s with a queryFn that returned a
 * constant empty page, `useQueueStats` was an unused constant-empty stub, and
 * `RecentActivity` (the only consumer of the audit stub) was never rendered.
 * Polling implies a live source; it measured nothing.
 */
const HOOKS = readFileSync("src/admin/dashboard/hooks/useDashboardData.ts", "utf8");

describe("dashboard hooks contain no stub query that polls", () => {
  it("no longer exports the constant-empty audit/queue hooks", () => {
    expect(HOOKS).not.toMatch(/export function useAuditLogs/);
    expect(HOOKS).not.toMatch(/export function useQueueStats/);
  });

  it("has no queryFn returning an empty constant under a refetchInterval", () => {
    // The stub shape was `queryFn: async () => []` next to refetchInterval.
    expect(HOOKS).not.toMatch(/queryFn:\s*async\s*\(\)\s*=>\s*\[\s*\]/);
    expect(HOOKS).not.toMatch(/results:\s*\[\s*\]\s*,\s*total:\s*0/);
  });

  it("removed the unrendered RecentActivity widget", () => {
    expect(
      existsSync("src/admin/dashboard/components/widgets/RecentActivity.tsx"),
    ).toBe(false);
  });
});
