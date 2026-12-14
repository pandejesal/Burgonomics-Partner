/**
 * Edge cases for the refund ledger projection:
 *  - money columns exclude quarantined (UNKNOWN) and withdrawn rows while the
 *    audit counts still include them,
 *  - a list made ONLY of those rows moves zero rupees,
 *  - missing amounts never produce NaN,
 *  - no row action is offered for UNKNOWN / WITHDRAWN / COMPLETED / REJECTED,
 *  - normalizeRefundStatus precedence between the raw status and the
 *    disposition audit row.
 *
 * The existing AdminRefundsPage suite covers the page render for UNKNOWN and
 * WITHDRAWN and the PENDING/FAILED controls; this file pins the pure contract.
 */
import { describe, expect, it } from "vitest";
import {
  calculateRefundMetrics,
  getRefundRowActions,
  isManualCounterUpiRefund,
  isOpenCounterReturn,
  paiseToRupeesInputValue,
  rupeesInputToPaise,
} from "./refundsView";
import { normalizeRefundDoc, normalizeRefundStatus } from "../services/adminRefundContract";

const base = {
  orderId: "BUR-EDGE-1",
  razorpayPaymentId: "pay_edge_1",
  reason: "fixture",
  customerName: "Fixture Customer",
};

const refund = (id: string, status: unknown, amountPaise: number | null, extra: Record<string, unknown> = {}) =>
  normalizeRefundDoc(id, { ...base, status, amountPaise, ...extra } as any);
const MIXED = [
  refund("rfnd_pending", "PENDING", 42000),
  refund("rfnd_completed", "COMPLETED", 15000),
  refund("rfnd_failed", "FAILED", 20000),
  refund("rfnd_rejected", "REJECTED", 30000),
  refund("rfnd_unknown", "PROCESSING", 50000),
  refund("rfnd_withdrawn", "WITHDRAWN", 42000, { withdrawReason: "fully_refunded" }),
];

describe("calculateRefundMetrics with mixed quarantined/withdrawn rows", () => {
  it("counts every row but keeps quarantined and withdrawn money out of every volume", () => {
    const metrics = calculateRefundMetrics(MIXED);

    // Counts include everything, including the two non-money rows.
    expect(metrics.totalCount).toBe(6);
    expect(metrics.unknownCount).toBe(1);
    expect(metrics.withdrawnCount).toBe(1);
    expect(metrics.pendingCount).toBe(1);
    expect(metrics.completedCount).toBe(1);
    expect(metrics.failedCount).toBe(1);
    expect(metrics.rejectedCount).toBe(1);

    // ₹420 pending + ₹150 gateway-accepted. Rejected (₹300), failed (₹200),
    // quarantined (₹500) and withdrawn (₹420) claims are not money that was
    // returned or is awaiting return, so they never inflate the total.
    expect(metrics.totalVolume).toBe(570);
    expect(metrics.totalVolume).not.toBe(1070); // would include rejected + failed
    expect(metrics.totalVolume).not.toBe(1570); // would include the quarantined row
    expect(metrics.totalVolume).not.toBe(1990); // would include both excluded rows

    expect(metrics.pendingVolume).toBe(420);
    expect(metrics.completedVolume).toBe(150);
    expect(metrics.gatewayAcceptedCount).toBe(1);
    expect(metrics.failedVolume).toBe(200);
    expect(metrics.rejectedVolume).toBe(300);
  });

  it("moves zero rupees for a ledger made only of quarantined and withdrawn rows", () => {
    const metrics = calculateRefundMetrics([
      refund("rfnd_only_unknown", "PROCESSING", 50000),
      refund("rfnd_only_withdrawn", "WITHDRAWN", 42000, { withdrawReason: "refund_history_ambiguous" }),
    ]);

    expect(metrics).toMatchObject({
      totalCount: 2,
      unknownCount: 1,
      withdrawnCount: 1,
      totalVolume: 0,
      pendingVolume: 0,
      completedVolume: 0,
      counterReturnedVolume: 0,
      counterOutstandingVolume: 0,
      failedVolume: 0,
      rejectedVolume: 0,
      unspecifiedAmountCount: 0,
    });
  });

  it("treats a missing amount as Unknown rather than NaN or zero-filled volume", () => {
    const metrics = calculateRefundMetrics([
      refund("rfnd_no_amount_pending", "PENDING", null),
      refund("rfnd_no_amount_unknown", "PROCESSING", null),
      refund("rfnd_no_amount_withdrawn", "WITHDRAWN", null),
    ]);

    expect(metrics.totalCount).toBe(3);
    expect(metrics.pendingCount).toBe(1);
    expect(metrics.unknownCount).toBe(1);
    expect(metrics.withdrawnCount).toBe(1);
    // A bucket with a null amount is Unknown (null), never a partial ₹ sum.
    expect(metrics.pendingVolume).toBeNull();
    expect(metrics.totalVolume).toBeNull();
    expect(metrics.completedVolume).toBe(0);
    expect(metrics.failedVolume).toBe(0);
    expect(metrics.rejectedVolume).toBe(0);
    // ... and the unknown amount is disclosed, not silently counted as ₹0.
    expect(metrics.unspecifiedAmountCount).toBe(3);
  });

  it("returns a zeroed ledger for an empty list", () => {
    expect(calculateRefundMetrics([])).toEqual({
      totalCount: 0,
      totalVolume: 0,
      pendingCount: 0,
      pendingVolume: 0,
      completedCount: 0,
      completedVolume: 0,
      gatewayAcceptedCount: 0,
      counterReturnedCount: 0,
      counterReturnedVolume: 0,
      counterOutstandingVolume: 0,
      failedCount: 0,
      failedVolume: 0,
      rejectedCount: 0,
      rejectedVolume: 0,
      withdrawnCount: 0,
      unknownCount: 0,
      unspecifiedAmountCount: 0,
    });
  });
});

