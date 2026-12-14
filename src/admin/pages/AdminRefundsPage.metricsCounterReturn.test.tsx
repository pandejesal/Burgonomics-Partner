// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    collection: vi.fn(() => ({})),
    query: vi.fn(() => ({})),
    where: vi.fn(() => ({})),
    orderBy: vi.fn(() => ({})),
    limit: vi.fn(() => ({})),
    getDocs: vi.fn(async () => ({ docs: [], forEach: () => {} })),
    onSnapshot: vi.fn(() => vi.fn()),
  };
});
vi.mock("../hooks/useAdmin", () => ({
  useAdmin: () => ({
    role: "brand_owner",
    adminUser: { email: "owner@burgonomics.com", name: "Brand Owner" },
  }),
}));

import { AdminRefundsPage } from "./AdminRefundsPage";
import type { RefundDetails } from "./paymentsData";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const makeRefund = (overrides: Partial<RefundDetails>): RefundDetails => ({
  id: "refund_1",
  paymentId: "pay_1",
  orderId: "ORD_1",
  customerName: "Alice",
  storeName: "Burgonomics Test",
  amountPaise: 10000,
  reason: "Customer requested refund",
  status: "PENDING",
  processedBy: "brand_owner",
  gatewayStatus: "",
  createdAt: "2026-08-01T10:00:00.000Z",
  completedAt: null,
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;

async function flush(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => { await Promise.resolve(); });
  }
}

async function render(refunds: RefundDetails[]) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminRefundsPage initialRefunds={refunds} />
      </MemoryRouter>,
    );
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}

async function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  await act(async () => {
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function tabButton(label: string): Element {
  const el = Array.from(container.querySelectorAll('[role="tab"]')).find(
    (b) => b.textContent?.trim() === label,
  );
  if (!el) throw new Error(`Tab not found: ${label}`);
  return el;
}

/** Text of the four KPI cards only (the first four AdminCards), never rows. */
function metricCardsText(): string {
  return Array.from(container.querySelectorAll('[class*="rounded-[20px]"]'))
    .slice(0, 4)
    .map((card) => card.textContent ?? "")
    .join(" | ");
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.restoreAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("AdminRefundsPage — overall metrics and counter-return labelling", () => {
  it("keeps metric cards overall when a tab or search narrows the list", async () => {
    await render([
      makeRefund({ id: "refund_1", paymentId: "pay_1", orderId: "ORD_1", customerName: "Alice", amountPaise: 10000, status: "PENDING" }),
      makeRefund({ id: "refund_2", paymentId: "pay_2", orderId: "ORD_2", customerName: "Bob", amountPaise: 50000, status: "COMPLETED" }),
      makeRefund({ id: "refund_3", paymentId: "pay_3", orderId: "ORD_3", customerName: "Carol", amountPaise: 20000, status: "FAILED" }),
    ]);

    // Unfiltered: total money ₹600.00 (pending ₹100 + gateway accepted ₹500;
    // the failed ₹200 claim is excluded), over 3 claims.
    expect(container.textContent).toContain("₹600.00");
    expect(container.textContent).toContain("3 overall claims filed");

    // Tab narrows the visible rows to Alice (PENDING) only …
    await click(tabButton("PENDING"));
    expect(container.textContent).toContain("Alice");
    expect(container.textContent).not.toContain("Bob");
    // … but the overall cards must still describe the full ledger:
    // gateway-accepted ₹500.00 (Bob, filtered out) and total ₹600.00 / 3 claims.
    expect(container.textContent).toContain("₹500.00");
    expect(container.textContent).toContain("₹600.00");
    expect(container.textContent).toContain("3 overall claims filed");

    // Back to ALL, then search narrows to Bob only — totals stay overall.
    await click(tabButton("All Payouts"));
    const search = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search refunds by customer or order ID"]',
    );
    if (!search) throw new Error("Search input not found");
    await typeInto(search, "Bob");
    expect(container.textContent).toContain("Bob");
    expect(container.textContent).not.toContain("Alice");
    expect(container.textContent).toContain("₹600.00");
    expect(container.textContent).toContain("3 overall claims filed");
    expect(container.textContent).toContain("₹100.00");
  });

  it("renders Unknown (never ₹0 or a partial sum) when a money bucket has no specified amount", async () => {
    await render([
      makeRefund({ id: "refund_known", amountPaise: 10000, status: "PENDING" }),
      makeRefund({ id: "refund_unknown_amount", amountPaise: null, status: "PENDING" }),
    ]);

    const cards = metricCardsText();
    expect(cards).toContain("Unknown");
    expect(cards).toContain("1 amount unspecified");
    // The pending bucket is unknown; the cards must not present ₹100.00 as a total.
    expect(cards).not.toContain("₹100.00");
  });

  it("keeps rejected claims out of the total money volume and reports them separately", async () => {
    await render([
      makeRefund({ id: "refund_pending", amountPaise: 10000, status: "PENDING" }),
      makeRefund({ id: "refund_rejected", amountPaise: 30000, status: "REJECTED" }),
    ]);

    const cards = metricCardsText();
    expect(cards).toContain("₹100.00");
    expect(cards).toContain("1 rejected");
    expect(cards).not.toContain("₹400.00");
  });

  it("shows counter-returned money and the outstanding balance instead of the full claim as gateway-accepted", async () => {
    await render([
      makeRefund({
        id: "refund_counter",
        paymentId: "",
        amountPaise: 35000,
        status: "COMPLETED",
        channel: "counter_upi",
        counterReturn: {
          returnedPaise: 12500,
          outstandingBeforePaise: 35000,
          outstandingPaise: 22500,
          fullyReturned: false,
          returnMethod: "upi",
        },
      }),
    ]);

    const cards = metricCardsText();
    // Gateway accepted must not claim the ₹350.00 claim.
    expect(cards).toContain("0 accepted by the gateway");
    expect(cards).not.toContain("₹350.00 accepted by the gateway");
    // Returned money and the still-owed remainder are both surfaced.
    expect(cards).toContain("Counter returns: ₹125.00 returned");
    expect(cards).toContain("₹225.00 still owed");
  });

  it("labels counterReturn.returnedPaise as the latest segment, not the total returned", async () => {
    // Second segment: ₹125 returned after a prior ₹125, ₹100 still outstanding.
    // returnedPaise (12500) is only this latest segment — cumulative is ₹250.
    const row = makeRefund({
      id: "refund_counter",
      paymentId: "",
      orderId: "ORD_COUNTER",
      customerName: "Dave",
      amountPaise: 35000,
      status: "COMPLETED",
      channel: "counter_upi",
      reason: "ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT",
      counterReturn: {
        returnedPaise: 12500,
        outstandingBeforePaise: 22500,
        outstandingPaise: 10000,
        fullyReturned: false,
        returnMethod: "upi",
      },
    });

    await render([row]);

    expect(container.textContent).toContain("Latest return ₹125.00");
    expect(container.textContent).toContain(
      "latest segment only, not the cumulative total returned",
    );
    expect(container.textContent).toContain("₹100.00 outstanding");
    // The old wording presented the segment as the (total) amount returned.
    expect(container.textContent).not.toMatch(/₹125\.00 returned at the counter/);
  });
});
