// @vitest-environment jsdom
/**
 * Admin → Orders: the order-details slide-over (A11Y-08, audit finding 4).
 *
 * BEFORE: the slide-over was a plain animated <div>. Screen readers saw loose
 * page content, Tab walked straight out to the board behind the backdrop,
 * Escape did nothing, and closing it dropped focus on <body> — a keyboard user
 * had to walk the whole page again to find the row they were on.
 *
 * AFTER: role=dialog + aria-modal, named by the order id it shows, Tab
 * contained, Escape closes, and focus returns to the card that opened it.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getByRole, queryByRole } from "../src/test/a11yQueries";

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
  getHistory: vi.fn(async () => ({ rows: [], truncated: false })),
  updateOrderStatus: vi.fn(),
  // W4-R3-F2: the board's today KPIs read a dedicated listener.
  listenTodayCompletedOrders: vi.fn(() => () => undefined),
}));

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
  partnerFunctionsApi: { releaseRefund: vi.fn(), pushOrderToPetpooja: vi.fn() },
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

import { AdminOrdersPage } from "../src/admin/pages/AdminOrdersPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ORDER_ID = "BUR-8201";

const order = {
  id: ORDER_ID,
  orderStatus: "Accepted",
  paymentStatus: "Paid",
  fulfillment: "delivery",
  store: { id: "branch_a", name: "Adajan" },
  address: {
    label: "Home",
    line1: "12 Race Course",
    line2: "Surat",
    landmark: "Near circle",
    contactName: "Pooja Dave",
    contactPhone: "+919820011223",
  },
  items: [{ name: "Classic Smash", quantity: 1, price: 199 }],
  totals: {
    subtotal: 199,
    grandTotal: 199,
    tax: 0,
    deliveryCharge: 0,
    packagingCharge: 0,
    discount: 0,
  },
  payment: { method: "online", label: "Online" },
  petpoojaStatus: "Pending",
  placedAt: new Date().toISOString(),
  timeline: [],
};

let container: HTMLDivElement;
let root: Root;

async function flush(times = 6) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render(
  orderOverride: Record<string, unknown> = order,
  props: Record<string, unknown> = {},
) {
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AdminOrdersPage, props),
      ),
    );
  });
  await flush();
  // Deliver one live ticket, then let the board paint the card.
  await act(async () => {
    listeners.next?.([orderOverride]);
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush(4);
}

async function press(key: string) {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
  await flush(2);
}

/** Dispatch a keydown on a specific element (React handlers live on the root). */
async function pressOn(element: Element, key: string) {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
  await flush(2);
}

/**
 * The drawer sits inside <AnimatePresence>, so after Escape the node stays in
 * the tree until its exit spring finishes. Poll (bounded) instead of assuming
 * an instant unmount.
 */
