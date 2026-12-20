// @vitest-environment jsdom
/**
 * Admin → Orders drawer honesty (W18-R3-02 / W18-R3-03).
 *
 * - The Petpooja "Restaurant ID" was the hardcoded string `PP-RES-CP07` on
 *   every outlet. It now comes from the server-owned store link
 *   (`resolveStoreRestId`), and an unlinked/404 store says "not linked".
 * - The customer card invented a loyalty tier, a fulfilment mode and contact
 *   details from missing fields ("Gold Tier Member", "Walk-In Dine-In
 *   Customer", "N/A (Table Client)", "No email on file").
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listeners = vi.hoisted(() => ({
  next: null as null | ((rows: unknown[], window?: unknown) => void),
  error: null as null | ((err: Error) => void),
}));

const serviceSpy = vi.hoisted(() => ({
  listenLiveOrders: vi.fn(
    (
      _filter: unknown,
      next: (rows: unknown[], window?: unknown) => void,
      error: (err: Error) => void,
    ) => {
      listeners.next = next;
      listeners.error = error;
      return () => undefined;
    },
  ),
  getHistory: vi.fn(async (): Promise<{ rows: any[]; truncated: boolean }> => ({
    rows: [],
    truncated: false,
  })),
  updateOrderStatus: vi.fn(),
  listenTodayCompletedOrders: vi.fn(() => () => undefined),
}));

const links = vi.hoisted(() => ({
  byStore: {} as Record<string, { storeId: string; branchId: string | null; restId: string | null }>,
}));

const getStoreLink = vi.hoisted(() =>
  vi.fn(async (storeId: string) => links.byStore[storeId] ?? null),
);

const toastSpy = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastSpy }));
vi.mock("@/admin/services/adminOrdersService", () => ({ adminOrdersService: serviceSpy }));
vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: {
    getStoreLink,
    releaseRefund: vi.fn(),
    pushOrderToPetpooja: vi.fn(),
    resolvePetpoojaKot: vi.fn(),
  },
}));
vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));
vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({
    admin: {
      id: "u1",
      email: "owner@example.com",
      fullName: "Owner",
      avatar: null,
      role: { name: "brand_owner", permissions: [] },
      assignedStoreId: null,
    },
    assignedStoreIds: ["branch_a"],
    role: "brand_owner",
  }),
}));
vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useStores: () => ({ data: [] }),
}));

// One verified Delivery↔Partner link for the outlet-filter wiring tests. The
// real registry has only the DEMO pair (same id both sides), so a two-id link
// is injected here; the predicate itself is unit-tested against this table in
// src/utils/storeBranchRegistry.test.ts.
vi.mock("@/utils/storeBranchRegistry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/storeBranchRegistry")>();
  const links = [
    {
      deliveryStoreId: "store_delivery",
      branchId: "branch_kitchen",
      verified: true,
      note: "test link",
    },
  ];
  return {
    ...actual,
    outletSelectionMatchesStore: (
      storeId: string | null | undefined,
      selection: string | null | undefined,
    ) => actual.outletSelectionMatchesStore(storeId, selection, links),
  };
});

import { AdminOrdersPage } from "./AdminOrdersPage";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import { clearStoreLinkCache } from "@/utils/branchScope";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ORDER_ID = "BUR-9101";

function orderFor(storeId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    orderStatus: "Accepted",
    paymentStatus: "Paid",
    fulfillment: "delivery",
    store: { id: storeId, name: storeId },
    items: [{ name: "Classic Smash", quantity: 1, price: 199 }],
    totals: {
      subtotal: 199,
      grandTotal: 199,
      tax: 0,
      deliveryCharge: 0,
      packagingCharge: 0,
      discount: 0,
    },
    payment: { method: "online", label: "Online", status: "paid" },
    petpoojaStatus: "Pending",
    placedAt: new Date().toISOString(),
    timeline: [],
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

async function flush(times = 12) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render(order: Record<string, unknown>) {
  await act(async () => {
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(AdminOrdersPage, null)),
    );
  });
  await flush();
  await act(async () => {
    listeners.next?.([order]);
  });
  await flush();
}

async function renderHistory() {
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AdminOrdersPage, { defaultTab: "history" }),
      ),
    );
  });
  await flush();
}

/** Text of the visible alert region, or "" when none is rendered. */
function alertText(): string {
  const alert = document.querySelector('[role="alert"]');
  return (alert?.textContent ?? "").trim();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush(6);
}

