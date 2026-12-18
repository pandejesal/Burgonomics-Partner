/** @vitest-environment jsdom */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  duplicates: undefined as any,
  reconcile: undefined as any,
  refunds: undefined as any,
}));

vi.mock("../../hooks/useDashboardData", () => ({
  useDuplicatePayments: () => ({
    data: state.duplicates,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  usePaymentReconciliation: () => ({
    data: state.reconcile,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useRecentRefunds: () => ({
    data: state.refunds,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

import { PaymentOverview } from "./PaymentOverview";

const range = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" };
const render = () => renderToStaticMarkup(<PaymentOverview dateRange={range} />);

const reconcileOf = (over: Record<string, unknown>) => ({
  count: 0,
  totalPaise: 0,
  refundedPaise: 0,
  reconciliationStatus: "clear",
  discrepancies: [],
  paymentsAvailable: true,
  refundsAvailable: true,
  paymentsCapped: false,
  refundsCapped: false,
  ...over,
});

beforeEach(() => {
  state.duplicates = { rows: [], available: true, capped: false };
  state.reconcile = reconcileOf({});
  state.refunds = { rows: [], available: true, capped: false };
});

describe("PaymentOverview unavailable sources", () => {
  it("renders Unavailable instead of ₹0.00 / no-duplicates / no-refunds when reads failed", () => {
    state.duplicates = { rows: [], available: false, capped: false };
    state.reconcile = reconcileOf({
      paymentsAvailable: false,
      refundsAvailable: false,
    });
    state.refunds = { rows: [], available: false, capped: false };

    const html = render();

    expect(html).toContain("Duplicate payment queue unavailable");
    expect(html).toContain("Unavailable");
    expect(html).toContain("Refund ledger unavailable");
    expect(html).not.toContain("No recent refund transactions processed.");
    expect(html).not.toContain("₹0.00");
    expect(html).not.toContain("CRITICAL: DUPLICATE TRANSACTIONS ENCOUNTERED");
  });

  it("keeps a successful zero as a real zero", () => {
    const html = render();

    expect(html).toContain("₹0.00");
    expect(html).toContain("No recent refund transactions processed.");
    expect(html).not.toContain("Unavailable");
  });

  it("labels capped payment/refund pages as a bounded read", () => {
    state.duplicates = {
      rows: [{ orderId: "ord_1", count: 2 }],
      available: true,
      capped: true,
    };
    state.reconcile = reconcileOf({
      totalPaise: 10000,
      refundedPaise: 2000,
      paymentsCapped: true,
      refundsCapped: true,
    });

    const html = render();

    expect(html).toContain("≥");
    expect(html).toContain("Bounded read");
    expect(html).toContain("at least 1 order(s)");
  });

  it("renders an exact net when neither money page is capped", () => {
    state.reconcile = reconcileOf({ totalPaise: 10000, refundedPaise: 2000 });

    const html = render();

    expect(html).toContain("₹80.00");
    expect(html).toContain("₹20.00");
    expect(html).not.toContain("≥");
    expect(html).not.toContain("≤");
    expect(html).not.toContain("Not exact");
    expect(html).not.toContain("Bounded read");
  });

  it("marks the net as a lower bound when only payments are capped", () => {
    state.reconcile = reconcileOf({
      totalPaise: 10000,
      refundedPaise: 2000,
      paymentsCapped: true,
    });

    const html = render();

    expect(html).toContain("≥ ₹80.00");
    // The refunded ledger itself is not capped, so it stays exact.
    expect(html).not.toContain("≥ ₹20.00");
    expect(html).not.toContain("≤");
    expect(html).toContain("payments hit their page cap");
  });

  it("marks the net as an upper bound when only refunds are capped", () => {
    state.reconcile = reconcileOf({
      totalPaise: 10000,
      refundedPaise: 2000,
      refundsCapped: true,
    });

    const html = render();

    expect(html).toContain("≤ ₹80.00");
    // The refunded ledger is a lower bound whenever refunds are capped.
    expect(html).toContain("≥ ₹20.00");
    // No misleading floor on the net figure.
    expect(html).not.toContain("≥ ₹80.00");
    expect(html).not.toContain("totals are at least");
    expect(html).toContain("refunds hit their page cap");
  });

  it("shows no bound symbol at all when both money pages are capped", () => {
    state.reconcile = reconcileOf({
      totalPaise: 10000,
      refundedPaise: 2000,
      paymentsCapped: true,
      refundsCapped: true,
    });

    const html = render();

    expect(html).toContain("Not exact");
    expect(html).toContain("≥ ₹20.00");
    expect(html).not.toContain("≥ ₹80.00");
    expect(html).not.toContain("≤ ₹80.00");
    expect(html).toContain("net figure is not exact");
  });

  it("discloses a capped duplicate queue even when it returned zero rows", () => {
    state.duplicates = { rows: [], available: true, capped: true };

    const html = render();

    expect(html).toContain("Duplicate queue page is capped");
    expect(html).toContain("may exist beyond it");
    expect(html).not.toContain("CRITICAL: DUPLICATE TRANSACTIONS ENCOUNTERED");
  });
});