describe("calculateRefundMetrics money volume", () => {
  it("excludes rejected and failed claim amounts from the total", () => {
    const metrics = calculateRefundMetrics([
      refund("rfnd_pending", "PENDING", 10000),
      refund("rfnd_completed", "COMPLETED", 20000),
      refund("rfnd_rejected", "REJECTED", 30000),
      refund("rfnd_failed", "FAILED", 40000),
    ]);

    expect(metrics.totalVolume).toBe(300); // ₹100 pending + ₹200 accepted
    expect(metrics.rejectedCount).toBe(1);
    expect(metrics.rejectedVolume).toBe(300);
    expect(metrics.failedCount).toBe(1);
    expect(metrics.failedVolume).toBe(400);
  });

  it("reports zero total money for a ledger of only rejected and failed claims", () => {
    const metrics = calculateRefundMetrics([
      refund("rfnd_rejected", "REJECTED", 30000),
      refund("rfnd_failed", "FAILED", 40000),
    ]);

    expect(metrics.totalVolume).toBe(0);
    expect(metrics.pendingVolume).toBe(0);
    expect(metrics.completedVolume).toBe(0);
  });

  it("never renders a partial sum for a bucket containing an unspecified amount", () => {
    const metrics = calculateRefundMetrics([
      refund("rfnd_pending_known", "PENDING", 10000),
      refund("rfnd_pending_unknown", "PENDING", null),
      refund("rfnd_completed", "COMPLETED", 5000),
    ]);

    expect(metrics.pendingVolume).toBeNull();
    expect(metrics.totalVolume).toBeNull();
    // The unaffected bucket still reports its exact figure.
    expect(metrics.completedVolume).toBe(50);
    expect(metrics.unspecifiedAmountCount).toBe(1);
  });
});

