// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W7-R3-F2 / W7-R3-F3 — the Petpooja stores page controls must act on the
 * outlet the operator selected, through the identities the gateway really uses:
 *
 *  • "Reconnect Store" called `resetBreaker(store.id)` with the STOREFRONT id,
 *    which never reached the order-push breaker keyed `push:<restId>`; the row
 *    was then optimistically written "closed" and success toasted. It now
 *    resolves the outlet's real breaker keys, re-reads health, and shows what
 *    the gateway reports.
 *  • "Replay Webhook" ignored its id and replayed EVERY outlet's queued KOTs.
 *    It is now scoped to the selected store's Petpooja REST id.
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
    getStores: () => holder.gateway.getStores(),
    getStoreStatus: (storeId: string) => holder.gateway.getStoreStatus(storeId),
    resetStoreBreakers: (store: any) => holder.gateway.resetStoreBreakers(store),
    getHealth: () => holder.gateway.getHealth(),
    replayWebhook: (id: string, scope?: any) => holder.gateway.replayWebhook(id, scope),
  },
}));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "u1", role: "brand_owner" } }),
}));

import { HttpPetpoojaGateway } from "../src/core/integrations/petpooja/httpGateway";
import { PetpoojaStoresPage } from "../src/admin/pages/petpooja/PetpoojaStoresPage";

const OUTBOX_KEY = "test.outbox.stores-scope";

const STORE_ROWS = [
  {
    id: "store_1",
    partnerBranchId: "branch_1",
    name: "Burgonomics Surat Adajan",
    addressLine1: "Shop 4",
    city: "Surat",
    area: "Adajan",
    lat: 21.1,
    lng: 72.8,
    petpoojaRestId: "rest_1",
  },
  {
    id: "store_2",
    partnerBranchId: "branch_2",
    name: "Burgonomics Surat Vesu",
    addressLine1: "Shop 9",
    city: "Surat",
    area: "Vesu",
    lat: 21.2,
    lng: 72.7,
    petpoojaRestId: "rest_2",
  },
];

const ORDER = {
  id: "ord_1",
  customerName: "Aarav Sharma",
  customerPhone: "+91 98765 43210",
  items: [{ id: "item_1", name: "Classic Burger", price: 199, quantity: 1 }],
  pricing: { tax: 10 },
};
const ORDER_2 = { ...ORDER, id: "ord_2" };

const STORE_1 = {
  petpoojaRestId: "rest_1",
  name: "Burgonomics Surat Adajan",
  address: "Shop 4, Adajan, Surat",
  phone: "+91 80 4123 4567",
};
const STORE_2 = { ...STORE_1, petpoojaRestId: "rest_2", name: "Burgonomics Surat Vesu" };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

interface PushMode {
  mode: "fail" | "ok";
}

const log = { posts: [] as string[], gets: 0 };

function makeFetch(pushMode: PushMode): typeof fetch {
  return (async (url: any, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const href = String(url);
    if (method === "POST" && href.includes("/petpooja/pushOrder")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      log.posts.push(String(body?.orderId ?? ""));
      if (pushMode.mode === "fail") throw new Error("proxy down");
      return json({ success: true });
    }
    log.gets += 1;
    if (href.includes("/admin/stores")) return json({ stores: STORE_ROWS });
    return json({ status: "healthy" });
  }) as typeof fetch;
}

function makeGateway(pushMode: PushMode, outboxKey: string) {
  return new HttpPetpoojaGateway({
    functionsBaseUrl: "https://proxy.test/api",
    fetchImpl: makeFetch(pushMode),
    outboxKey,
    breakerThreshold: 5,
  });
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

const tick = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

async function mountPage(): Promise<string> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<PetpoojaStoresPage />);
  });
  await tick();
  await tick();
  return text();
}

const text = () => (container.textContent ?? "").replace(/\s+/g, " ");

function buttonByText(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) =>
    (button.textContent ?? "").includes(label),
  );
  expect(found, `button containing "${label}"`).toBeTruthy();
  return found as HTMLButtonElement;
}

async function runConfirmedOperation(label: string) {
  await act(async () => {
    buttonByText(label).click();
  });
  await tick();
  await act(async () => {
    buttonByText("Execute Command").click();
  });
  await tick();
  await tick();
}

const successMessages = () => toastMock.success.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  holder.gateway = null;
  log.posts = [];
  log.gets = 0;
  vi.clearAllMocks();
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

describe("W7-R3-F2 — Reconnect Store targets the outlet's real breakers", () => {
  it("closes push:<restId> and menu:<branchId> from the readback, so the next push reaches the network", async () => {
    const pushMode: PushMode = { mode: "fail" };
    const gw = makeGateway(pushMode, "test.outbox.reconnect");
    holder.gateway = gw;

    // A real failed push creates `push:rest_1`; open both of this outlet's paths.
    expect((await gw.pushOrder("ord_1", ORDER as any, STORE_1 as any)).acknowledged).toBe(false);
    await gw.tripBreaker("push:rest_1");
    await gw.tripBreaker("menu:branch_1");
    expect(
      (await gw.getHealth()).circuitBreakers.find((b) => b.key === "push:rest_1")!.state,
    ).toBe("open");

    const rendered = await mountPage();
    // The card reads the outlet's degraded state before the reconnect.
    expect(rendered).toContain("CB: open");

    await runConfirmedOperation("Reconnect Store");

    const breaker = (await gw.getHealth()).circuitBreakers.find((b) => b.key === "push:rest_1")!;
    expect(breaker.state).toBe("closed");
    expect(breaker.failureCount).toBe(0);
    // The row was re-read from the gateway, not written optimistically.
    expect(text()).toContain("CB: closed");
    expect(successMessages().some((message) => message.includes("Gateway readback: breaker closed"))).toBe(
      true,
    );

    // The order-push call path reaches the network again and is acknowledged.
    pushMode.mode = "ok";
    const postsBefore = log.posts.length;
    const pushed = await gw.pushOrder("ord_2", ORDER_2 as any, STORE_1 as any);
    expect(pushed.acknowledged).toBe(true);
    expect(log.posts.length).toBe(postsBefore + 1);
    expect(log.posts).toContain("ord_2");
  });
});

describe("W7-R3-F3 — store-scoped replay leaves other outlets queued", () => {
  it("replays only rest_1's queued KOT and keeps rest_2 queued", async () => {
    const pushMode: PushMode = { mode: "fail" };
    const gw = makeGateway(pushMode, "test.outbox.replay-scope");
    holder.gateway = gw;

    await gw.pushOrder("ord_1", ORDER as any, STORE_1 as any);
    await gw.pushOrder("ord_2", ORDER_2 as any, STORE_2 as any);
    expect((await gw.getQueues()).jobs.map((job) => job.payload.orderId)).toEqual([
      "ord_1",
      "ord_2",
    ]);

    await mountPage();
    pushMode.mode = "ok";
    const postsBefore = log.posts.length;

    await runConfirmedOperation("Replay Store Queue");

    // Exactly one POST — the selected outlet's KOT — reached the proxy.
    expect(log.posts.slice(postsBefore)).toEqual(["ord_1"]);
    const remaining = (await gw.getQueues()).jobs.map((job) => job.payload.orderId);
    expect(remaining).toEqual(["ord_2"]);
    expect(
      successMessages().some(
        (message) =>
          message.includes("REST rest_1") && message.includes("left untouched"),
      ),
    ).toBe(true);
  });
});