async function waitForDrawerToClose() {
  for (let i = 0; i < 80; i += 1) {
    if (queryByRole(document.body, "dialog") === null) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

/** Wait only for the order drawer, leaving a nested preview dialog alone. */
async function waitForOrderDrawerToClose() {
  for (let i = 0; i < 80; i += 1) {
    if (queryByRole(document.body, "dialog", { name: ORDER_ID }) === null) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

/** The kanban card for `orderId` — the row that opens the drawer. */
function card(): HTMLElement {
  const idNode = Array.from(container.querySelectorAll("span")).find(
    (el) => (el.textContent ?? "").trim() === ORDER_ID,
  );
  expect(idNode, "the live board must render the order card").toBeTruthy();
  const element = idNode!.closest("div.cursor-pointer") as HTMLElement | null;
  expect(element, "the order card must be the clickable row").toBeTruthy();
  return element!;
}

beforeEach(() => {
  listeners.next = null;
  listeners.error = null;
  serviceSpy.listenLiveOrders.mockClear();
  toastSpy.error.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("A11Y-08: order details slide-over is a labelled modal", () => {
  it("exposes role=dialog, aria-modal and a name taken from the order id", async () => {
    await render();
    expect(queryByRole(document.body, "dialog")).toBeNull();

    await click(card());

    const dialog = getByRole(document.body, "dialog", { name: ORDER_ID });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
  });

  it("moves focus into the drawer and keeps Tab inside it", async () => {
    await render();
    await click(card());

    const dialog = getByRole(document.body, "dialog", { name: ORDER_ID });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Walk forward past the last control: focus must wrap, not escape behind
    // the backdrop.
    for (let i = 0; i < 40; i += 1) await press("Tab");
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("closes on Escape and returns focus to the invoking card", async () => {
    await render();
    const row = card();
    await click(row);
    getByRole(document.body, "dialog", { name: ORDER_ID });

    await press("Escape");
    await waitForDrawerToClose();

    expect(queryByRole(document.body, "dialog")).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("an undated order says 'not recorded' and never claims elapsed minutes", async () => {
    // W17-R3-01: the service used to fabricate placedAt "now" for a doc with
    // no timestamp, so this card read "0m ago" and the drawer printed a time.
    await render({ ...order, placedAt: undefined });

    expect(container.textContent).toContain("not recorded");
    expect(container.textContent).not.toContain("0m ago");
    expect(container.textContent).not.toContain("NaNm ago");

    await click(card());

    getByRole(document.body, "dialog", { name: ORDER_ID });
    expect(document.body.textContent).toContain("PLACED AT: not recorded");
  });

  it("kanban card is a keyboard button: Enter opens the drawer and Escape returns focus", async () => {
    await render();
    const row = card();
    expect(row.getAttribute("role")).toBe("button");
    expect(row.getAttribute("tabindex")).toBe("0");
    expect(row.getAttribute("aria-label")).toContain(ORDER_ID);

    row.focus();
    await pressOn(row, "Enter");

    getByRole(document.body, "dialog", { name: ORDER_ID });

    await press("Escape");
    await waitForDrawerToClose();
    expect(queryByRole(document.body, "dialog")).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("kanban card opens with Space as well as Enter", async () => {
    await render();
    const row = card();

    row.focus();
    await pressOn(row, " ");

    getByRole(document.body, "dialog", { name: ORDER_ID });
  });

  it("Enter on a nested card action never opens the drawer; the action runs instead", async () => {
    await render();
    const row = card();
    const action = Array.from(row.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Prepare"),
    );
    expect(action, "an Accepted order card offers its quick action").toBeTruthy();

    action!.focus();
    await pressOn(action!, "Enter");

    // The keydown bubbles to the card, but the target/currentTarget guard
    // leaves the nested button's own activation to it: no drawer.
    expect(queryByRole(document.body, "dialog")).toBeNull();

    serviceSpy.updateOrderStatus.mockClear();
    await click(action!);
    expect(serviceSpy.updateOrderStatus).toHaveBeenCalled();
  });

  it("a force-closed drawer never steals focus from the open thermal preview", async () => {
    await render();
    await click(card());
    const drawer = getByRole(document.body, "dialog", { name: ORDER_ID });
    const printButton = Array.from(drawer.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Kitchen KOT"),
    );
    expect(printButton, "the drawer must offer the KOT preview").toBeTruthy();
    printButton!.focus();
    await click(printButton!);
    const preview = getByRole(document.body, "dialog", { name: /Thermal ticket preview/i });

    // The row leaves the live feed while the preview is open: A7 #8 forces the
    // drawer closed, but the nested preview stays and must keep focus.
    await act(async () => {
      listeners.next?.([{ ...order, id: "BUR-OTHER" }]);
    });
    await flush();
    await waitForOrderDrawerToClose();

    expect(queryByRole(document.body, "dialog", { name: ORDER_ID })).toBeNull();
    expect(queryByRole(document.body, "dialog", { name: /Thermal ticket preview/i })).not.toBeNull();
    expect(preview.contains(document.activeElement)).toBe(true);
  });

  it("restores focus after a force-closed drawer's nested preview closes", async () => {
    await render();
    await click(card());
    const drawer = getByRole(document.body, "dialog", { name: ORDER_ID });
    const printButton = Array.from(drawer.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Kitchen KOT"),
    );
    expect(printButton, "the drawer must offer the KOT preview").toBeTruthy();
    printButton!.focus();
    await click(printButton!);
    getByRole(document.body, "dialog", { name: /Thermal ticket preview/i });

    // The row leaves the live feed while the preview is open: the drawer is
    // force-closed and the invoking card unmounts, but the preview stays.
    await act(async () => {
      listeners.next?.([{ ...order, id: "BUR-OTHER" }]);
    });
    await flush();
    await waitForOrderDrawerToClose();

    // Closing the preview must land focus on the board (its card is gone),
    // never leave it on <body>.
    await press("Escape");
    await flush();
    expect(queryByRole(document.body, "dialog", { name: /Thermal ticket preview/i })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.id).toBe("admin-orders-heading");
  });

  it("history row opener: a force-closed drawer with the preview open restores to the heading", async () => {
    // The history table enters the drawer through ResponsiveTable.onRowClick,
    // which has no event to read a trigger from. The opener is whatever had
    // focus at click time; here the row's details button, which the reload
    // below unmounts.
    serviceSpy.getHistory
      .mockResolvedValueOnce({ rows: [order], truncated: false } as never)
      .mockResolvedValueOnce({ rows: [], truncated: false } as never);
    await render();

    const tab = (label: string) =>
      Array.from(container.querySelectorAll("button")).find((button) =>
        (button.textContent ?? "").includes(label),
      );
    const historyTab = tab("All Orders / Search");
    expect(historyTab, "the board must offer the history view").toBeTruthy();
    await click(historyTab!);
    await flush();

    const rowButton = container.querySelector(
      `[aria-label="View details for record ${ORDER_ID}"]`,
    ) as HTMLElement | null;
    expect(rowButton, "the history row must render its details trigger").toBeTruthy();
    rowButton!.focus();
    await click(rowButton!);
    getByRole(document.body, "dialog", { name: ORDER_ID });

    const drawer = getByRole(document.body, "dialog", { name: ORDER_ID });
    const printButton = Array.from(drawer.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Kitchen KOT"),
    );
    expect(printButton, "the drawer must offer the KOT preview").toBeTruthy();
    printButton!.focus();
    await click(printButton!);
    getByRole(document.body, "dialog", { name: /Thermal ticket preview/i });

    // A history reload that no longer holds the row force-closes the drawer
    // (A7 #8) while the nested preview stays open.
    await click(tab("Live Kanban Board")!);
    await click(tab("All Orders / Search")!);
    await flush();
    await waitForOrderDrawerToClose();

    expect(queryByRole(document.body, "dialog", { name: ORDER_ID })).toBeNull();
    expect(queryByRole(document.body, "dialog", { name: /Thermal ticket preview/i })).not.toBeNull();

    // Closing the preview must land on the board heading: the recorded opener
    // unmounted with the row, and <body> is never an acceptable target.
    await press("Escape");
    await flush();
    expect(queryByRole(document.body, "dialog", { name: /Thermal ticket preview/i })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.id).toBe("admin-orders-heading");
  });

  it("View First New opener: focus returns to the button after a force-closed drawer and preview close", async () => {
    await render({ ...order, orderStatus: "New" });
    const viewFirstNew = Array.from(container.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("View First New"),
    );
    expect(viewFirstNew, "a New order must raise the alert bar").toBeTruthy();
    await click(viewFirstNew!);
    getByRole(document.body, "dialog", { name: ORDER_ID });

    const drawer = getByRole(document.body, "dialog", { name: ORDER_ID });
    const printButton = Array.from(drawer.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Kitchen KOT"),
    );
    expect(printButton, "the drawer must offer the KOT preview").toBeTruthy();
    printButton!.focus();
    await click(printButton!);
    getByRole(document.body, "dialog", { name: /Thermal ticket preview/i });

    // The selected row leaves the feed, but another New order keeps the alert
    // bar (and the opener button) mounted: the drawer is force-closed.
    await act(async () => {
      listeners.next?.([{ ...order, id: "BUR-OTHER", orderStatus: "New" }]);
    });
    await flush();
    await waitForOrderDrawerToClose();
    expect(queryByRole(document.body, "dialog", { name: /Thermal ticket preview/i })).not.toBeNull();

    // Closing the preview restores focus to the still-connected opener.
    await press("Escape");
    await flush();
    expect(queryByRole(document.body, "dialog", { name: /Thermal ticket preview/i })).toBeNull();
    expect(document.activeElement).toBe(viewFirstNew);
  });

  it("defaultOrderId auto-open has no opener: closing the preview lands on the heading, never body", async () => {
    await render(order, { defaultOrderId: ORDER_ID });
    getByRole(document.body, "dialog", { name: ORDER_ID });

    const drawer = getByRole(document.body, "dialog", { name: ORDER_ID });
    const printButton = Array.from(drawer.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Kitchen KOT"),
    );
    expect(printButton, "the drawer must offer the KOT preview").toBeTruthy();
    printButton!.focus();
    await click(printButton!);
    getByRole(document.body, "dialog", { name: /Thermal ticket preview/i });

    // Force-close the drawer while the preview stays open.
    await act(async () => {
      listeners.next?.([{ ...order, id: "BUR-OTHER" }]);
    });
    await flush();
    await waitForOrderDrawerToClose();

    await press("Escape");
    await flush();
    expect(queryByRole(document.body, "dialog", { name: /Thermal ticket preview/i })).toBeNull();
    // No captured opener at all must still fall back to the board heading.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.id).toBe("admin-orders-heading");
  });

  it("Escape in a nested confirm closes only the confirm, never the drawer", async () => {
    await render();
    await click(card());
    const drawer = getByRole(document.body, "dialog", { name: ORDER_ID });
    const voidButton = Array.from(drawer.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Void Order"),
    );
    expect(voidButton, "the drawer must offer Void Order").toBeTruthy();
    await click(voidButton!);

    const confirm = getByRole(document.body, "dialog", { name: "Cancel & Void Order?" });
    await pressOn(confirm, "Escape");

    expect(queryByRole(document.body, "dialog", { name: "Cancel & Void Order?" })).toBeNull();
    expect(queryByRole(document.body, "dialog", { name: ORDER_ID })).not.toBeNull();

    // Only a second Escape (no nested overlay left) closes the drawer.
    await press("Escape");
    await waitForDrawerToClose();
    expect(queryByRole(document.body, "dialog")).toBeNull();
  });

  it("thermal ticket preview is a labelled modal: Tab stays, Escape closes and restores focus", async () => {
    await render();
    await click(card());
    const drawer = getByRole(document.body, "dialog", { name: ORDER_ID });
    const printButton = Array.from(drawer.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Kitchen KOT"),
    );
    expect(printButton, "the drawer must offer the KOT preview").toBeTruthy();

    printButton!.focus();
    await click(printButton!);

    const preview = getByRole(document.body, "dialog", { name: /Thermal ticket preview/i });
    expect(preview.getAttribute("aria-modal")).toBe("true");
    expect(preview.contains(document.activeElement)).toBe(true);

    for (let i = 0; i < 20; i += 1) await press("Tab");
    expect(preview.contains(document.activeElement)).toBe(true);

    await press("Escape");
    expect(queryByRole(document.body, "dialog", { name: /Thermal ticket preview/i })).toBeNull();
    // The drawer underneath stays open, and focus returns to the print button.
    expect(queryByRole(document.body, "dialog", { name: ORDER_ID })).not.toBeNull();
    expect(document.activeElement).toBe(printButton);
  });
});

describe("Control Room live board: a degraded Delivery alias read", () => {
  it("keeps the board, offers a Retry that re-subscribes, and clears on success", async () => {
    await render();
    expect(serviceSpy.listenLiveOrders).toHaveBeenCalledTimes(1);

    // The service reports direct rows plus a failed alias read.
    await act(async () => {
      listeners.next?.([order], { truncated: false, aliasDegraded: true });
    });
    await flush();

    const notice = getByRole(document.body, "status");
    expect(notice.textContent).toContain("Delivery-linked orders could not be loaded");
    // Not a stream disconnect: no error banner, and the order card is still up.
    expect(queryByRole(document.body, "alert")).toBeNull();
    expect(container.textContent).toContain(ORDER_ID);

    const retry = Array.from(notice.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Retry"),
    );
    expect(retry, "the notice must offer a Retry").toBeTruthy();
    await click(retry!);
    // Retry bumps the stream epoch, which tears down and re-subscribes.
    expect(serviceSpy.listenLiveOrders).toHaveBeenCalledTimes(2);

    // A successful snapshot clears the disclosure.
    await act(async () => {
      listeners.next?.([order], { truncated: false });
    });
    await flush();
    expect(queryByRole(document.body, "status")).toBeNull();
  });
});