describe("calculateRefundMetrics counter-UPI returns", () => {
  const counterCompleted = (id: string, claim: number | null, outstanding: number) =>
    ({
      ...refund(id, "COMPLETED", claim),
      counterReturn: {
        returnedPaise: 12500,
        outstandingBeforePaise: 35000,
        outstandingPaise: outstanding,
        fullyReturned: outstanding === 0,
        returnMethod: "upi" as const,
      },
    });

  it("counts only the returned amount, never the full claim, and keeps it out of gateway-accepted", () => {
    const metrics = calculateRefundMetrics([
      counterCompleted("rfnd_counter_partial", 35000, 22500),
    ]);

    // The claim is ₹350 but only ₹125 was returned at the counter.
    expect(metrics.completedVolume).toBe(0);
    expect(metrics.gatewayAcceptedCount).toBe(0);
    expect(metrics.counterReturnedCount).toBe(1);
    expect(metrics.counterReturnedVolume).toBe(125);
    expect(metrics.counterOutstandingVolume).toBe(225);
    expect(metrics.totalVolume).toBe(125);
    expect(metrics.totalVolume).not.toBe(350);
  });

  it("adds returned counter money to gateway money exactly once", () => {
    const metrics = calculateRefundMetrics([
      refund("rfnd_gateway", "COMPLETED", 15000),
      counterCompleted("rfnd_counter_partial", 35000, 22500),
    ]);

    expect(metrics.completedVolume).toBe(150);
    expect(metrics.gatewayAcceptedCount).toBe(1);
    expect(metrics.counterReturnedVolume).toBe(125);
    expect(metrics.counterOutstandingVolume).toBe(225);
    expect(metrics.totalVolume).toBe(275); // ₹150 gateway + ₹125 counter
  });

  it("counts a fully returned counter row at its claim with nothing outstanding", () => {
    const metrics = calculateRefundMetrics([
      counterCompleted("rfnd_counter_full", 10000, 0),
    ]);

    expect(metrics.completedVolume).toBe(0);
    expect(metrics.counterReturnedVolume).toBe(100);
    expect(metrics.counterOutstandingVolume).toBe(0);
    expect(metrics.totalVolume).toBe(100);
  });
});

describe("getRefundRowActions exposes no money control for terminal/quarantined rows", () => {
  it.each([
    ["UNKNOWN", "PROCESSING", "unrecognized"],
    ["WITHDRAWN", "WITHDRAWN", "withdrawn"],
    ["COMPLETED", "COMPLETED", "already COMPLETED"],
    ["REJECTED", "REJECTED", "already REJECTED"],
  ])("offers no approve/retry/reject for %s", (_label, rawStatus, reasonSnippet) => {
    const row = refund(`rfnd_${String(_label).toLowerCase()}`, rawStatus, 42000);
    const actions = getRefundRowActions(row);

    expect(actions.canApprove).toBe(false);
    expect(actions.canRetry).toBe(false);
    expect(actions.canReject).toBe(false);
    // No control is rendered for these statuses, so no disabled label either.
    expect(actions.releaseDisabledLabel).toBeUndefined();
    expect(actions.releaseDisabledReason).toContain(reasonSnippet);
  });

  it("still exposes the controls for an actionable PENDING row (guard against a vacuous assertion)", () => {
    const actions = getRefundRowActions(refund("rfnd_guard_pending", "PENDING", 42000));
    expect(actions).toMatchObject({ canApprove: true, canReject: true, canRetry: false, isQuarantined: false, isWithdrawn: false });
  });
});

