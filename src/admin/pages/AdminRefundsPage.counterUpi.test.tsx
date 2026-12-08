import React from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));

vi.mock("../hooks/useAdmin", () => ({
  useAdmin: () => ({
    role: "brand_owner",
    adminUser: { email: "owner@burgonomics.com", name: "Brand Owner" },
  }),
}));

import { AdminRefundsPage } from "./AdminRefundsPage";
import {
  normalizeRefundDoc,
  checkRefundReleaseReadiness,
} from "../services/adminRefundContract";
import { normalizeRefundSnapshotDoc } from "../services/adminPaymentsService";
import { getRefundRowActions, isManualCounterUpiRefund } from "./refundsView";
import type { RefundDetails } from "./paymentsData";

/**
 * Authoritative shape of the human-review row queued for a cancelled, paid
 * counter-UPI order: deterministic id, PENDING_APPROVAL order marker, channel
 * marker, and NO gateway payment id.
 */
const rawCounterUpiRefund = {
  id: "refund_cancel_BUR-UPI-9001",
  orderId: "BUR-UPI-9001",
  branchId: "br_surat",
  amountPaise: 35000,
  reason: "ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT",
  detail: "Counter UPI payment collected at the till — return at counter and mark review complete.",
  status: "PENDING",
  channel: "counter_upi",
  payment: { refundStatus: "PENDING_APPROVAL", channel: "counter_upi" },
  gatewayStatus: "awaiting_counter_return",
  createdAt: new Date("2026-08-01T10:00:00.000Z"),
};

const rawRazorpayRefund = {
  id: "refund_cancel_BUR-9900",
  orderId: "BUR-9900",
  branchId: "br_surat",
  razorpayPaymentId: "pay_live_counterparty_1",
  amountPaise: 50000,
  reason: "ORDER_CANCELLED_AFTER_PAYMENT",
  detail: "Cancelled after a server-confirmed Razorpay capture.",
  status: "PENDING",
  createdAt: new Date("2026-08-01T10:00:00.000Z"),
};

const renderPage = (refunds: RefundDetails[]) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <AdminRefundsPage initialRefunds={refunds} />
    </MemoryRouter>,
  );

describe("AdminRefundsPage — counter-UPI manual disposition", () => {
  it("keeps the safety contract intact: PENDING, no gateway id, not releasable", () => {
    const normalized = normalizeRefundDoc(rawCounterUpiRefund.id, rawCounterUpiRefund);
    const readiness = checkRefundReleaseReadiness(normalized);

    expect(normalized.status).toBe("PENDING");
    expect(normalized.paymentId).toBe("");
    expect(readiness.canRelease).toBe(false);
    expect(readiness.disabledReason).toContain("Missing gateway payment ID");
  });

  it("carries the channel marker into the live view model without touching the contract", () => {
    const normalized = normalizeRefundSnapshotDoc({
      id: rawCounterUpiRefund.id,
      data: () => rawCounterUpiRefund,
    });

    expect(normalized?.channel).toBe("counter_upi");
    expect(normalized?.paymentId).toBe("");
    expect(checkRefundReleaseReadiness(normalized!).canRelease).toBe(false);
  });

  it("shows a counter-return review with no gateway payout action", () => {
    const refund = normalizeRefundDoc(rawCounterUpiRefund.id, rawCounterUpiRefund);
    const actions = getRefundRowActions(refund);
    const html = renderPage([refund]);

    expect(actions.isManualCounterUpi).toBe(true);
    expect(actions.canApprove).toBe(false);
    expect(actions.canRetry).toBe(false);
    // A human decision is still possible; a gateway payout is not.
    expect(actions.canReject).toBe(true);

    expect(html).toContain("Return at counter (UPI)");
    expect(html).toContain("manual disposition");
    expect(html).toContain("Return the UPI at the counter, then mark this review complete");
    expect(html).toContain("Manual Disposition Required");
    expect(html).not.toContain("Approve Payout");
    expect(html).not.toContain("Retry Release");
    expect(html).not.toContain("/admin/payments/");
  });

  it("stays manual and blocks release even if a malformed doc carries a gateway id", () => {
    const base = normalizeRefundDoc(rawCounterUpiRefund.id, {
      ...rawCounterUpiRefund,
      razorpayPaymentId: "pay_live_x",
    });
    const malformed: RefundDetails = { ...base, channel: "counter_upi" };

    // Readiness alone would allow this row — the presentation gate must not.
    expect(checkRefundReleaseReadiness(malformed).canRelease).toBe(true);
    expect(isManualCounterUpiRefund(malformed)).toBe(true);

    const actions = getRefundRowActions(malformed);
    expect(actions.canApprove).toBe(false);
    expect(actions.canRetry).toBe(false);
    expect(renderPage([malformed])).not.toContain("Approve Payout");
  });

  it("leaves an UNKNOWN counter-UPI row in exactly one quarantined state", () => {
    const base = normalizeRefundDoc(rawCounterUpiRefund.id, {
      ...rawCounterUpiRefund,
      status: "NOT_A_STATUS",
    });
    const unknown: RefundDetails = { ...base, channel: "counter_upi" };
    const actions = getRefundRowActions(unknown);
    const html = renderPage([unknown]);

    expect(unknown.status).toBe("UNKNOWN");
    expect(isManualCounterUpiRefund(unknown)).toBe(false);
    expect(actions).toMatchObject({
      isQuarantined: true,
      isManualCounterUpi: false,
      canApprove: false,
      canReject: false,
      canRetry: false,
    });
    const states = [
      html.includes("Status unverified — refund quarantined"),
      html.includes("Return at counter (UPI)"),
    ];
    expect(states.filter(Boolean)).toHaveLength(1);
    expect(states[0]).toBe(true);
  });

  it("keeps the existing gateway actions on a real Razorpay refund row", () => {
    const refund = normalizeRefundDoc(rawRazorpayRefund.id, rawRazorpayRefund);
    const actions = getRefundRowActions(refund);
    const html = renderPage([refund]);

    expect(actions.canApprove).toBe(true);
    expect(actions.isManualCounterUpi).toBe(false);
    expect(html).toContain("Approve Payout");
    expect(html).toContain("Reject");
    expect(html).toContain("View Original Txn ID");
    expect(html).not.toContain("Return at counter (UPI)");
    expect(html).not.toContain("Manual Disposition Required");
  });
});
