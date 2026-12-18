import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W9-R3-F8 — a failed status probe erased a known sync timestamp.
 *
 * `getStoreStatus` read `lastSyncAt` in the success path but returned
 * `lastSyncTime: "Never"` from the catch, so a store that HAD synced rendered
 * "Never" the moment GET /health failed — conflating "the probe did not
 * answer" with "no sync ever happened". The catch now reuses the same lookup
 * and only `webhookStatus` degrades.
 */
vi.mock("@/config/firebase", () => ({
  db: {},
  auth: { currentUser: { getIdToken: async () => "id-token" } },
}));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  getDocs: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
}));

import { HttpPetpoojaGateway } from "@/core/integrations/petpooja/httpGateway";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    // non-DOM env
  }
});

describe("getStoreStatus keeps the last successful sync on a failed probe", () => {
  it("pushMenu then a failing /health retains the sync timestamp and degrades webhookStatus", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: any, init?: RequestInit) => {
      const href = String(url);
      seen.push(`${init?.method ?? "GET"} ${href}`);
      if (href.includes("/petpooja/syncMenu")) {
        return json({ itemCount: 12, categoriesCount: 3, syncState: "ok" });
      }
      if (href.includes("/health")) throw new Error("network down");
      return json({ status: "healthy" });
    }) as typeof fetch;

    const gateway = new HttpPetpoojaGateway({
      functionsBaseUrl: "https://proxy.test/api",
      fetchImpl,
      outboxKey: "test.outbox.last-sync",
      breakerThreshold: 5,
    });

    const push = await gateway.pushMenu("store_1");
    expect(push.syncState).toBe("ok");

    const status = await gateway.getStoreStatus("store_1");

    const timestamp = status.lastSyncTime;
    expect(timestamp).not.toBe("Never");
    expect(Number.isNaN(Date.parse(timestamp))).toBe(false);
    // Only the webhook lane reports the failed probe.
    expect(status.webhookStatus).toBe("degraded");
    expect(seen.some((line) => line.includes("/health"))).toBe(true);
  });

  it("returns Never only when no push ever succeeded", async () => {
    const fetchImpl = (async (url: any) => {
      if (String(url).includes("/health")) throw new Error("network down");
      return json({});
    }) as typeof fetch;

    const gateway = new HttpPetpoojaGateway({
      functionsBaseUrl: "https://proxy.test/api",
      fetchImpl,
      outboxKey: "test.outbox.last-sync-empty",
      breakerThreshold: 5,
    });

    const status = await gateway.getStoreStatus("store_2");

    expect(status.lastSyncTime).toBe("Never");
    expect(status.webhookStatus).toBe("degraded");
  });
});