describe("COMPLETED partial counter return stays an open till return", () => {
  const partialCompleted = () =>
    ({
      ...refund("rfnd_partial_completed", "COMPLETED", 12500),
      counterReturn: {
        returnedPaise: 12500,
        outstandingBeforePaise: 35000,
        outstandingPaise: 22500,
        fullyReturned: false,
        returnMethod: "upi" as const,
      },
    });

  it("is open/manual with only the counter-return action, no gateway controls", () => {
    const row = partialCompleted();
    const actions = getRefundRowActions(row);
    expect(isOpenCounterReturn(row)).toBe(true);
    expect(isManualCounterUpiRefund(row)).toBe(true);
    expect(actions).toMatchObject({
      isOpenCounterReturn: true,
      isManualCounterUpi: true,
      canApprove: false,
      canReject: false,
      canRetry: false,
    });
  });

  it("is closed once fully returned, and a generic COMPLETED row stays closed", () => {
    const fully = {
      ...partialCompleted(),
      counterReturn: { ...partialCompleted().counterReturn!, outstandingPaise: 0, fullyReturned: true },
    };
    expect(isOpenCounterReturn(fully)).toBe(false);
    expect(isOpenCounterReturn(refund("rfnd_completed_generic", "COMPLETED", 15000))).toBe(false);
    expect(getRefundRowActions(fully).canApprove).toBe(false);
  });
});

describe("rupees input conversion (typed amount is rupees, converted once)", () => {
  it("converts whole and decimal rupees to exact paise", () => {
    expect(rupeesInputToPaise("500")).toBe(50000);
    expect(rupeesInputToPaise("500.50")).toBe(50050);
    expect(rupeesInputToPaise("500.5")).toBe(50050);
    expect(rupeesInputToPaise("0.01")).toBe(1);
    expect(rupeesInputToPaise(" 12.05 ")).toBe(1205);
  });

  it("rejects empty, zero, negative, non-numeric and sub-paise values", () => {
    for (const value of ["", "0", "0.00", "-5", "abc", "12.345", "1,000", ".5"]) {
      expect(rupeesInputToPaise(value), value).toBeNull();
    }
  });

  it("prefills the input in rupees from paise", () => {
    expect(paiseToRupeesInputValue(35000)).toBe("350.00");
    expect(paiseToRupeesInputValue(22500)).toBe("225.00");
    expect(paiseToRupeesInputValue(1)).toBe("0.01");
    expect(paiseToRupeesInputValue(null)).toBe("");
    expect(paiseToRupeesInputValue(undefined)).toBe("");
  });
});

describe("normalizeRefundStatus precedence", () => {
  it("keeps WITHDRAWN ahead of a rejected disposition", () => {
    expect(normalizeRefundStatus("WITHDRAWN", { decision: "REJECTED" })).toBe("WITHDRAWN");
    expect(normalizeRefundStatus(" withdrawn ", { decision: " rejected " })).toBe("WITHDRAWN");
  });

  it("keeps an explicit REJECTED status even with no disposition", () => {
    expect(normalizeRefundStatus("REJECTED")).toBe("REJECTED");
    expect(normalizeRefundStatus("rejected", undefined)).toBe("REJECTED");
    expect(normalizeRefundStatus("REJECTED", { decision: null })).toBe("REJECTED");
    expect(normalizeRefundStatus("REJECTED", { decision: "approved" })).toBe("REJECTED");
  });

  it("uses a rejected disposition as the audit truth when the status is missing or malformed", () => {
    expect(normalizeRefundStatus(undefined, { decision: "rejected" })).toBe("REJECTED");
    expect(normalizeRefundStatus(null, { decision: "REJECTED" })).toBe("REJECTED");
    expect(normalizeRefundStatus("PROCESSING", { decision: "rejected" })).toBe("REJECTED");
    expect(normalizeRefundStatus("", { decision: "rejected" })).toBe("REJECTED");
  });

  it("quarantines an unknown string or null status without a rejection disposition", () => {
    expect(normalizeRefundStatus("PROCESSING")).toBe("UNKNOWN");
    expect(normalizeRefundStatus("pending_review", { decision: "approved" })).toBe("UNKNOWN");
    expect(normalizeRefundStatus(null)).toBe("UNKNOWN");
    expect(normalizeRefundStatus(null, null)).toBe("UNKNOWN");
    // A non-object disposition cannot be read as a rejection.
    expect(normalizeRefundStatus(null, "rejected")).toBe("UNKNOWN");
  });
});
