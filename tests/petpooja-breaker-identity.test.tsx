// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W6-R3-F1 — the health matrix rendered the gateway's INTERNAL breaker map
 * keys (`menu:<branchId>`, `push:<restID>`, `global`) as storeName/restId, then
 * handed `cb.storeId` back to `tripBreaker`, which re-prefixed it. Pressing
 * "Emergency Trip" therefore opened `menu:menu:<id>` — a breaker no call path
 * consults — while toasting success. This pins the real identity contract:
 *
 *  - health exposes the actual `key`, its `kind` and operator labels;
 *  - trip/reset mutate the SAME key `getHealth` reported, with no re-prefix;
 *  - a tripped order-push breaker makes the next pushOrder fail fast;
 *  - the rendered matrix never prints a raw `menu:`/`push:` key;
 *  - a reload reads the same state back from the gateway.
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
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: toastMock }));

const holder = vi.hoisted(() => ({ gateway: null as any }));
vi.mock("@/core/integrations/petpooja", () => ({
  petpoojaGateway: {
    getHealth: () => holder.gateway.getHealth(),
    tripBreaker: (target: string) => holder.gateway.tripBreaker(target),
    resetBreaker: (target: string) => holder.gateway.resetBreaker(target),
    flushCache: () => holder.gateway.flushCache(),
  },
}));

import { HttpPetpoojaGateway } from "../src/core/integrations/petpooja/httpGateway";
import { PetpoojaHealthPage } from "../src/admin/pages/petpooja/PetpoojaHealthPage";

const ORDER = {
  id: "ord_breaker_1",
  customerName: "Aarav Sharma",
  customerPhone: "+91 98765 43210",
  items: [{ id: "item_1", name: "Classic Burger", price: 199, quantity: 1 }],
  pricing: { tax: 10 },
};
const STORE = {
  petpoojaRestId: "rest_1",
  name: "Burgonomics Indiranagar",
  address: "100ft Road, Indiranagar, Bengaluru",
  phone: "+91 80 4123 4567",
};

interface CallLog {
  calls: Array<{ url: string; method: string }>;
}

/** GET /health answers; POST /petpooja/pushOrder fails. */
function flakyFetch(log: CallLog, push: "fail" | "ok"): typeof fetch {
  return (async (url: any, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    log.calls.push({ url: String(url), method });
    if (method === "POST" && String(url).includes("/petpooja/pushOrder")) {
      if (push === "fail") throw new Error("proxy down");
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ status: "healthy" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

function makeGateway(log: CallLog, push: "fail" | "ok", outboxKey: string) {
  return new HttpPetpoojaGateway({
    functionsBaseUrl: "https://proxy.test/api",
    fetchImpl: flakyFetch(log, push),
    outboxKey,
    breakerThreshold: 5,
  });
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

async function renderPage(): Promise<string> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<PetpoojaHealthPage />);
  });
  await act(async () => undefined);
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((button) =>
    (button.textContent ?? "").trim().includes(text),
  ) as HTMLButtonElement | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  holder.gateway = null;
  try {
    localStorage.clear();
  } catch {
    // non-DOM env
  }
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined as unknown as Root;
  container?.remove();
});

