// @vitest-environment jsdom
/**
 * Admin → Orders deep link (`/admin/orders/:orderId`, W29-R3 P3-1).
 *
 * The route used to render the board with no props, so the URL id was ignored:
 * a deep link from a push notification or a support ticket never opened the
 * order. `AdminOrderDeepLinkPage` now reads the param and feeds it into the
 * board's `defaultOrderId` entry, which consumes it exactly once. These tests
 * pin the contract on a route harness:
 *  - the named order opens when it is present in the loaded page,
 *  - closing the drawer is final: later live snapshots must not reopen it,
 *  - an unknown id renders the board with no drawer and no error,
 *  - `/admin/orders` and `/admin/orders/live` are unchanged (no auto-open),
 *  - a NEW id after navigation still opens once.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getByRole, queryByRole } from "../../test/a11yQueries";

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

import { AdminOrderDeepLinkPage, AdminOrdersPage } from "./AdminOrdersPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ORDER_1 = "ord_1";
const ORDER_2 = "ord_2";

function orderFor(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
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

/** The URL patterns AdminRoutes mounts, with the deep-link adapter on :orderId. */
function BoardRoutes() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate(`/admin/orders/${ORDER_2}`)}>
        go-to-ord-2
      </button>
      <Routes>
        <Route path="/admin/orders" element={<AdminOrdersPage />} />
        <Route path="/admin/orders/live" element={<AdminOrdersPage />} />
        <Route path="/admin/orders/:orderId" element={<AdminOrderDeepLinkPage />} />
      </Routes>
    </>
  );
}

async function renderAt(path: string) {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <BoardRoutes />
      </MemoryRouter>,
    );
  });
  await flush();
}

async function deliver(rows: Record<string, unknown>[]) {
  await act(async () => {
    listeners.next?.(rows);
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush(4);
}

/** The drawer sits in <AnimatePresence>; poll for its exit to finish. */
async function waitForOrderDrawerToClose(orderId: string) {
  for (let i = 0; i < 80; i += 1) {
    if (queryByRole(document.body, "dialog", { name: orderId }) === null) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

function closeOrderDrawer() {
  const close = document.body.querySelector('button[aria-label="Close order details"]');
  expect(close, "the drawer must render its close control").toBeTruthy();
  return close!;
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

describe("W29: /admin/orders/:orderId deep link", () => {
  it("opens the drawer for the order named by the URL", async () => {
    await renderAt(`/admin/orders/${ORDER_1}`);
    await deliver([orderFor(ORDER_1), orderFor(ORDER_2)]);

    const dialog = getByRole(document.body, "dialog", { name: ORDER_1 });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
  });

  it("stays closed after the operator closes it, across later live snapshots", async () => {
    await renderAt(`/admin/orders/${ORDER_1}`);
    await deliver([orderFor(ORDER_1)]);

    getByRole(document.body, "dialog", { name: ORDER_1 });
    await click(closeOrderDrawer());
    await waitForOrderDrawerToClose(ORDER_1);
    expect(queryByRole(document.body, "dialog", { name: ORDER_1 })).toBeNull();

    // The live stream keeps publishing the same order (now updated) plus a
    // new one: neither may reopen the drawer the operator closed.
    await deliver([orderFor(ORDER_1, { orderStatus: "Preparing" }), orderFor(ORDER_2)]);
    expect(queryByRole(document.body, "dialog", { name: ORDER_1 })).toBeNull();
    expect(queryByRole(document.body, "dialog")).toBeNull();
  });

  it("renders the board with no drawer and no error for an unknown id", async () => {
    await renderAt("/admin/orders/ord_missing");
    await deliver([orderFor(ORDER_1)]);

    expect(container.querySelector("#admin-orders-heading")).toBeTruthy();
    expect(queryByRole(document.body, "dialog")).toBeNull();
    expect(toastSpy.error).not.toHaveBeenCalled();
  });

  it("does not auto-open anything on /admin/orders", async () => {
    await renderAt("/admin/orders");
    await deliver([orderFor(ORDER_1)]);
    expect(queryByRole(document.body, "dialog")).toBeNull();
  });

  it("keeps /admin/orders/live on the plain board even when an order is named 'live'", async () => {
    // Static segments rank above :orderId in React Router, so /admin/orders/live
    // must never be treated as the deep link for an order id of "live".
    await renderAt("/admin/orders/live");
    await deliver([orderFor("live")]);
    expect(queryByRole(document.body, "dialog")).toBeNull();
  });

  it("opens a new id after navigation, even though the first id stays consumed", async () => {
    await renderAt(`/admin/orders/${ORDER_1}`);
    await deliver([orderFor(ORDER_1), orderFor(ORDER_2)]);
    getByRole(document.body, "dialog", { name: ORDER_1 });

    await click(closeOrderDrawer());
    await waitForOrderDrawerToClose(ORDER_1);

    const goToOrder2 = Array.from(container.querySelectorAll("button")).find(
      (button) => (button.textContent ?? "").trim() === "go-to-ord-2",
    );
    expect(goToOrder2, "the route harness must expose its navigation probe").toBeTruthy();
    await click(goToOrder2!);

    getByRole(document.body, "dialog", { name: ORDER_2 });
  });
});
