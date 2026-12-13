// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

vi.mock("@/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));
vi.mock("@/core/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));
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
import { normalizeRefundDoc } from "../services/adminRefundContract";
import { ApiRequestError, partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import type { RefundDetails } from "./paymentsData";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const counterRow = (): RefundDetails => ({
  ...normalizeRefundDoc("refund_cancel_BUR_UPI_9001", {
    orderId: "BUR_UPI_9001",
    branchId: "br_surat",
    amountPaise: 35000,
    reason: "ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT",
    detail: "Counter UPI payment collected at the till.",
    status: "PENDING",
    channel: "counter_upi",
    createdAt: new Date("2026-08-01T10:00:00.000Z"),
  }),
  channel: "counter_upi",
});

let container: HTMLDivElement;
let root: Root;

async function flush(times = 4) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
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

async function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  await act(async () => {
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}

async function chooseMethod(method: "upi" | "cash") {
  const radio = container.querySelector<HTMLInputElement>(
    `input[type="radio"][value="${method}"]`,
  );
  if (!radio) throw new Error(`Tender choice not found: ${method}`);
  await click(radio);
}

function actionButton(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;
  if (!button) {
    throw new Error(
      `Button not found: ${text}; found: ${Array.from(container.querySelectorAll("button"))
        .map((candidate) => candidate.textContent)
        .join(" | ")}`,
    );
  }
  return button;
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

describe("AdminRefundsPage — closing a counter-UPI review", () => {
  it("submits the entered rupees converted to paise with a note and shows the server result", async () => {
    const mark = vi.spyOn(partnerFunctionsApi, "markCounterReturn").mockResolvedValue({
      success: true,
      refundId: "refund_cancel_BUR_UPI_9001",
      orderId: "BUR_UPI_9001",
      returnedPaise: 12500,
      outstandingBeforePaise: 35000,
      outstandingPaise: 22500,
      fullyReturned: false,
      returnMethod: "upi",
    });

    await render([counterRow()]);
    const amount = container.querySelector('input[type="number"]') as HTMLInputElement;
    const note = container.querySelector('input[id^="counter-return-note-"]') as HTMLInputElement;
    expect(amount).toBeTruthy();
    // Prefilled in rupees like every other figure: ₹350.00, not 35000 paise.
    expect(amount.value).toBe("350.00");
    expect(container.textContent).toContain("₹ amount in rupees");
    expect(container.textContent).toContain("Enter rupees, not paise");
    expect(
      container.querySelector<HTMLInputElement>('input[type="radio"]:checked'),
    ).toBeNull();

    await typeInto(amount, "125.00");
    await typeInto(note, "UPI handed at till");
    await chooseMethod("upi");
    await click(actionButton("Mark returned at counter"));

    expect(mark).toHaveBeenCalledWith({
      refundId: "refund_cancel_BUR_UPI_9001",
      outstandingBeforePaise: 35000,
      returnedPaise: 12500,
      method: "upi",
      note: "UPI handed at till",
    });
    expect(container.textContent).toContain("Counter return recorded — partially returned");
    expect(container.textContent).toContain("Returned by UPI");
    expect(container.textContent).toContain("₹225.00 outstanding");
    expect(container.textContent).not.toContain("Counter return complete");
    expect(container.textContent).not.toContain("Approve Payout");
  });

  it("uses the refreshed server balance for a second equal-rupees return", async () => {
    const mark = vi
      .spyOn(partnerFunctionsApi, "markCounterReturn")
      .mockResolvedValueOnce({
        success: true,
        refundId: "refund_cancel_BUR_UPI_9001",
        orderId: "BUR_UPI_9001",
        returnedPaise: 12500,
        outstandingBeforePaise: 35000,
        outstandingPaise: 22500,
        fullyReturned: false,
        returnMethod: "upi",
      })
      .mockResolvedValueOnce({
        success: true,
        refundId: "refund_cancel_BUR_UPI_9001",
        orderId: "BUR_UPI_9001",
        returnedPaise: 12500,
        outstandingBeforePaise: 22500,
        outstandingPaise: 10000,
        fullyReturned: false,
        returnMethod: "cash",
      });

    await render([counterRow()]);
    await chooseMethod("upi");
    await click(actionButton("Mark returned at counter"));

    const amount = container.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amount.value).toBe("225.00");
    await typeInto(amount, "125");
    await chooseMethod("cash");
    await click(actionButton("Mark returned at counter"));

    expect(mark).toHaveBeenNthCalledWith(2, {
      refundId: "refund_cancel_BUR_UPI_9001",
      outstandingBeforePaise: 22500,
      returnedPaise: 12500,
      method: "cash",
    });
    expect(container.textContent).toContain("₹100.00 outstanding");
  });

  it("refuses to submit when the outstanding balance is unknown", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    const mark = vi.spyOn(partnerFunctionsApi, "markCounterReturn");
    const row: RefundDetails = { ...counterRow(), amountPaise: null, counterReturn: null };

    await render([row]);
    await click(actionButton("Mark returned at counter"));

    expect(mark).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "Outstanding balance is unknown — nothing was recorded. Refresh the live ledger and retry.",
    );
    expect(container.textContent).not.toContain("Counter return recorded");
  });

  it("offers no further action once the counter return is fully complete", async () => {
    const complete: RefundDetails = {
      ...counterRow(),
      counterReturn: {
        returnedPaise: 35000,
        outstandingBeforePaise: 35000,
        outstandingPaise: 0,
        fullyReturned: true,
        returnMethod: "cash",
      },
    };

    await render([complete]);

    expect(container.querySelector('input[type="number"]')).toBeNull();
    expect(container.textContent).not.toContain("Mark returned at counter");
    expect(container.textContent).not.toContain("Reject");
    expect(container.textContent).toContain("Counter return complete");
    expect(container.textContent).toContain("Returned as cash");
  });

  it("surfaces a server refusal and never marks the row as returned", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    vi.spyOn(partnerFunctionsApi, "markCounterReturn").mockRejectedValue(
      new Error("Returned amount exceeds outstanding balance"),
    );

    await render([counterRow()]);
    await chooseMethod("upi");
    await click(actionButton("Mark returned at counter"));

    expect(container.textContent).not.toContain("Counter return recorded");
    expect(container.textContent).not.toContain("Counter return complete");
    expect(errorSpy).toHaveBeenCalledWith(
      "Counter return was not recorded — no change was made.",
      expect.objectContaining({
        description: "Returned amount exceeds outstanding balance",
      }),
    );
    expect(actionButton("Mark returned at counter")).toBeTruthy();
  });

  it("blocks submission until staff choose the customer's return method", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    const mark = vi.spyOn(partnerFunctionsApi, "markCounterReturn").mockResolvedValue({
      success: true,
      refundId: "refund_cancel_BUR_UPI_9001",
      orderId: "BUR_UPI_9001",
      returnedPaise: 35000,
      outstandingBeforePaise: 35000,
      outstandingPaise: 0,
      fullyReturned: true,
      returnMethod: "upi",
    });

    await render([counterRow()]);
    await click(actionButton("Mark returned at counter"));

    expect(mark).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "Choose how the money was returned — nothing was recorded.",
    );
    expect(container.textContent).not.toContain("Counter return recorded");
  });

  it("surfaces a 409 method conflict honestly without completing the row", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    vi.spyOn(partnerFunctionsApi, "markCounterReturn").mockRejectedValue(
      new ApiRequestError(
        409,
        {
          error: "Return already recorded with another method",
          code: "COUNTER_RETURN_METHOD_CONFLICT",
        },
        "Server error 409",
      ),
    );

    await render([counterRow()]);
    await chooseMethod("cash");
    await click(actionButton("Mark returned at counter"));

    expect(errorSpy).toHaveBeenCalledWith(
      "This refund was already recorded with a different payment method.",
      expect.objectContaining({
        description: "The row changed on the server. Review the refreshed record before retrying.",
      }),
    );
    expect(container.textContent).not.toContain("Counter return recorded");
    expect(container.textContent).not.toContain("Counter return complete");
    expect(container.textContent).not.toContain("Returned as cash");
  });

  it("records 500 typed in the rupees field as ₹500.00 (50000 paise)", async () => {
    const mark = vi.spyOn(partnerFunctionsApi, "markCounterReturn").mockResolvedValue({
      success: true,
      refundId: "refund_cancel_BUR_UPI_9001",
      orderId: "BUR_UPI_9001",
      returnedPaise: 50000,
      outstandingBeforePaise: 60000,
      outstandingPaise: 10000,
      fullyReturned: false,
      returnMethod: "upi",
    });

    await render([{ ...counterRow(), amountPaise: 60000 }]);
    const amount = container.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amount.value).toBe("600.00");
    await typeInto(amount, "500");
    await chooseMethod("upi");
    await click(actionButton("Mark returned at counter"));

    expect(mark).toHaveBeenCalledWith(
      expect.objectContaining({ outstandingBeforePaise: 60000, returnedPaise: 50000 }),
    );
  });

  it("keeps the till form open on a COMPLETED row with a partial counter return", async () => {
    const mark = vi.spyOn(partnerFunctionsApi, "markCounterReturn").mockResolvedValue({
      success: true,
      refundId: "refund_cancel_BUR_UPI_9001",
      orderId: "BUR_UPI_9001",
      returnedPaise: 22500,
      outstandingBeforePaise: 22500,
      outstandingPaise: 0,
      fullyReturned: true,
      returnMethod: "cash",
    });
    const partialCompleted: RefundDetails = {
      ...counterRow(),
      status: "COMPLETED",
      counterReturn: {
        returnedPaise: 12500,
        outstandingBeforePaise: 35000,
        outstandingPaise: 22500,
        fullyReturned: false,
        returnMethod: "upi",
      },
    };

    await render([partialCompleted]);
    const amount = container.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amount).toBeTruthy();
    expect(amount.value).toBe("225.00");
    expect(container.textContent).toContain("Partially returned · Return at counter (UPI)");
    expect(container.textContent).not.toContain("Counter return complete");
    expect(container.textContent).not.toContain("Approve Payout");

    await chooseMethod("cash");
    await click(actionButton("Mark returned at counter"));
    expect(mark).toHaveBeenCalledWith({
      refundId: "refund_cancel_BUR_UPI_9001",
      outstandingBeforePaise: 22500,
      returnedPaise: 22500,
      method: "cash",
    });
  });

  it("rejects a sub-paise rupees entry without recording anything", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    const mark = vi.spyOn(partnerFunctionsApi, "markCounterReturn");

    await render([counterRow()]);
    const amount = container.querySelector('input[type="number"]') as HTMLInputElement;
    await typeInto(amount, "12.345");
    await chooseMethod("upi");
    await click(actionButton("Mark returned at counter"));

    expect(mark).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "Enter a positive amount in rupees (for example 500 or 500.50) — nothing was recorded.",
    );
  });
});
