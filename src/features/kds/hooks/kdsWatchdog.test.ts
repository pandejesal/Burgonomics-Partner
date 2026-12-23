/**
 * KDS snapshot-age watchdog (audit D12) and the activeOrders memo deps (D13).
 *
 * The watchdog used to bump `listenerEpoch`, which does nothing on a REGIONAL
 * makeline (its data comes from `useOrders`, with no scoped listener to
 * restart), so a silently stalled regional feed was never resubscribed. It now
 * runs the same `refresh()` recovery as the Retry button, throttled to one
 * forced refresh per watchdog window so a dead feed cannot re-subscribe on every
 * 15s tick.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { KDS_SNAPSHOT_WATCHDOG_MS, shouldForceKdsRefresh } from "./useKDSRealtimeStream";

const WINDOW = KDS_SNAPSHOT_WATCHDOG_MS;

describe("shouldForceKdsRefresh", () => {
  it("does nothing while the on-screen data is inside the watchdog window", () => {
    expect(shouldForceKdsRefresh(100_000, 100_000 - WINDOW / 2, 0)).toBe(false);
  });

  it("forces a refresh once the data is older than the window", () => {
    expect(shouldForceKdsRefresh(100_000, 100_000 - WINDOW - 1000, 0)).toBe(true);
  });

  it("throttles a dead feed to one forced refresh per window", () => {
    const now = 100_000;
    const staleSince = now - WINDOW - 1000;
    expect(shouldForceKdsRefresh(now, staleSince, now - 10_000)).toBe(false);
    expect(shouldForceKdsRefresh(now, staleSince, now - WINDOW - 1000)).toBe(true);
  });
});

describe("watchdog and memo wiring (source pins)", () => {
  const source = readFileSync(
    resolve(process.cwd(), "src/features/kds/hooks/useKDSRealtimeStream.ts"),
    "utf8",
  );

  it("the watchdog restarts the same recovery the Retry button uses", () => {
    // A regional feed has no scoped listener: the epoch bump alone was a no-op.
    expect(source).toMatch(/lastWatchdogAttemptRef\.current = nowMs;[\s\S]*?refresh\(\);/);
  });

  it("activeOrders lists effectiveSelectedBranchId as a dependency", () => {
    // The filter reads it; omitting it kept the board on the old clamped
    // selection after a registry/branch-scope change.
    expect(source).toContain(
      "[displayedOrders, selectedBranchId, effectiveSelectedBranchId],",
    );
  });
});