function card(orderId: string = ORDER_ID): HTMLElement {
  const idNode = Array.from(container.querySelectorAll("span")).find(
    (el) => (el.textContent ?? "").trim() === orderId,
  );
  expect(idNode, "the live board must render the order card").toBeTruthy();
  const element = idNode!.closest("div.cursor-pointer") as HTMLElement | null;
  expect(element, "the order card must be the clickable row").toBeTruthy();
  return element!;
}

async function openDrawer(orderId: string = ORDER_ID) {
  await click(card(orderId));
}

beforeEach(() => {
  listeners.next = null;
  listeners.error = null;
  links.byStore = {};
  getStoreLink.mockClear();
  clearStoreLinkCache();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("AdminOrdersPage drawer — outlet restaurant id", () => {
  it("renders the selected outlet's server restaurant id", async () => {
    links.byStore.store_alpha = { storeId: "store_alpha", branchId: "branch_a", restId: "REST-ALPHA" };
    await render(orderFor("store_alpha"));
    await openDrawer();

    expect(getStoreLink).toHaveBeenCalledWith("store_alpha");
    expect(document.body.textContent).toContain("REST-ALPHA");
    expect(document.body.textContent).not.toContain("PP-RES-CP07");
  });

  it("renders a second outlet's own id, not the first one", async () => {
    links.byStore.store_alpha = { storeId: "store_alpha", branchId: "branch_a", restId: "REST-ALPHA" };
    links.byStore.store_beta = { storeId: "store_beta", branchId: "branch_b", restId: "REST-BETA" };
    await render(orderFor("store_alpha", { id: "BUR-9101" }));
    await openDrawer("BUR-9101");
    expect(document.body.textContent).toContain("REST-ALPHA");

    // The board moves to another outlet's order: the drawer must resolve that
    // store's own id, never keep showing the first store's cached value.
    await act(async () => {
      listeners.next?.([orderFor("store_beta", { id: "BUR-9102" })]);
    });
    await flush();
    await openDrawer("BUR-9102");

    expect(getStoreLink).toHaveBeenCalledWith("store_beta");
    expect(document.body.textContent).toContain("REST-BETA");
    expect(document.body.textContent).not.toContain("REST-ALPHA");
    expect(document.body.textContent).not.toContain("PP-RES-CP07");
  });

  it("says not linked when the store has no Petpooja link (404)", async () => {
    await render(orderFor("store_unlinked"));
    await openDrawer();

    expect(document.body.textContent).toContain("not linked");
    expect(document.body.textContent).not.toContain("PP-RES-CP07");
  });
});

describe("AdminOrdersPage drawer — customer facts", () => {
  it("does not invent a loyalty tier, fulfilment mode or contact details", async () => {
    await render(orderFor("store_alpha"));
    await openDrawer();

    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Gold Tier Member");
    expect(text).not.toContain("Walk-In Dine-In Customer");
    expect(text).not.toContain("N/A (Table Client)");
    expect(text).not.toContain("No email on file");
    expect(text).toContain("Not recorded");
  });
});

describe("AdminOrdersPage drawer — restaurant id states", () => {
  it("says the check failed (with retry) when the server link read rejects, never 'not linked'", async () => {
    getStoreLink.mockRejectedValueOnce(new Error("network down"));
    await render(orderFor("store_alpha"));
    await openDrawer();

    const text = document.body.textContent ?? "";
    expect(text).toContain("could not check");
    expect(text).not.toContain("not linked");
    expect(
      [...document.body.querySelectorAll("button")].some((b) =>
        (b.textContent ?? "").includes("retry"),
      ),
    ).toBe(true);
  });

  it("retries the failed outlet link read when retry is clicked", async () => {
    getStoreLink.mockRejectedValueOnce(new Error("network down"));
    links.byStore.store_retry = {
      storeId: "store_retry",
      branchId: "branch_a",
      restId: "REST-RETRY",
    };
    await render(orderFor("store_retry"));
    await openDrawer();

    expect(document.body.textContent).toContain("could not check");
    const retry = [...document.body.querySelectorAll("button")].find(
      (button) => (button.textContent ?? "").trim() === "retry",
    );
    expect(retry, "the failed link read must offer retry").toBeTruthy();
    await click(retry!);

    expect(getStoreLink).toHaveBeenCalledTimes(2);
    expect(getStoreLink).toHaveBeenLastCalledWith("store_retry");
    expect(document.body.textContent).toContain("REST-RETRY");
    expect(document.body.textContent).not.toContain("could not check");
  });

  it("does not check forever when the order carries no store id", async () => {
    await render(orderFor("", { store: { id: "", name: "" } }));
    await openDrawer();

    const text = document.body.textContent ?? "";
    expect(text).toContain("not recorded");
    expect(text).not.toContain("checking…");
    expect(getStoreLink).not.toHaveBeenCalled();
  });
});

describe("AdminOrdersPage drawer and board honesty", () => {
  it("labels the print action 'Customer Receipt' when the store has no GSTIN", async () => {
    await render(orderFor("store_alpha"));
    await openDrawer();

    expect(document.body.textContent).toContain("Customer Receipt");
    expect(document.body.textContent).not.toContain("Tax Invoice");
  });

  it("labels the print action 'Tax Invoice' only when a GSTIN is configured", async () => {
    await render(
      orderFor("store_alpha", {
        store: { id: "store_alpha", name: "Alpha", gstin: "24ABHFP6677N1ZG" },
      }),
    );
    await openDrawer();

    expect(document.body.textContent).toContain("Tax Invoice");
  });

  it("never invents a 'Dine-In Client' for a delivery order missing contact fields", async () => {
    await render(orderFor("store_alpha", { fulfillment: "delivery" }));
    await openDrawer();

    expect(document.body.textContent).not.toContain("Dine-In Client");
  });

  it("history table says Not recorded, never 'Dine-In Client'", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [orderFor("store_alpha", { fulfillment: "delivery" })],
      truncated: false,
    });
    await renderHistory();

    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Dine-In Client");
    expect(text).toContain("Not recorded");
  });

  it("clamps a future placedAt to 'just now' instead of a negative age", async () => {
    await render(
      orderFor("store_alpha", {
        placedAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      }),
    );

    const text = document.body.textContent ?? "";
    expect(text).toContain("just now");
    expect(text).not.toMatch(/-\d+m ago/);
  });

  it("renders timeline timestamps in IST and an empty one as not recorded", async () => {
    await render(
      orderFor("store_alpha", {
        timeline: [
          {
            title: "Placed",
            timestamp: "2026-12-19T16:30:00.000Z",
            actor: "system",
            description: "created",
          },
          { title: "Packed", timestamp: "", actor: "system", description: "packed" },
        ],
      }),
    );
    await openDrawer();

    const logsHeading = [...document.querySelectorAll("span")].find(
      (el) => (el.textContent ?? "").trim() === "Chronological Logs",
    );
    const stamps = [...(logsHeading?.parentElement?.querySelectorAll("span.font-mono") ?? [])]
      .map((el) => (el.textContent ?? "").trim())
      .filter(Boolean);
    expect(stamps).toContain("19 Dec 2026, 22:00");
    expect(stamps).toContain("not recorded");
    expect(document.body.textContent).not.toContain("2026-12-19T16:30:00.000Z");
  });
});

