// @vitest-environment jsdom
/**
 * Regression coverage for two refund-console defects:
 *
 * 1. adminRefundContract.normalizeRefundDoc dropped the server-written
 *    `counterReturn` (and channel/settlement markers). A COMPLETED row with a
 *    partial till return therefore read as fully settled — no open counter
 *    return — and a PENDING partial pre-filled the full amount instead of
 *    the paise still outstanding.
 * 2. The Reject control stayed enabled while a counter-return POST for the
 *    same row was in flight, letting a rejection race the till-return
 *    recording against the same refund money.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import {
  getRefundRowActions,
  paiseToRupeesInputValue,
} from "./refundsView";
import {
  partnerFunctionsApi,
  type MarkCounterReturnResult,
} from "@/services/partnerFunctionsApi";
import type { RefundDetails } from "./paymentsData";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const counterRow = (): RefundDetails =>
  normalizeRefundDoc("refund_cancel_BUR_UPI_9001", {
    orderId: "BUR_UPI_9001",
    branchId: "br_surat",
    amountPaise: 35000,
    reason: "ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT",
    detail: "Counter UPI payment collected at the till.",
    status: "PENDING",
    channel: "counter_upi",
    createdAt: new Date("2026-08-01T10:00:00.000Z"),
  } as any);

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

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}

function buttonByExactText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === text,
  ) as HTMLButtonElement | undefined;
  if (!button) throw new Error(`Button not found: ${text}`);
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

describe("adminRefundContract — counter-return record survives normalization", () => {
  it("preserves a partial COMPLETED till return so the remainder stays open", () => {
    const normalized = normalizeRefundDoc("refund_partial_1", {
      orderId: "BUR_UPI_9001",
      amountPaise: 35000,
      status: "COMPLETED",
      reason: "ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT",
      channel: "counter_upi",
      // Top-level mirror only: the nested record omits its tender.
      returnMethod: "upi",
      counterReturn: {
        returnedPaise: 12500,
        outstandingBeforePaise: 35000,
        outstandingPaise: 22500,
        fullyReturned: false,
      },
      createdAt: new Date("2026-08-01T10:00:00.000Z"),
    } as any);

    expect(normalized.channel).toBe("counter_upi");
    expect(normalized.counterReturn).toEqual({
      returnedPaise: 12500,
      outstandingBeforePaise: 35000,
      outstandingPaise: 22500,
      fullyReturned: false,
      returnMethod: "upi",
    });
    // Still open for the remainder, pre-filled in rupees from OUTSTANDING
    // paise (₹225.00), never the original ₹350.00 total.
    expect(getRefundRowActions(normalized).isOpenCounterReturn).toBe(true);
    expect(
      paiseToRupeesInputValue(normalized.counterReturn?.outstandingPaise),
    ).toBe("225.00");
  });

  it("quarantines corrupt till-return shapes instead of inventing money", () => {
    const normalized = normalizeRefundDoc("refund_corrupt_1", {
      orderId: "BUR_UPI_9002",
      amountPaise: 10000,
      status: "PENDING",
      reason: "ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT",
      channel: "  counter_upi  ",
      settlementMethod: "   ",
      counterReturn: "not-a-record",
      createdAt: new Date("2026-08-01T10:00:00.000Z"),
    } as any);

    expect(normalized.counterReturn).toBeNull();
    expect(normalized.channel).toBe("counter_upi");
    expect(normalized.settlementMethod).toBeNull();
  });
});

describe("AdminRefundsPage — reject cannot race an in-flight counter return", () => {
  it("disables Reject for the row while its counter return is recording", async () => {
    let resolveMark: (value: MarkCounterReturnResult) => void = () => undefined;
    const pending = new Promise<MarkCounterReturnResult>((resolve) => {
      resolveMark = resolve;
    });
    const mark = vi
      .spyOn(partnerFunctionsApi, "markCounterReturn")
      .mockReturnValue(pending);
    const dispose = vi.spyOn(partnerFunctionsApi, "disposeRefund");

    await render([counterRow()]);
    const radio = container.querySelector<HTMLInputElement>(
      'input[type="radio"][value="upi"]',
    );
    if (!radio) throw new Error("Tender choice not found: upi");
    await click(radio);
    await click(buttonByExactText("Mark returned at counter"));
    expect(mark).toHaveBeenCalledTimes(1);

    // Same-row Reject is disabled during the POST; even a synthetic click
    // must not open the reject dialog or reach the server.
    const rejectButton = buttonByExactText("Reject");
    expect(rejectButton.disabled).toBe(true);
    await click(rejectButton);
    expect(document.body.textContent).not.toContain("Reject Refund Request");
    expect(dispose).not.toHaveBeenCalled();

    resolveMark({
      success: true,
      refundId: "refund_cancel_BUR_UPI_9001",
      orderId: "BUR_UPI_9001",
      returnedPaise: 12500,
      outstandingBeforePaise: 35000,
      outstandingPaise: 22500,
      fullyReturned: false,
      returnMethod: "upi",
    });
    await flush(6);

    expect(container.textContent).toContain("Counter return recorded");
    expect(buttonByExactText("Reject").disabled).toBe(false);
    expect(mark).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();
  });
});
