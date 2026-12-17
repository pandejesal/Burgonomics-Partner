import { describe, expect, it, vi } from "vitest";

/**
 * Sync-log mapping honesty: the gateway used to default a missing status
 * to COMPLETED and missing timestamps to `new Date()`, so a partial or
 * legacy row rendered as a fresh success. Missing values stay unknown /
 * null, and the readiness fields written beside COMPLETED rows survive
 * the mapping (and drive the logs page's degraded verdict).
 */
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  getDocs: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
}));
vi.mock("@/config/firebase", () => ({ auth: { currentUser: null }, db: { __fake: true } }));
vi.mock("../src/core/integrations/petpooja/mapper", () => ({
  mapOrderToPetpoojaSaveOrder: vi.fn(),
}));

import { toSyncLogRecord } from "../src/core/integrations/petpooja/httpGateway";
import { isDegradedSyncLog, syncLogDegradedReasons } from "../src/core/integrations/petpooja/types";

describe("toSyncLogRecord fabricates nothing", () => {
  it("keeps a missing status UNKNOWN instead of defaulting to COMPLETED", () => {
    const row = toSyncLogRecord("log_1", { storeId: "str_1", created: 3 });
    expect(row.status).toBe("UNKNOWN");
    expect(row.status).not.toBe("COMPLETED");
  });

  it("keeps missing timestamps null instead of stamping now", () => {
    const row = toSyncLogRecord("log_1", { storeId: "str_1", status: "COMPLETED" });
    expect(row.startedAt).toBeNull();
    expect(row.finishedAt).toBeNull();
  });

  it("preserves present values and tolerates lowercase literals", () => {
    const row = toSyncLogRecord("log_2", {
      storeId: "str_1",
      storeName: "Adajan",
      scope: "full",
      status: "completed",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
      duration: "live",
      version: "live",
      created: 63,
      source: "menuSyncWebhook",
      simulated: false,
    });
    expect(row).toMatchObject({
      status: "COMPLETED",
      scope: "FULL",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
      created: 63,
      simulated: false,
    });
  });

  it("passes PACKAGING_FALLBACK rows through as their own status/scope", () => {
    // Writer's REAL shape (functions branchPricing.ts): the diagnostic lives
    // in `message`, with no `error` field at all.
    const row = toSyncLogRecord("log_3", {
      storeId: "str_1",
      scope: "PACKAGING",
      status: "PACKAGING_FALLBACK",
      message: "packaging charge missing — falling back to default",
      packagingUnderstood: false,
      source: "computePackagingFee",
    });
    expect(row.status).toBe("PACKAGING_FALLBACK");
    expect(row.scope).toBe("PACKAGING");
    expect(row.error).toBe("packaging charge missing — falling back to default");
  });

  it("keeps an explicit error ahead of message on packaging rows", () => {
    const row = toSyncLogRecord("log_3b", {
      storeId: "str_1",
      scope: "PACKAGING",
      status: "PACKAGING_FALLBACK",
      error: "explicit error wins",
      message: "diagnostic message",
    });
    expect(row.error).toBe("explicit error wins");
  });

  it("does not promote a non-packaging row's message into error", () => {
    const row = toSyncLogRecord("log_3c", {
      storeId: "str_1",
      scope: "FULL",
      status: "COMPLETED",
      message: "a benign note",
    });
    expect(row.error).toBeNull();
  });

  it("maps the readiness fields written beside COMPLETED rows", () => {
    const row = toSyncLogRecord("log_4", {
      storeId: "str_1",
      scope: "FULL",
      status: "COMPLETED",
      catalogueReady: false,
      availabilityWarning: "NO_ITEMS_IN_STOCK",
      prunedCount: 0,
      skippedPruneReason: "feed_below_threshold",
      partialWrite: true,
      error: null,
    });
    expect(row.catalogueReady).toBe(false);
    expect(row.availabilityWarning).toBe("NO_ITEMS_IN_STOCK");
    expect(row.prunedCount).toBe(0);
    expect(row.skippedPruneReason).toBe("feed_below_threshold");
    expect(row.partialWrite).toBe(true);
    expect(row.simulated).toBeNull();
  });
});

describe("sync-log degraded verdict", () => {
  it("flags a COMPLETED row with catalogueReady=false as degraded", () => {
    const row = toSyncLogRecord("log_5", {
      storeId: "str_1",
      scope: "FULL",
      status: "COMPLETED",
      catalogueReady: false,
      availabilityWarning: "NO_ITEMS_IN_STOCK",
    });
    expect(isDegradedSyncLog(row)).toBe(true);
    expect(syncLogDegradedReasons(row)).toContain("catalogue_not_ready");
    expect(syncLogDegradedReasons(row)).toContain("availability_warning:NO_ITEMS_IN_STOCK");
  });

  it("flags a prune-refused COMPLETED row as degraded", () => {
    const row = toSyncLogRecord("log_6", {
      storeId: "str_1",
      scope: "FULL",
      status: "COMPLETED",
      catalogueReady: true,
      skippedPruneReason: "prune_failed",
    });
    expect(isDegradedSyncLog(row)).toBe(true);
    expect(syncLogDegradedReasons(row)).toContain("prune_skipped:prune_failed");
  });

  it("does not flag a clean COMPLETED row or a legacy row without readiness fields", () => {
    const clean = toSyncLogRecord("log_7", {
      storeId: "str_1",
      scope: "FULL",
      status: "COMPLETED",
      catalogueReady: true,
      availabilityWarning: null,
      skippedPruneReason: null,
      error: null,
    });
    expect(isDegradedSyncLog(clean)).toBe(false);

    const legacy = toSyncLogRecord("log_8", {
      storeId: "str_1",
      scope: "FULL",
      status: "COMPLETED",
    });
    expect(isDegradedSyncLog(legacy)).toBe(false);
    expect(syncLogDegradedReasons(legacy)).toEqual([]);
  });

  it("honours a stored degradedReasons array from newer writers", () => {
    const row = toSyncLogRecord("log_9", {
      storeId: "str_1",
      scope: "FULL",
      status: "COMPLETED",
      syncState: "degraded",
      degradedReasons: ["catalogue_not_ready"],
    });
    expect(isDegradedSyncLog(row)).toBe(true);
  });
});