describe("AdminOrdersPage history window", () => {
  it("discloses a truncated history window with the real loaded count", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [orderFor("store_alpha")],
      truncated: true,
    });
    await renderHistory();

    const text = document.body.textContent ?? "";
    // One row loaded must never be announced as the newest 50 shown.
    expect(text).toContain("1 loaded");
    expect(text).toContain("History is limited to the newest 50");
    expect(text).not.toMatch(/Showing the newest 50/i);
    expect(text).toContain("partial window");
  });

  it("never claims the limit was shown when a capped feed yielded 5 rows", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: Array.from({ length: 5 }, (_, index) =>
        orderFor("store_alpha", { id: `BUR-93${String(index).padStart(2, "0")}` }),
      ),
      truncated: true,
    });
    await renderHistory();

    const text = document.body.textContent ?? "";
    expect(text).toContain("5 loaded");
    expect(text).not.toMatch(/Showing the newest 50/i);
    expect(text).toMatch(/NOT in the table or its CSV export/i);
  });

  it("renders a failed history read as an alert with retry, never as an empty table", async () => {
    serviceSpy.getHistory.mockRejectedValueOnce(new Error("permission-denied"));
    await renderHistory();

    expect(alertText()).toContain("permission-denied");
    // The failed read owns no rows: it is neither an empty result nor a page.
    expect(document.body.textContent).not.toContain("No matching records found");

    // Retry reissues the read; a successful answer clears the alert.
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [orderFor("store_alpha")],
      truncated: false,
    });
    const retry = [...document.body.querySelectorAll("button")].find(
      (button) => (button.textContent ?? "").trim() === "Retry",
    );
    expect(retry, "a failed history read must offer Retry").toBeTruthy();
    await click(retry!);

    expect(serviceSpy.getHistory).toHaveBeenCalledTimes(2);
    expect(alertText()).toBe("");
    expect(document.body.textContent).toContain(ORDER_ID);
  });

  it("drops the previous outlet's rows when a new history request starts", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [orderFor("store_alpha")],
      truncated: true,
    });
    await renderHistory();
    expect(document.body.textContent).toContain(ORDER_ID);
    expect(document.body.textContent).toContain("History is limited");

    let release!: (page: { rows: any[]; truncated: boolean }) => void;
    serviceSpy.getHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const storeSelect = [...document.body.querySelectorAll("select")].find((select) =>
      (select.textContent ?? "").includes("ALL STORES OUTLETS"),
    );
    expect(storeSelect, "the history board must offer the outlet filter").toBeTruthy();
    await act(async () => {
      storeSelect!.value = "store_alpha";
      storeSelect!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush(2);

    // The old page's rows and truncation notice must not sit under the new
    // filter while its read is still in flight.
    expect(document.body.textContent).not.toContain(ORDER_ID);
    expect(document.body.textContent).not.toContain("History is limited");

    await act(async () => {
      release({ rows: [orderFor("store_alpha", { id: "BUR-9202" })], truncated: false });
    });
    await flush();
    expect(document.body.textContent).toContain("BUR-9202");
  });
});

