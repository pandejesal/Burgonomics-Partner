// @vitest-environment jsdom
/**
 * Admin → Refunds: the reject-reason field (A11Y-07, audit finding 2).
 *
 * BEFORE: the "Rejection Reason" <label> had no htmlFor and the textarea no id,
 * so the field had NO accessible name (screen readers announced "edit text").
 * An empty submit only raised a toast — focus stayed put, nothing marked the
 * field invalid, and the error vanished on its own, leaving no recoverable
 * trail for anyone not watching the toast region.
 *
 * AFTER: <label htmlFor> + id, aria-invalid when the submit was refused,
 * aria-describedby pointing at a persistent error element, and focus moved to
 * the textarea. The toast stays as a supplement.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getByRole } from "@/test/a11yQueries";

const toastSpy = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
}));

const apiSpy = vi.hoisted(() => ({
  disposeRefund: vi.fn(async () => ({ id: "rfnd_rejected" })),
  releaseRefund: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: toastSpy }));
vi.mock("@/services/partnerFunctionsApi", () => ({ partnerFunctionsApi: apiSpy }));
vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));
vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner" }),
}));
// The page subscribes to a live refund stream on mount; this suite drives the
// initial row set directly, so the listener is stubbed out.
vi.mock("@/admin/services/adminPaymentsService", () => ({
  adminPaymentsService: {
    listenLiveRefunds: () => () => undefined,
    listenLivePayments: () => () => undefined,
  },
}));

import { AdminRefundsPage } from "./AdminRefundsPage";
import { normalizeRefundDoc } from "../services/adminRefundContract";
import type { RefundDetails } from "./paymentsData";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const pendingRefund = (): RefundDetails =>
  normalizeRefundDoc("refund_pos_cancel_BUR-8201", {
    orderId: "BUR-8201",
    razorpayPaymentId: "pay_OK8eF3js92l1",
    amountPaise: 42000,
    reason: "POS_CANCELLED",
    status: "PENDING",
    customerName: "Pooja Dave",
  } as any);

let container: HTMLDivElement;
let root: Root;

async function flush(times = 6) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render() {
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AdminRefundsPage, { initialRefunds: [pendingRefund()] }),
      ),
    );
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush(4);
}

async function openRejectDialog() {
  await render();
  await click(getByRole(container, "button", { name: "Reject" }));
  return getByRole(document.body, "button", { name: "Reject Claim" });
}

beforeEach(() => {
  apiSpy.disposeRefund.mockClear();
  toastSpy.error.mockClear();
  toastSpy.success.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("A11Y-07: reject-reason field is labelled and errors in place", () => {
  it("resolves the textarea by its visible label", async () => {
    await openRejectDialog();

    const field = getByRole(document.body, "textbox", { name: "Rejection Reason" }) as HTMLElement;
    expect(field.tagName).toBe("TEXTAREA");
    // The label is bound to the control, not merely adjacent to it.
    const label = document.querySelector('label[for="reject-refund-reason"]');
    expect(label?.textContent?.trim()).toBe("Rejection Reason");
  });

  it("points aria-describedby at a persistent error element", async () => {
    await openRejectDialog();

    const field = document.getElementById("reject-refund-reason") as HTMLTextAreaElement;
    const describedBy = field.getAttribute("aria-describedby");
    expect(describedBy).toBe("reject-refund-reason-error");
    // Present before any error: the description target never dangles.
    const error = document.getElementById("reject-refund-reason-error");
    expect(error).not.toBeNull();
    expect((error?.textContent ?? "").trim()).toBe("");
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it("marks the field invalid, describes it and focuses it on an empty submit", async () => {
    const submit = await openRejectDialog();
    const form = submit.closest("form");
    expect(form).not.toBeNull();

    await act(async () => {
      form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    const field = document.getElementById("reject-refund-reason") as HTMLTextAreaElement;
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById("reject-refund-reason-error");
    expect((error?.textContent ?? "").trim()).toBe("Please supply a reason for rejection.");
    expect(document.activeElement).toBe(field);
    // The toast is still allowed as a supplement — but it no longer carries the
    // message alone.
    expect(toastSpy.error).toHaveBeenCalledWith("Please supply a reason for rejection.");

    // Nothing reached the server.
    expect(apiSpy.disposeRefund).not.toHaveBeenCalled();
    // The dialog stayed open for the retry.
    getByRole(document.body, "dialog", { name: "Reject Refund Request" });
  });

  it("clears the invalid state as soon as a reason is typed", async () => {
    const submit = await openRejectDialog();
    const form = submit.closest("form")!;

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    const field = document.getElementById("reject-refund-reason") as HTMLTextAreaElement;
    expect(field.getAttribute("aria-invalid")).toBe("true");

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setter.call(field, "Duplicate charge confirmed by gateway");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();

    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(
      (document.getElementById("reject-refund-reason-error")?.textContent ?? "").trim(),
    ).toBe("");
  });
});