describe("breaker identity — gateway contract", () => {
  it("exposes the real push:<restID> key and trips exactly that breaker", async () => {
    const log: CallLog = { calls: [] };
    const gw = makeGateway(log, "fail", "test.outbox.breaker-identity");

    // A real failed push creates the breaker with its restID identity.
    const first = await gw.pushOrder("ord_breaker_1", ORDER as any, STORE as any);
    expect(first.acknowledged).toBe(false);

    const health = await gw.getHealth();
    const pushBreaker = health.circuitBreakers.find((b) => b.kind === "push");
    expect(pushBreaker).toBeDefined();
    expect(pushBreaker!.key).toBe("push:rest_1");
    expect(pushBreaker!.restId).toBe("rest_1");
    // Operator-facing scope label, never the raw map key.
    expect(pushBreaker!.storeName).toBe("Order push — REST rest_1");
    expect(pushBreaker!.storeName).not.toContain("push:");

    // Trip it the way the matrix does: with the key it was given.
    await gw.tripBreaker(pushBreaker!.key);

    // No phantom `menu:push:…` (or `push:push:…`) breaker was minted.
    const after = await gw.getHealth();
    for (const breaker of after.circuitBreakers) {
      expect(breaker.key).not.toContain("menu:push:");
      expect(breaker.key).not.toContain("push:push:");
      expect(breaker.key === "global" || /^(menu|push):[^:]+$/.test(breaker.key)).toBe(true);
    }
    expect(after.circuitBreakers.find((b) => b.key === "push:rest_1")!.state).toBe("open");

    // Reload consistency: a second getHealth still reports the tripped state.
    const reload = await gw.getHealth();
    expect(reload.circuitBreakers.find((b) => b.key === "push:rest_1")!.state).toBe("open");

    // The next push fails fast — it is never sent over the network.
    const postsBefore = log.calls.filter((c) => c.method === "POST").length;
    const second = await gw.pushOrder(
      "ord_breaker_2",
      { ...ORDER, id: "ord_breaker_2" } as any,
      STORE as any,
    );
    expect(second.acknowledged).toBe(false);
    expect(log.calls.filter((c) => c.method === "POST").length).toBe(postsBefore);

    const queued = await gw.getQueues();
    const entry = queued.jobs.find((job) => job.payload.orderId === "ord_breaker_2");
    expect(entry?.errorMessage).toContain("Circuit breaker OPEN for push:rest_1");
  });

  it("resets the same key so the call path reaches the network again", async () => {
    const log: CallLog = { calls: [] };
    const gw = makeGateway(log, "fail", "test.outbox.breaker-reset");
    await gw.pushOrder("ord_reset_1", ORDER as any, STORE as any);

    await gw.tripBreaker("push:rest_1");
    expect((await gw.getHealth()).circuitBreakers.find((b) => b.key === "push:rest_1")!.state).toBe(
      "open",
    );

    await gw.resetBreaker("push:rest_1");
    const reset = await gw.getHealth();
    const breaker = reset.circuitBreakers.find((b) => b.key === "push:rest_1")!;
    expect(breaker.state).toBe("closed");
    expect(breaker.failureCount).toBe(0);

    // A legacy bare store id still resolves to the existing identity keys.
    const log2: CallLog = { calls: [] };
    const gw2 = makeGateway(log2, "fail", "test.outbox.breaker-legacy");
    await gw2.pushOrder("ord_reset_2", ORDER as any, STORE as any);
    await gw2.tripBreaker("rest_1");
    expect((await gw2.getHealth()).circuitBreakers.find((b) => b.key === "push:rest_1")!.state).toBe(
      "open",
    );
  });
});

