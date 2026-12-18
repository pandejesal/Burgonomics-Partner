import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  getDocs: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
}));

import { toWebhookRecord } from "../src/core/integrations/petpooja/httpGateway";

/**
 * W8-R3-F4 — a stored webhook row with no `createdAt` used to be stamped with
 * the CLIENT clock and a missing duration became "0ms". Both claims are
 * unmeasured, so the mapper returns null and the console says "not recorded".
 */
describe("toWebhookRecord never fabricates timestamp or duration", () => {
  it("returns null for a missing timestamp and duration", () => {
    const row = toWebhookRecord("wh_1", {
      storeName: "Burgonomics Indiranagar",
      storeId: "branch_1",
      type: "order.update",
      status: "success",
      payload: { id: "x" },
    });
    expect(row.timestamp).toBeNull();
    expect(row.executionTimeMs).toBeNull();
  });

  it("keeps a real Firestore Timestamp and a finite duration", () => {
    const at = new Date("2026-12-16T10:00:00.000Z");
    const row = toWebhookRecord("wh_2", {
      createdAt: { toDate: () => at },
      executionTimeMs: 42,
      storeName: "Burgonomics Indiranagar",
      storeId: "branch_1",
      type: "order.update",
      status: "success",
      payload: {},
    });
    expect(row.timestamp).toBe(at);
    expect(row.executionTimeMs).toBe(42);
  });

  it("does not coerce an invalid or non-numeric duration to 0", () => {
    expect(toWebhookRecord("wh_3", { executionTimeMs: "fast" }).executionTimeMs).toBeNull();
    expect(
      toWebhookRecord("wh_4", { executionTimeMs: Number.NaN }).executionTimeMs,
    ).toBeNull();
  });

  it("does not accept an invalid Date object from a broken toDate()", () => {
    const row = toWebhookRecord("wh_5", { createdAt: { toDate: () => new Date("nope") } });
    expect(row.timestamp).toBeNull();
  });
});
