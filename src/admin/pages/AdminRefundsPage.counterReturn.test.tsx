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
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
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
  it("submits the entered paise with a note and shows the server result", async () => {
    const mark = vi.spyOn(partnerFunctionsApi, "markCounterReturn").mockResolvedValue({
      success: true,
      refundId: "refund_cancel_BUR_UPI_9001",
      orderId: "BUR_UPI_9001",
      returnedPaise: 12500,
      outstandingBeforePaise: 35000,
      outstandingPaise: 22500,
      fullyReturned: false,
    });

    await render([counterRow()]);
    const amount = container.querySelector('input[type="number"]') as HTMLInputElement;
    const note = container.querySelector('input[id^="counter-return-note-"]') as HTMLInputElement;
    expect(amount).toBeTruthy();
    expect(amount.value).toBe("35000");

    await typeInto(amount, "12500");
    await typeInto(note, "cash handed at till");
    await click(actionButton("Mark returned at counter"));

    expect(mark).toHaveBeenCalledWith({
      refundId: "refund_cancel_BUR_UPI_9001",
      outstandingBeforePaise: 35000,
      returnedPaise: 12500,
      note: "cash handed at till",
    });
    expect(container.textContent).toContain("Counter return recorded — partially returned");
    expect(container.textContent).toContain("₹225.00 outstanding");
    expect(container.textContent).not.toContain("Counter return complete");
    expect(container.textContent).not.toContain("Approve Payout");
  });

  it("uses the refreshed server balance for a second equal-paise return", async () => {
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
      })
      .mockResolvedValueOnce({
        success: true,
        refundId: "refund_cancel_BUR_UPI_9001",
        orderId: "BUR_UPI_9001",
        returnedPaise: 12500,
        outstandingBeforePaise: 22500,
        outstandingPaise: 10000,
        fullyReturned: false,
      });

    await render([counterRow()]);
    await click(actionButton("Mark returned at counter"));

    const amount = container.querySelector('input[type="number"]') as HTMLInputElement;
    expect(amount.value).toBe("22500");
    await typeInto(amount, "12500");
    await click(actionButton("Mark returned at counter"));

    expect(mark).toHaveBeenNthCalledWith(2, {
      refundId: "refund_cancel_BUR_UPI_9001",
      outstandingBeforePaise: 22500,
      returnedPaise: 12500,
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
      },
    };

    await render([complete]);

    expect(container.querySelector('input[type="number"]')).toBeNull();
    expect(container.textContent).not.toContain("Mark returned at counter");
    expect(container.textContent).not.toContain("Reject");
    expect(container.textContent).toContain("Counter return complete");
  });

  it("surfaces a server refusal and never marks the row as returned", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    vi.spyOn(partnerFunctionsApi, "markCounterReturn").mockRejectedValue(
      new Error("Returned amount exceeds outstanding balance"),
    );

    await render([counterRow()]);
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
});
