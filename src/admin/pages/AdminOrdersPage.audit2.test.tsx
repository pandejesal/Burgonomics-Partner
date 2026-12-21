// @vitest-environment jsdom
/**
 * Round-2 partner audit findings on the Control Room OMS page:
 *
 * A) Void Order (single + bulk) refuses while a courier booking is live.
 * C) Dispatch is gated on rider evidence and the delivery completion goes
 *    through the handover OTP modal; labels say what the buttons do.
 * D) A failed live stream is retryable in place for every role.
 * E) A denied/unreadable scope is a notice with Retry, not a quiet board.
 * F) Read-only roles (regional manager) are not offered refused writes.
 * G) A deduped Petpooja push is reported as already pushed.
 * H) Bypassed / Refunded chips are neutral/info, not errors.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listeners = vi.hoisted(() => ({
  next: null as null | ((rows: unknown[], window?: Record<string, unknown>) => void),
  error: null as null | ((err: Error) => void),
}));

const serviceSpy = vi.hoisted(() => ({
  listenLiveOrders: vi.fn(
    (
      _filter: unknown,
      next: (rows: unknown[], window?: Record<string, unknown>) => void,
      error: (err: Error) => void,
    ) => {
      listeners.next = next;
      listeners.error = error;
      return () => undefined;
    },
  ),
  getHistory: vi.fn(async (): Promise<{ rows: any[]; truncated: boolean; scopeDenied?: boolean }> => ({
    rows: [],
    truncated: false,
  })),
  updateOrderStatus: vi.fn(async () => undefined),
  listenTodayCompletedOrders: vi.fn(() => () => undefined),
  watchOrderReadScope: vi.fn((_store: unknown, onScopeChange: () => void) => {
    onScopeChange();
    return () => undefined;
  }),
}));

const apiSpy = vi.hoisted(() => ({
  getStoreLink: vi.fn(async () => null),
  releaseRefund: vi.fn(),
  pushOrderToPetpooja: vi.fn(),
  resolvePetpoojaKot: vi.fn(),
  verifyDeliveryOtp: vi.fn(),
}));

const adminState = vi.hoisted(() => ({
  role: "brand_owner",
  assignedStoreIds: ["branch_a"] as string[],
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
vi.mock("@/admin/services/adminOrdersService", () => ({
  adminOrdersService: serviceSpy,
  // Same copy as the real service; the page renders it verbatim.
  ORDER_SCOPE_DENIED_MESSAGE:
    "Order access could not be verified for this account — no outlet is assigned (or the regional assignment was revoked). Retry, or ask an administrator to restore an outlet assignment.",
}));
vi.mock("@/services/partnerFunctionsApi", () => ({ partnerFunctionsApi: apiSpy }));
vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({
    admin: {
      id: "u1",
      email: "owner@example.com",
      fullName: "Owner",
      avatar: null,
      role: { name: adminState.role, permissions: [] },
      assignedStoreId: null,
    },
    assignedStoreIds: adminState.assignedStoreIds,
    role: adminState.role,
  }),
}));
vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useStores: () => ({ data: [] }),
}));

import {
  AdminOrdersPage,
  courierCancelBlockReason,
  paymentStatusTone,
  petpoojaStatusTone,
  selectBulkCancellable,
} from "./AdminOrdersPage";
import { NO_RIDER_DISPATCH_COPY } from "@/features/delivery/riderEvidence";
import { clearStoreLinkCache } from "@/utils/branchScope";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ORDER_ID = "BUR-9501";

function orderFor(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    orderStatus: "Ready",
    paymentStatus: "Paid",
    fulfillment: "delivery",
    store: { id: "branch_a", name: "Kitchen" },
    address: {
      label: "Home",
      contactName: "Asha Rao",
      contactPhone: "+91 98765 43210",
      line1: "12 MG Road",
      line2: "",
      landmark: "",
      city: "Pune",
      state: "Maharashtra",
      pincode: "411001",
    },
    items: [{ name: "Classic Smash", quantity: 1, price: 199, unitPrice: 199 }],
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

async function render(orders: Record<string, unknown>[]) {
  await act(async () => {
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(AdminOrdersPage, null)),
    );
  });
  await flush();
  await act(async () => {
    listeners.next?.(orders);
  });
  await flush();
}

async function renderHistory(tab: "history" = "history") {
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AdminOrdersPage, { defaultTab: tab }),
      ),
    );
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush(6);
}

function buttonByText(text: string): HTMLButtonElement | null {
  const button = [...document.body.querySelectorAll("button")].find(
    (element) => (element.textContent ?? "").trim() === text,
  );
  return (button as HTMLButtonElement | undefined) ?? null;
}

function requiredButton(text: string): HTMLButtonElement {
  const button = buttonByText(text);
  expect(button, `button "${text}" must render`).toBeTruthy();
  return button!;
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
  adminState.role = "brand_owner";
  adminState.assignedStoreIds = ["branch_a"];
  serviceSpy.listenLiveOrders.mockClear();
  serviceSpy.getHistory.mockClear();
  serviceSpy.updateOrderStatus.mockClear();
  serviceSpy.watchOrderReadScope.mockClear();
  apiSpy.getStoreLink.mockClear();
  apiSpy.pushOrderToPetpooja.mockReset();
  apiSpy.verifyDeliveryOtp.mockReset();
  Object.values(toastSpy).forEach((spy) => spy.mockClear());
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

describe("A) cancellation is refused while a courier booking is live", () => {
  it('classifies a live booking and an unconfirmed cancellation as blocked', () => {
    expect(
      courierCancelBlockReason({ orderStatus: "Ready", dispatchOrderId: "P-1" }),
    ).toMatch(/Delivery Queue/);
    expect(
      courierCancelBlockReason({ orderStatus: "Ready", deliveryStatus: "in_transit" }),
    ).toMatch(/Delivery Queue/);
    expect(
      courierCancelBlockReason({ orderStatus: "Ready", dispatchPendingCancel: { state: "pending" } }),
    ).toMatch(/not confirmed/);
    expect(courierCancelBlockReason({ orderStatus: "Ready" })).toBeNull();
  });

  it('allows cancel on parked/dead dispatches despite lingering provider ids', () => {
    expect(
      courierCancelBlockReason({
        orderStatus: "Ready",
        deliveryStatus: "rider_cancelled",
        needsRebook: true,
        dispatchOrderId: "P-DEAD-1",
        borzoOrderId: "P-DEAD-1",
      }),
    ).toBeNull();
    expect(
      courierCancelBlockReason({
        orderStatus: "Ready",
        deliveryStatus: "needs_review",
        dispatchOrderId: "P-DEAD-2",
      }),
    ).toBeNull();
    expect(
      courierCancelBlockReason({
        orderStatus: "Ready",
        dispatchStatus: "dispatch_failed",
        dispatchOrderId: "P-DEAD-3",
      }),
    ).toBeNull();
    // A parked flag never hides a live in-house rider (manual assignment does
    // not clear dispatchStatus, so manual_pending/dispatch_failed can linger).
    expect(
      courierCancelBlockReason({
        orderStatus: "Ready",
        dispatchType: "manual_branch_terminal",
        deliveryStatus: "in_transit",
        dispatchStatus: "manual_pending",
        needsRebook: true,
      }),
    ).toMatch(/live courier booking/);
  });

  it("selectBulkCancellable drops orders with a live courier booking", () => {
    const courier = {
      id: "ord_courier",
      orderStatus: "Ready",
      paymentStatus: "Paid",
      dispatchOrderId: "P-1",
    };
    const plain = { id: "ord_plain", orderStatus: "Ready", paymentStatus: "Paid" };
    const done = { id: "ord_done", orderStatus: "Completed", paymentStatus: "Paid" };
    expect(selectBulkCancellable([courier, plain, done])).toEqual([plain]);
  });

  it("Void Order refuses with the Delivery Queue message and opens no confirm", async () => {
    await render([orderFor({ dispatchOrderId: "P-1", deliveryStatus: "dispatched" })]);
    await openDrawer();
    await click(requiredButton("Void Order"));

    expect(toastSpy.error).toHaveBeenCalledWith("Order NOT cancelled", {
      description: expect.stringMatching(/Delivery Queue/),
    });
    expect(document.body.textContent).not.toContain("Cancel & Void Order?");
  });

  it("Void Order still opens the confirmation when no courier is attached", async () => {
    await render([orderFor()]);
    await openDrawer();
    await click(requiredButton("Void Order"));

    expect(toastSpy.error).not.toHaveBeenCalledWith("Order NOT cancelled", expect.anything());
    expect(document.body.textContent).toContain("Cancel & Void Order?");
  });

  it("bulk cancel refuses when every selected order has a courier booking", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [orderFor({ dispatchOrderId: "P-1" })],
      truncated: false,
    });
    await renderHistory();

    // The bulk bar only appears with a selection; the row checkbox is the
    // table's. Select through the header checkbox when present.
    const checkboxes = [...document.body.querySelectorAll('input[type="checkbox"]')];
    expect(checkboxes.length).toBeGreaterThan(0);
    await act(async () => {
      (checkboxes[0] as HTMLInputElement).click();
    });
    await flush();
    const bulk = [...document.body.querySelectorAll("button")].find((b) =>
      (b.textContent ?? "").includes("Cancel selected"),
    );
    expect(bulk, "the bulk cancel action must render for a writer").toBeTruthy();
    await click(bulk!);
    expect(toastSpy.error).toHaveBeenCalledWith(
      expect.stringMatching(/live courier bookings/i),
      expect.anything(),
    );
  });
});

describe("C) dispatch and delivery actions are honest and guarded", () => {
  it("a delivery with no rider is not offered the out-for-delivery bump", async () => {
    await render([orderFor({ orderStatus: "Ready", fulfillment: "delivery" })]);
    await openDrawer();

    const dispatch = requiredButton("Mark Out for Delivery");
    expect(dispatch.disabled).toBe(true);
    expect(document.body.textContent).toContain(NO_RIDER_DISPATCH_COPY);
    // The old label promised an assignment this button never performs.
    expect(buttonByText("Assign Rider & Dispatch")).toBeNull();
  });

  it("a delivery with a live booking may be marked out for delivery", async () => {
    await render([
      orderFor({
        orderStatus: "Ready",
        fulfillment: "delivery",
        dispatchOrderId: "P-1",
        deliveryStatus: "dispatched",
      }),
    ]);
    await openDrawer();

    const dispatch = requiredButton("Mark Out for Delivery");
    expect(dispatch.disabled).toBe(false);
    await click(dispatch);
    expect(serviceSpy.updateOrderStatus).toHaveBeenCalledWith(
      ORDER_ID,
      "Out for Delivery",
      expect.anything(),
      "Ready",
    );
  });

  it("non-delivery Ready orders keep the plain handover completion", async () => {
    await render([orderFor({ orderStatus: "Ready", fulfillment: "takeaway" })]);
    await openDrawer();
    await click(requiredButton("Mark Handed Over / Settled"));

    expect(serviceSpy.updateOrderStatus).toHaveBeenCalledWith(
      ORDER_ID,
      "Completed",
      expect.anything(),
      "Ready",
    );
  });

  it("delivery completion opens the OTP modal instead of bumping Completed", async () => {
    apiSpy.verifyDeliveryOtp.mockResolvedValueOnce({ success: true, orderId: ORDER_ID });
    await render([orderFor({ orderStatus: "Out for Delivery" })]);
    await openDrawer();

    expect(buttonByText("Confirm Rider Delivery")).toBeNull();
    await click(requiredButton("Verify Handover OTP & Deliver"));
    expect(serviceSpy.updateOrderStatus).not.toHaveBeenCalled();

    const input = document.getElementById("delivery-otp-input") as HTMLInputElement | null;
    expect(input, "the handover OTP dialog must open").toBeTruthy();
    await act(async () => {
      // React tracks the input's value on the element instance: go through the
      // prototype setter so the change is seen, exactly like a real keystroke.
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setValue?.call(input, "1234");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(requiredButton("Verify & Deliver"));

    expect(apiSpy.verifyDeliveryOtp).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: ORDER_ID, otp: "1234" }),
    );
    await flush();
    expect(document.getElementById("delivery-otp-input")).toBeNull();
  });
});

describe("D) a failed live stream retries in place", () => {
  it("renders the Retry button and re-subscribes on click", async () => {
    await render([]);
    await act(async () => {
      listeners.error?.(new Error("stream disconnected"));
    });
    await flush();

    expect(document.body.textContent).toContain("stream disconnected");
    const before = serviceSpy.listenLiveOrders.mock.calls.length;
    await click(requiredButton("Retry"));
    expect(serviceSpy.listenLiveOrders.mock.calls.length).toBe(before + 1);
  });
});

describe("E) a denied scope is a notice, not a quiet board", () => {
  it("live board shows the denied notice with Retry", async () => {
    await render([]);
    await act(async () => {
      listeners.next?.([], { truncated: false, scopeDenied: true });
    });
    await flush();

    expect(document.body.textContent).toContain("Order access could not be verified");
    expect(requiredButton("Retry")).toBeTruthy();
  });

  it("history shows the denied notice with Retry instead of an empty table", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [],
      truncated: false,
      scopeDenied: true,
    });
    await renderHistory();

    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Order access could not be verified");
    expect(document.body.textContent).not.toContain("No matching records found");
  });
});

describe("F) read-only roles are not offered refused writes", () => {
  beforeEach(() => {
    adminState.role = "regional_manager";
  });

  it("regional manager sees a read-only drawer with no accept/void actions", async () => {
    await render([orderFor({ orderStatus: "New" })]);
    await openDrawer();

    expect(document.body.textContent).toContain("Read-only access");
    expect(buttonByText("Accept Order")).toBeNull();
    expect(buttonByText("Void Order")).toBeNull();
  });

  it("regional manager gets no bulk write actions in history", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({ rows: [orderFor()], truncated: false });
    await renderHistory();

    expect(document.body.textContent).toContain(ORDER_ID);
    expect(document.body.textContent).not.toContain("Bulk Accept Incoming");
    expect(document.body.textContent).not.toContain("Cancel selected");
  });
});

describe("G) a deduped Petpooja push says already pushed", () => {
  it("keeps the registered POS order id on the synthesized subject", async () => {
    apiSpy.pushOrderToPetpooja.mockResolvedValueOnce({ success: true });
    await render([
      orderFor({ petpoojaStatus: "Synced", petpoojaDetails: { posOrderId: "PP-777" } }),
    ]);
    await openDrawer();
    await click(requiredButton("Push to POS"));
    await click(requiredButton("Force Push"));
    await flush();

    expect(toastSpy.info).toHaveBeenCalledWith(
      expect.stringMatching(/Already pushed/i),
      expect.anything(),
    );
    expect(toastSpy.success).not.toHaveBeenCalled();
  });
});

describe("H) status chips do not mislabel settled states", () => {
  it("Bypassed is neutral, not an error; Failed stays an error", () => {
    expect(petpoojaStatusTone("Bypassed")).toBe("neutral");
    expect(petpoojaStatusTone("Failed")).toBe("danger");
    expect(petpoojaStatusTone("Synced")).toBe("success");
  });

  it("Refunded is informational, not a warning/error", () => {
    expect(paymentStatusTone("Refunded")).toBe("info");
    expect(paymentStatusTone("Failed")).toBe("danger");
    expect(paymentStatusTone("Pending")).toBe("warning");
  });

  it("renders a Bypassed POS chip without the error colour", async () => {
    serviceSpy.getHistory.mockResolvedValueOnce({
      rows: [orderFor({ petpoojaStatus: "Bypassed" })],
      truncated: false,
    });
    await renderHistory();

    const chip = [...document.body.querySelectorAll("span")].find(
      (el) => (el.textContent ?? "").trim() === "Bypassed",
    );
    expect(chip, "the Bypassed chip must render").toBeTruthy();
    expect(chip!.className).not.toContain("text-red-500");
    expect(chip!.className).toContain("text-gray-500");
  });

  it("renders a Refunded payment chip without the amber warning colour", async () => {
    await render([orderFor({ orderStatus: "Cancelled", paymentStatus: "Refunded" })]);
    await openDrawer();

    const chip = [...document.body.querySelectorAll("span")].find(
      (el) =>
        (el.textContent ?? "").trim() === "Refunded" &&
        el.className.includes("rounded-lg"),
    );
    expect(chip, "the Refunded payment chip must render").toBeTruthy();
    expect(chip!.className).not.toContain("bg-amber-50");
    expect(chip!.className).toContain("bg-blue-50");
  });
});
