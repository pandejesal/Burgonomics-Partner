import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * E10 (session 20261129, partner-logic verification, Medium): a failed
 * `petpooja_sync_logs` read must not look like an empty ledger.
 *
 * `getSyncLogs` caught every Firestore error, logged a warning and returned
 * `[]`. The page consumed only `data`, so a denied or failed read rendered
 * "No sync logs recorded yet" - telling an operator that no sync had ever run
 * while an outage was in progress, and hiding a missing permission.
 */

const firestoreMock = vi.hoisted(() => ({
  getDocs: vi.fn(),
  collection: vi.fn((...args: unknown[]) => ({ __collection: args })),
  query: vi.fn((...args: unknown[]) => ({ __query: args })),
  orderBy: vi.fn((...args: unknown[]) => ({ __orderBy: args })),
  where: vi.fn((...args: unknown[]) => ({ __where: args })),
  limit: vi.fn((...args: unknown[]) => ({ __limit: args })),
  onSnapshot: vi.fn(),
}));

vi.mock("firebase/firestore", () => firestoreMock);
vi.mock("@/config/firebase", () => ({ auth: { currentUser: null }, db: { __fake: true } }));
vi.mock("../src/core/integrations/petpooja/mapper", () => ({
  mapOrderToPetpoojaSaveOrder: vi.fn(),
}));

import { HttpPetpoojaGateway } from "../src/core/integrations/petpooja/httpGateway";

const gateway = new HttpPetpoojaGateway("https://functions.example.test", async () => "token");

beforeEach(() => {
  firestoreMock.getDocs.mockReset();
});

describe("Petpooja sync logs are honest about a failed read (E10)", () => {
  it("rejects instead of answering an empty ledger", async () => {
    firestoreMock.getDocs.mockRejectedValue(new Error("permission-denied"));

    await expect(gateway.getSyncLogs()).rejects.toThrow(/permission-denied/);
  });

  it("still returns the mapped rows when the read succeeds", async () => {
    firestoreMock.getDocs.mockResolvedValue({
      docs: [
        {
          id: "log_1",
          data: () => ({ storeName: "Adajan", status: "COMPLETED", created: 3, updated: 1 }),
        },
      ],
    });

    const rows = await gateway.getSyncLogs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "log_1", storeName: "Adajan", status: "COMPLETED" });
  });
});

/**
 * Same contract for the webhook ledger: `getWebhookLogs` used to swallow a
 * failed read and answer `[]`, so an outage or a denied permission rendered as
 * "no webhooks received" and an operator had no way to tell those apart.
 */
describe("Petpooja webhook logs are honest about a failed read", () => {
  it("warns, then rejects instead of answering no webhooks", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    firestoreMock.getDocs.mockRejectedValue(new Error("permission-denied"));

    try {
      await expect(gateway.getWebhookLogs()).rejects.toThrow(/permission-denied/);
      // The failure is reported, not silenced: the warning carries the cause.
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("rethrows a non-Error rejection as an Error, never as a bare value", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    firestoreMock.getDocs.mockRejectedValue("offline");

    try {
      await expect(gateway.getWebhookLogs()).rejects.toThrow(/offline/);
    } finally {
      warn.mockRestore();
    }
  });

  it("still maps the rows when the read succeeds", async () => {
    const at = new Date("2026-01-01T00:00:00.000Z");
    firestoreMock.getDocs.mockResolvedValue({
      docs: [
        {
          id: "wh_1",
          data: () => ({
            createdAt: { toDate: () => at },
            storeName: "Adajan",
            storeId: "str_1",
            type: "order",
            status: "success",
            executionTimeMs: 42,
          }),
        },
      ],
    });

    const rows = await gateway.getWebhookLogs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "wh_1",
      storeName: "Adajan",
      storeId: "str_1",
      type: "order",
      status: "success",
      executionTimeMs: 42,
    });
    expect(rows[0].timestamp).toBe(at);
  });
});
