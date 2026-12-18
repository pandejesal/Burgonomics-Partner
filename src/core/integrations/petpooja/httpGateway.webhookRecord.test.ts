import { describe, expect, it, vi } from "vitest";

/**
 * W10-R3-F6 / F5 — `toWebhookRecord` mapping.
 *
 * The mapper used to default a missing `status` to "success" and a missing
 * `type` to "event", so an unrecorded delivery rendered as a green success. It
 * also only understood the legacy `petpooja_webhook_logs` shape; the server's
 * real audit rows (`pos_webhook_audits`) carry `endpoint` / `outcome` /
 * `receivedAt`.
 */
vi.mock("@/config/firebase", () => ({ auth: {}, db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})),
  getDocs: vi.fn(async () => ({ docs: [] })),
  onSnapshot: vi.fn(() => () => undefined),
  orderBy: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
}));
vi.mock("./mapper", () => ({ mapOrderToPetpoojaSaveOrder: vi.fn() }));

import { toWebhookRecord } from "./httpGateway";

describe("toWebhookRecord — no fabricated status/type/timestamp", () => {
  it("models a missing status and type as unknown", () => {
    const record = toWebhookRecord("doc1", {});
    expect(record.status).toBe("unknown");
    expect(record.type).toBe("unknown");
    expect(record.timestamp).toBeNull();
    expect(record.executionTimeMs).toBeNull();
  });

  it("maps the server audit shape (endpoint/outcome/receivedAt)", () => {
    const receivedAt = { toDate: () => new Date("2026-12-18T05:00:00.000Z") };
    const record = toWebhookRecord("audit1", {
      source: "petpooja",
      endpoint: "/petpooja/webhook",
      outcome: "parked",
      restId: "31z58ciw0h",
      receivedAt,
    });
    expect(record.type).toBe("/petpooja/webhook");
    expect(record.status).toBe("parked");
    expect(record.timestamp?.toISOString()).toBe("2026-12-18T05:00:00.000Z");
  });

  it("keeps an explicitly recorded status and legacy type", () => {
    const record = toWebhookRecord("doc2", {
      type: "order_status",
      status: "IGNORED",
      createdAt: { toDate: () => new Date("2026-12-18T04:00:00.000Z") },
      executionTimeMs: 0,
    });
    expect(record.type).toBe("order_status");
    expect(record.status).toBe("IGNORED");
    expect(record.executionTimeMs).toBe(0);
  });

  it("W11-R3-F7: accepts ISO strings, {seconds} and epoch millis", () => {
    const expected = new Date(1_766_030_400_000).toISOString();
    expect(
      toWebhookRecord("iso", { createdAt: "2026-12-18T04:00:00.000Z" }).timestamp?.toISOString(),
    ).toBe("2026-12-18T04:00:00.000Z");
    expect(
      toWebhookRecord("seconds", { createdAt: { seconds: 1_766_030_400 } }).timestamp?.toISOString(),
    ).toBe(expected);
    expect(
      toWebhookRecord("millis", { createdAt: 1_766_030_400_000 }).timestamp?.toISOString(),
    ).toBe(expected);
    expect(
      toWebhookRecord("received", { receivedAt: "2026-12-18T05:00:00.000Z" }).timestamp?.toISOString(),
    ).toBe("2026-12-18T05:00:00.000Z");
  });

  it("W11-R3-F7: a throwing or invalid toDate yields null instead of rejecting", () => {
    const throwing = toWebhookRecord("bad", {
      createdAt: {
        toDate: () => {
          throw new Error("boom");
        },
      },
    });
    expect(throwing.timestamp).toBeNull();

    // An unusable createdAt still falls back to a readable receivedAt.
    const fallback = toWebhookRecord("fallback", {
      createdAt: { toDate: () => new Date(Number.NaN) },
      receivedAt: { seconds: 1_766_030_400 },
    });
    expect(fallback.timestamp?.toISOString()).toBe(new Date(1_766_030_400_000).toISOString());
  });
});
