/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listener = vi.hoisted(() => ({
  onUpdate: null as null | ((rows: any[]) => void),
  onError: null as null | ((err: Error) => void),
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner" }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/admin/services/adminPaymentsService", () => ({
  DISCREPANCY_PAGE_LIMIT: 100,
  adminPaymentsService: {
    listenLiveDiscrepancies: (onUpdate: (rows: any[]) => void, onError: (err: Error) => void) => {
      listener.onUpdate = onUpdate;
      listener.onError = onError;
      return () => undefined;
    },
  },
}));
vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: { resolveDiscrepancy: vi.fn() },
}));
vi.mock("./paymentsData", () => ({
  paymentStorage: {
    getDuplicates: () => [],
    subscribe: () => () => undefined,
    resolveDuplicate: vi.fn(),
  },
}));

import { AdminReconciliationPage } from "./AdminReconciliationPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

async function renderPage() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminReconciliationPage />
      </MemoryRouter>,
    );
  });
}

const text = () => (container.textContent ?? "").replace(/\s+/g, " ");

beforeEach(() => {
  listener.onUpdate = null;
  listener.onError = null;
  vi.clearAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("AdminReconciliationPage KPI honesty", () => {
  it("renders — and Unavailable on the KPI cards when the listener fails", async () => {
    await renderPage();

    await act(async () => {
      listener.onError?.(new Error("permission-denied"));
    });

    expect(text()).toMatch(/UNRESOLVED DISCREPANCIES\s*—\s*Unavailable/);
    expect(text()).toMatch(/RESOLVED ALERTS\s*—\s*Unavailable/);
    expect(text()).not.toMatch(/UNRESOLVED DISCREPANCIES\s*0/);
    expect(text()).toContain("Discrepancy queue unavailable");
  });

  it("labels the duplicate queue as a demo fixture instead of fingerprinting analytics", async () => {
    // This build is not a production bundle, so the demo surface is shown.
    await renderPage();

    expect(text()).toContain("Demo fixture queue from the local payment store");
    expect(text()).not.toContain("Matched by fingerprinting analytics");
  });

  it("renders a loading placeholder, never 0/0, before the first snapshot", async () => {
    await renderPage();

    expect(text()).toMatch(/UNRESOLVED DISCREPANCIES\s*—\s*Loading the live queue/);
    expect(text()).toMatch(/RESOLVED ALERTS\s*—\s*Loading the live queue/);
  });

  it("renders measured counts once the queue delivers", async () => {
    await renderPage();

    await act(async () => {
      listener.onUpdate?.([
        {
          id: "disc_1",
          orderId: "ord_1",
          razorpayPaymentId: "pay_1",
          reason: "AMOUNT_MISMATCH",
          status: "needs_review",
        },
      ]);
    });

    expect(text()).toMatch(/UNRESOLVED DISCREPANCIES\s*1\s*Pending manual clearing/);
    expect(text()).toMatch(/RESOLVED ALERTS\s*0\s*Resolved rows/);
  });

  /**
   * W8-R3-F12 — Scan Ledger slept 800ms before reporting, then used counts
   * captured at click time. It reports synchronously from the queue as it
   * stands now, and "Force Settle" (which moves no money) is "Mark resolved".
   */
  it("recomputes immediately from the current queue, with no artificial delay", async () => {
    await renderPage();
    await act(async () => {
      listener.onUpdate?.([
        { id: "disc_1", orderId: "ord_1", reason: "AMOUNT_MISMATCH", status: "needs_review" },
        { id: "disc_2", orderId: "ord_2", reason: "AMOUNT_MISMATCH", status: "needs_review" },
      ]);
    });

    const scan = [...container.querySelectorAll("button")].find((button) =>
      (button.textContent ?? "").includes("Scan Ledger Discrepancies"),
    ) as HTMLButtonElement;
    expect(scan).toBeTruthy();

    await act(async () => {
      scan.click();
    });

    // No timer advances: a 800ms timer would leave this empty.
    expect(toastMock.warning).toHaveBeenCalledWith(
      expect.stringContaining("2 unresolved discrepancies"),
      expect.anything(),
    );
  });

  it("labels the action 'Mark resolved' and states that no money moves", async () => {
    await renderPage();
    await act(async () => {
      listener.onUpdate?.([
        { id: "disc_1", orderId: "ord_1", reason: "AMOUNT_MISMATCH", status: "needs_review" },
      ]);
    });
    expect(text()).toContain("Mark resolved");
    expect(text()).not.toContain("Force Settle");
    expect(text()).toContain("no money moves from this board");
  });
});