describe("AdminOrdersPage outlet filter and drawer lifecycle", () => {
  function outletSelect(): HTMLSelectElement {
    const select = [...document.body.querySelectorAll("select")].find((entry) =>
      (entry.textContent ?? "").includes("ALL STORES OUTLETS"),
    );
    expect(select, "the board must offer the outlet filter").toBeTruthy();
    return select as HTMLSelectElement;
  }

  async function chooseOutlet(value: string) {
    const select = outletSelect();
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush(2);
  }

  async function waitForDrawerToClose() {
    for (let i = 0; i < 80; i += 1) {
      if (!document.querySelector('[role="dialog"]')) return;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    }
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  }

  it("keeps both sides of a verified outlet link under either filter value", async () => {
    await render(orderFor("store_delivery", { id: "BUR-D1" }));
    await act(async () => {
      listeners.next?.([
        orderFor("store_delivery", { id: "BUR-D1" }),
        orderFor("branch_kitchen", { id: "BUR-B1" }),
        orderFor("store_unmapped", { id: "BUR-U1" }),
      ]);
    });
    await flush();

    const optionValues = [...outletSelect().querySelectorAll("option")].map((o) => o.value);
    expect(optionValues).toEqual(
      expect.arrayContaining(["store_delivery", "branch_kitchen", "store_unmapped"]),
    );

    // Selecting the branch keeps its linked Delivery rows.
    await chooseOutlet("branch_kitchen");
    let text = document.body.textContent ?? "";
    expect(text).toContain("BUR-D1");
    expect(text).toContain("BUR-B1");
    // An unmapped Delivery store is never attributed to an unrelated branch.
    expect(text).not.toContain("BUR-U1");

    // Selecting the Delivery storefront keeps the branch's own rows.
    await chooseOutlet("store_delivery");
    text = document.body.textContent ?? "";
    expect(text).toContain("BUR-D1");
    expect(text).toContain("BUR-B1");
    expect(text).not.toContain("BUR-U1");

    // All Outlets is the only place an unmapped storefront surfaces.
    await chooseOutlet("all");
    expect(document.body.textContent).toContain("BUR-U1");
  });

  it("filters cash and COD together, and never routes online to net banking", async () => {
    await render(orderFor("store_alpha", { id: "BUR-CASH" }));
    await act(async () => {
      listeners.next?.([
        orderFor("store_alpha", { id: "BUR-CASH", payment: { method: "cash", label: "Cash", status: "paid" } }),
        orderFor("store_alpha", { id: "BUR-COD", payment: { method: "cod", label: "COD", status: "pending" } }),
        orderFor("store_alpha", { id: "BUR-UPI", payment: { method: "upi", label: "UPI", status: "paid" } }),
        orderFor("store_alpha", { id: "BUR-NET", payment: { method: "netbanking", label: "Net Banking", status: "paid" } }),
        orderFor("store_alpha", { id: "BUR-ONLINE", payment: { method: "online", label: "Online", status: "paid" } }),
      ]);
    });
    await flush();

    const paySelect = [...document.body.querySelectorAll("select")].find((select) =>
      (select.textContent ?? "").includes("ALL PAYMENT METHODS"),
    ) as HTMLSelectElement;
    expect(paySelect).toBeTruthy();
    const choosePayment = async (value: string) => {
      await act(async () => {
        paySelect.value = value;
        paySelect.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await flush(2);
    };

    await choosePayment("cash");
    let text = document.body.textContent ?? "";
    expect(text).toContain("BUR-CASH");
    expect(text).toContain("BUR-COD");
    expect(text).not.toContain("BUR-UPI");

    // `online` is the gateway bucket: the old "NET BANKING" option filtered it.
    await choosePayment("netbanking");
    text = document.body.textContent ?? "";
    expect(text).toContain("BUR-NET");
    expect(text).not.toContain("BUR-ONLINE");
    expect(text).not.toContain("BUR-CASH");
  });

  it("keeps the drawer during an in-flight history reload and closes it once the read settles empty", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [orderFor("store_alpha")],
      truncated: false,
    });
    await renderHistory();

    const monitor = [...document.body.querySelectorAll("button")].find(
      (button) => (button.textContent ?? "").trim() === "Monitor",
    );
    expect(monitor, "the history row must offer Monitor").toBeTruthy();
    await click(monitor!);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    let release!: (page: { rows: any[]; truncated: boolean }) => void;
    serviceSpy.getHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await chooseOutlet("store_alpha");

    // In flight: the empty table is not proof the row is gone.
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    await act(async () => {
      release({ rows: [], truncated: false });
    });
    await flush();
    await waitForDrawerToClose();
  });

  it("closes the drawer when a history reload settles as an error", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [orderFor("store_alpha")],
      truncated: false,
    });
    await renderHistory();

    const monitor = [...document.body.querySelectorAll("button")].find(
      (button) => (button.textContent ?? "").trim() === "Monitor",
    );
    expect(monitor).toBeTruthy();
    await click(monitor!);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    serviceSpy.getHistory.mockRejectedValueOnce(new Error("permission-denied"));
    await chooseOutlet("store_alpha");
    await flush();

    await waitForDrawerToClose();
    expect(alertText()).toContain("permission-denied");
  });
});

