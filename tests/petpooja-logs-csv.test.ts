import { describe, expect, it, vi } from "vitest";

vi.mock("@/core/integrations/petpooja", () => ({
  petpoojaGateway: { getStores: vi.fn(async () => []), getSyncLogs: vi.fn(async () => []) },
  isDegradedSyncLog: () => false,
  syncLogDegradedReasons: () => [],
}));

import { buildSyncLogsCsv } from "../src/admin/pages/petpooja/PetpoojaLogsPage";
import type { SyncLogRecord } from "../src/core/integrations/petpooja/types";

const baseLog: SyncLogRecord = {
  id: "log_1",
  storeName: "=cmd|' /C calc'!A0",
  storeId: "branch_1",
  scope: "FULL",
  status: "COMPLETED",
  version: "live",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:01:00.000Z",
  duration: "1.0s",
  created: 3,
  updated: 2,
  deleted: 0,
  conflicts: 0,
  error: 'boom, "quoted"\nsecond line',
  simulated: null,
  source: "menuSyncWebhook",
};

describe("buildSyncLogsCsv", () => {
  it("escapes every field (quotes, commas, newlines survive round-trip columns)", () => {
    const csv = buildSyncLogsCsv([
      { ...baseLog, storeName: 'Store, "quoted" name' },
    ]);
    const dataLine = csv.split("\r\n")[1];
    // Quoted store name with doubled quotes stays ONE field.
    expect(dataLine).toContain('"Store, ""quoted"" name"');
    expect(dataLine).toContain('"boom, ""quoted""\nsecond line"');
  });

  it("neutralizes spreadsheet formula injection in string fields", () => {
    const csv = buildSyncLogsCsv([baseLog]);
    const dataLine = csv.split("\r\n")[1];
    expect(dataLine).toContain("\"'=cmd|");
    expect(dataLine).not.toContain(",=cmd");
  });

  it("starts with a UTF-8 BOM and a header row", () => {
    const csv = buildSyncLogsCsv([]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"ID"');
    expect(csv).toContain('"Simulated"');
  });
});