describe("breaker identity — operator matrix", () => {
  it("renders scope labels and trips the real breaker from the row button", async () => {
    const log: CallLog = { calls: [] };
    const gw = makeGateway(log, "fail", "test.outbox.breaker-ui");
    await gw.pushOrder("ord_ui_1", ORDER as any, STORE as any);
    holder.gateway = gw;

    const text = await renderPage();
    expect(text).toContain("Order push — REST rest_1");
    expect(text).not.toContain("menu:");
    expect(text).not.toContain("push:");

    const trip = buttonByText("Emergency Trip");
    expect(trip, "Emergency Trip button").toBeTruthy();
    await act(async () => {
      trip!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const confirm = buttonByText("Execute State Transition");
    expect(confirm, "confirm button").toBeTruthy();
    await act(async () => {
      confirm!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => undefined);

    const breaker = (await gw.getHealth()).circuitBreakers.find((b) => b.key === "push:rest_1")!;
    expect(breaker.state).toBe("open");
    expect(toastMock.success).toHaveBeenCalledWith(
      expect.stringContaining("Order push — REST rest_1"),
    );
    expect(toastMock.success).not.toHaveBeenCalledWith(expect.stringContaining("push:"));

    // Reload: a fresh mount reads OPEN back from the gateway, not from the
    // optimistic row update.
    await act(async () => root.unmount());
    container.remove();
    const reloaded = await renderPage();
    expect(reloaded).toContain("TRIPPED (Open)");
    expect(reloaded).toContain("Order push — REST rest_1");
    expect(reloaded).not.toContain("push:");
  });

  /**
   * W8-R3-F3 — the trip handler used to write `failureCount: maxFailures` into
   * the row, so an operator trip of a breaker with zero observed failures
   * rendered "5 / 5 timeouts". The handler now re-reads getHealth and renders
   * the measured count.
   */
  it("re-reads the gateway after a manual trip and never invents failures", async () => {
    const log: CallLog = { calls: [] };
    const gw = makeGateway(log, "ok", "test.outbox.breaker-readback");
    // One successful menu sync creates a CLOSED menu breaker with 0 failures.
    await gw.pushMenu("branch_1");
    expect(
      (await gw.getHealth()).circuitBreakers.find((b) => b.key === "menu:branch_1")!.failureCount,
    ).toBe(0);
    holder.gateway = gw;

    await renderPage();
    expect(container.textContent).toContain("0 / 5 timeouts");

    const trip = buttonByText("Emergency Trip");
    expect(trip, "Emergency Trip button").toBeTruthy();
    await act(async () => {
      trip!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      buttonByText("Execute State Transition")!.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    await act(async () => undefined);

    // The gateway state is OPEN but its failure registry is still 0 — a manual
    // trip observes no failures, and the toast reports what was measured.
    const readback = (await gw.getHealth()).circuitBreakers.find(
      (b) => b.key === "menu:branch_1",
    )!;
    expect(readback.state).toBe("open");
    expect(readback.failureCount).toBe(0);
    expect(container.textContent).toContain("TRIPPED (Open)");
    expect(container.textContent).toContain("0 / 5 timeouts");
    expect(container.textContent).not.toContain("5 / 5 timeouts");
    expect(toastMock.success).toHaveBeenCalledWith(
      expect.stringContaining("measured 0 of 5 timeouts"),
    );
  });
});

/**
 * W8-R3-F2 — `getStoreStatus` read only the menu breaker (minting it on read),
 * hardcoded `retryCount: 0` and reported the GLOBAL outbox depth as that
 * store's queue state. It now derives both real identities and scopes counts.
 */
describe("store status measures both breakers and scoped outbox depth", () => {
  const STORE_ROWS = [
    {
      id: "store_1",
      partnerBranchId: "branch_1",
      name: "Burgonomics Indiranagar",
      addressLine1: "100ft Road",
      city: "Bengaluru",
      lat: 12.97,
      lng: 77.64,
      petpoojaRestId: "rest_1",
    },
  ];

  function statusFetch(log: CallLog): typeof fetch {
    return (async (url: any, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      log.calls.push({ url: String(url), method });
      if (method === "POST" && String(url).includes("/petpooja/pushOrder")) {
        throw new Error("proxy down");
      }
      if (String(url).includes("/admin/stores")) {
        return new Response(JSON.stringify({ stores: STORE_ROWS }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ status: "healthy" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
  }

  it("reports an open push:<restId> breaker and the outlet's queued KOT count", async () => {
    const log: CallLog = { calls: [] };
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: "https://proxy.test/api",
      fetchImpl: statusFetch(log),
      outboxKey: "test.outbox.store-status",
      breakerThreshold: 5,
    });

    // Learn the storefront -> branch/restId mapping the way the page does.
    await gw.getStores();
    // A failed push creates push:rest_1 and queues one KOT.
    await gw.pushOrder("ord_status_1", ORDER as any, STORE as any);
    // Five consecutive failures (the threshold) open it naturally.
    for (let i = 2; i <= 5; i += 1) {
      await gw.pushOrder(`ord_status_${i}`, { ...ORDER, id: `ord_status_${i}` } as any, STORE as any);
    }
    // A second outlet's queued order must NOT be counted for store_1.
    await gw.pushOrder(
      "ord_status_other",
      { ...ORDER, id: "ord_status_other" } as any,
      { ...STORE, petpoojaRestId: "rest_9" } as any,
    );

    const status = await gw.getStoreStatus("store_1");
    expect(status.circuitBreaker).toBe("open");
    expect(status.retryCount).toBe(5);
    expect(status.queueState).toBe("waiting");

    // The read itself must not mint a breaker for a store that has none.
    const fresh = new HttpPetpoojaGateway({
      functionsBaseUrl: "https://proxy.test/api",
      fetchImpl: statusFetch({ calls: [] }),
      outboxKey: "test.outbox.store-status-fresh",
      breakerThreshold: 5,
    });
    await fresh.getStores();
    const cold = await fresh.getStoreStatus("store_1");
    expect(cold.circuitBreaker).toBe("closed");
    expect(cold.retryCount).toBe(0);
    expect(cold.queueState).toBe("idle");
    const minted = (await fresh.getHealth()).circuitBreakers.filter((b) => b.kind === "menu");
    expect(minted).toEqual([]);
  });
});