describe("AdminOrdersPage Petpooja push failure toasts", () => {
  const pushMock = vi.mocked(partnerFunctionsApi.pushOrderToPetpooja);

  function buttonByText(text: string): HTMLButtonElement {
    const button = [...document.body.querySelectorAll("button")].find(
      (element) => (element.textContent ?? "").trim() === text,
    );
    expect(button, `button "${text}" must render`).toBeTruthy();
    return button as HTMLButtonElement;
  }

  async function forcePush() {
    await render(orderFor("store_alpha"));
    await openDrawer();
    await click(buttonByText("Push to POS"));
    await click(buttonByText("Force Push"));
    await flush();
  }

  beforeEach(() => {
    pushMock.mockReset();
    toastSpy.error.mockClear();
    toastSpy.success.mockClear();
    toastSpy.info.mockClear();
    toastSpy.warning.mockClear();
  });

  it("toasts once with an uncertain outcome when the push rejects, never 'nothing was sent'", async () => {
    pushMock.mockRejectedValueOnce(new Error("timeout after 30s"));
    await forcePush();

    expect(pushMock).toHaveBeenCalledWith(ORDER_ID);
    // One failure must surface exactly one toast: the catch owns it here.
    expect(toastSpy.error).toHaveBeenCalledTimes(1);
    const title = String(toastSpy.error.mock.calls[0][0]);
    expect(title).toMatch(/outcome unknown/i);
    expect(title).toMatch(/check the Petpooja printer/i);
    expect(title).not.toMatch(/nothing was sent/i);
  });

  it("toasts once for a { success: false } server refusal instead of twice", async () => {
    pushMock.mockResolvedValueOnce({ success: false });
    await forcePush();

    expect(pushMock).toHaveBeenCalledWith(ORDER_ID);
    // The refusal already carries the server outcome's wording; the catch
    // must not add a second toast on top of it.
    expect(toastSpy.error).toHaveBeenCalledTimes(1);
    const title = String(toastSpy.error.mock.calls[0][0]);
    expect(title).toContain("Petpooja push NOT confirmed by the server");
    expect(title).not.toMatch(/nothing was sent/i);
    expect(toastSpy.success).not.toHaveBeenCalled();
  });
});
