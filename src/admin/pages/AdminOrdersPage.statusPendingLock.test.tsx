// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AdminOrdersPage status buttons: synchronous per-order double-tap lock +
 * disabled state while a status POST is in flight; independent per order.
 */
const h = vi.hoisted(() => ({
  listeners: { next: null as null | ((rows: unknown[]) => void) },
  deferreds: [] as Array<{ resolve: () => void; reject: (e: unknown) => void }>,
  updateOrderStatus: vi.fn(
    (..._args: unknown[]) =>
      new Promise<void>((resolve, reject) => {
        h.deferreds.push({ resolve: () => resolve(), reject });
      }),
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));
vi.mock("@/admin/services/adminOrdersService", () => ({
  adminOrdersService: {
    listenLiveOrders: vi.fn(
      (
        _filter: unknown,
        next: (rows: unknown[]) => void,
        _error: (err: Error) => void,
      ) => {
        h.listeners.next = next;
        return () => undefined;
      },
    ),
    getHistory: vi.fn(async () => ({ rows: [], truncated: false })),
    updateOrderStatus: h.updateOrderStatus,
    listenTodayCompletedOrders: vi.fn(() => () => undefined),
    watchOrderReadScope: vi.fn((_store: unknown, cb: () => void) => {
      cb();
      return () => undefined;
    }),
  },
  ORDER_SCOPE_DENIED_MESSAGE: "Order access could not be verified for this account.",
}));
vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: {
    getStoreLink: vi.fn(async () => null),
    releaseRefund: vi.fn(),
    pushOrderToPetpooja: vi.fn(),
  },
}));
vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({
    admin: {
      id: "u1",
      fullName: "Owner",
      role: { name: "brand_owner", permissions: [] },
      assignedStoreId: "branch_a",
    },
    assignedStoreIds: ["branch_a"],
    role: "brand_owner",
  }),
}));
vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useStores: () => ({ data: [] }),
}));
vi.mock("motion/react", () => ({
  motion: { div: (props: any) => React.createElement("div", props) },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

import { AdminOrdersPage } from "./AdminOrdersPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

function orderFor(overrides: Record<string, unknown> = {}) {
  return {
    id: "BUR-7001",
    orderStatus: "Accepted",
    paymentStatus: "Paid",
    fulfillment: "takeaway",
    store: { id: "branch_a", name: "Kitchen" },
    address: { full: "12 MG Road" },
    items: [],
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

async function flush(times = 12) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderBoard(orders: Record<string, unknown>[], defaultOrderId?: string) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminOrdersPage defaultOrderId={defaultOrderId} />
      </MemoryRouter>,
    );
  });
  await flush(8);
  await act(async () => {
    h.listeners.next?.(orders);
  });
  await flush(8);
}

function cardButtons(orderId: string, text: string): HTMLButtonElement[] {
  const spans = Array.from(container.querySelectorAll("span")).filter(
    (el) => (el.textContent ?? "").trim() === orderId,
  );
  for (const s of spans) {
    const card = s.closest("div.cursor-pointer");
    if (!card) continue;
    const matches = Array.from(card.querySelectorAll("button")).filter(
      (b) => (b.textContent ?? "").trim() === text,
    ) as HTMLButtonElement[];
    if (matches.length) return matches;
  }
  return [];
}

function buttonByExactText(text: string): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll("button")).find(
    (b) => (b.textContent ?? "").trim() === text,
  ) as HTMLButtonElement | undefined;
  expect(btn, `button "${text}" must exist`).toBeTruthy();
  return btn!;
}

beforeEach(() => {
  h.listeners.next = null;
  h.deferreds.length = 0;
  h.updateOrderStatus.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe("AdminOrdersPage in-flight status lock", () => {
  it("double-click on Prepare while first POST is pending sends ONE updateOrderStatus call and disables button until settled", async () => {
    await renderBoard([orderFor({ id: "BUR-7001", orderStatus: "Accepted" })]);
    const prepareButtons = cardButtons("BUR-7001", "Prepare");
    expect(prepareButtons.length).toBeGreaterThan(0);
    const prepareBtn = prepareButtons[0];

    // Two synchronous taps before React flushes the disabled state: the
    // synchronous ref guard must still block the second call.
    await act(async () => {
      prepareBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      prepareBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flush(4);

    expect(h.updateOrderStatus).toHaveBeenCalledTimes(1);
    const pendingPrepare = cardButtons("BUR-7001", "Prepare")[0];
    expect(pendingPrepare.disabled).toBe(true);

    await act(async () => {
      h.deferreds[0].resolve();
    });
    await flush(8);
    expect(cardButtons("BUR-7001", "Prepare")[0].disabled).toBe(false);

    // After settling, a fresh tap sends the next POST again.
    await act(async () => {
      cardButtons("BUR-7001", "Prepare")[0].click();
    });
    await flush(4);
    expect(h.updateOrderStatus).toHaveBeenCalledTimes(2);
    await act(async () => {
      h.deferreds[1].resolve();
    });
    await flush(4);
  });

  it("locks per order: a second order's Ready button can still fire while the first order is pending", async () => {
    await renderBoard([
      orderFor({ id: "BUR-7001", orderStatus: "Accepted" }),
      orderFor({ id: "BUR-7002", orderStatus: "Preparing" }),
    ]);

    await act(async () => {
      cardButtons("BUR-7001", "Prepare")[0].click();
    });
    await flush(4);
    expect(h.updateOrderStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      cardButtons("BUR-7002", "Ready")[0].click();
    });
    await flush(4);
    expect(h.updateOrderStatus).toHaveBeenCalledTimes(2);
    expect(h.updateOrderStatus.mock.calls[1][0]).toBe("BUR-7002");

    await act(async () => {
      h.deferreds.forEach((d) => d.resolve());
    });
    await flush(6);
  });

  it("drawer status buttons (Send to Kitchen / Mark Ready) are disabled while pending and guard double submit", async () => {
    await renderBoard([orderFor({ id: "BUR-7001", orderStatus: "Accepted" })], "BUR-7001");
    const sendToKitchen = buttonByExactText("Send to Kitchen (Prepare)");

    await act(async () => {
      sendToKitchen.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      sendToKitchen.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flush(4);

    expect(h.updateOrderStatus).toHaveBeenCalledTimes(1);
    expect(buttonByExactText("Send to Kitchen (Prepare)").disabled).toBe(true);

    await act(async () => {
      h.deferreds[0].resolve();
    });
    await flush(8);
    expect(buttonByExactText("Send to Kitchen (Prepare)").disabled).toBe(false);
  });
});
