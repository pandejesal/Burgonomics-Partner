import { describe, expect, it, vi } from "vitest";

/**
 * P1: a REJECTED `refundObligation` (human-decided) must not outrank a
 * settled refund. Once `refundStatus`/`refundedTotalPaise` prove settlement,
 * returned money is COMPLETED — otherwise it rendered FAILED and settled
 * outflow was understated. A genuine gateway failure still outranks.
 * Also pins the capped-coverage sentence the regionalScope test expects.
 */

vi.mock("@/core/config/firebase", () => ({ db: {} }));
vi.mock("@/config/firebase", () => ({ app: {}, auth: {}, db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})),
  query: vi.fn((ref: unknown, ...constraints: unknown[]) => ({ ref, constraints })),
  where: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  onSnapshot: vi.fn(),
}));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: { getState: () => ({ user: { role: "brand_owner" } }) },
}));

import {
  deriveAggregateRefundStatus,
  describePaymentLedgerCoverage,
  normalizeOrderPaymentDoc,
} from "./adminPaymentsService";

const doc = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  data: () => ({
    branchId: "branch_t1",
    branchName: "Bandra West",
    customerName: "Asha Rao",
    pricing: { grandTotal: 260 },
    payment: {
      status: "completed",
      razorpayPaymentId: "pay_live_1",
      capturedAmountPaise: 26000,
      verifiedAt: "2026-11-02T09:10:00.000Z",
    },
    createdAt: "2026-11-02T09:00:00.000Z",
    ...over,
  }),
});

describe("deriveAggregateRefundStatus: rejected obligation vs settled refund", () => {
  it("settled word outranks a REJECTED obligation (either candidate order)", () => {
    expect(deriveAggregateRefundStatus(["refunded", "REJECTED"])).toBe("COMPLETED");
    expect(deriveAggregateRefundStatus(["REJECTED", "partially_refunded"])).toBe("COMPLETED");
  });

  it("a genuine gateway failure still outranks a settled word", () => {
    expect(deriveAggregateRefundStatus(["refunded", "failed"])).toBe("FAILED");
  });

  it("REJECTED with no settled proof is still FAILED; pending still outranks settled", () => {
    expect(deriveAggregateRefundStatus(["rejected"])).toBe("FAILED");
    expect(deriveAggregateRefundStatus(["refunded", "refund_pending"])).toBe("PENDING");
  });
});

describe("normalizeOrderPaymentDoc: settled refund with REJECTED obligation", () => {
  it("fully refunded order stays REFUNDED with COMPLETED outflow", () => {
    const row = normalizeOrderPaymentDoc(
      doc("ord_full", {
        refundStatus: "refunded",
        refundedTotalPaise: 26000,
        refundObligation: { status: "REJECTED" },
      }),
    );
    expect(row?.status).toBe("REFUNDED");
    expect(row?.refunds[0]).toMatchObject({ amountPaise: 26000, status: "COMPLETED" });
  });

  it("partially refunded order stays PARTIALLY_REFUNDED with COMPLETED outflow", () => {
    const row = normalizeOrderPaymentDoc(
      doc("ord_part", {
        refundStatus: "partially_refunded",
        refundedTotalPaise: 10000,
        refundObligation: { status: "REJECTED" },
      }),
    );
    expect(row?.status).toBe("PARTIALLY_REFUNDED");
    expect(row?.refunds[0]).toMatchObject({ amountPaise: 10000, status: "COMPLETED" });
  });

  it("control: gateway-failed refund is still not reported as money returned", () => {
    const row = normalizeOrderPaymentDoc(
      doc("ord_gwfail", {
        refundStatus: "refunded",
        refundedTotalPaise: 26000,
        gatewayRefundStatus: "failed",
        refundObligation: { status: "REJECTED" },
      }),
    );
    expect(row?.status).toBe("CAPTURED");
    expect(row?.refunds[0]).toMatchObject({ amountPaise: 26000, status: "FAILED" });
  });
});

describe("describePaymentLedgerCoverage capped statement", () => {
  it("states the cap was reached and older chunk orders were not loaded", () => {
    const capped = describePaymentLedgerCoverage(2, true);
    expect(capped.capped).toBe(true);
    expect(capped.statement).toMatch(/Read cap reached/);
    expect(capped.statement).toMatch(/older orders in that chunk were not loaded/);
    expect(capped.statement).toMatch(/may be missing/);
    expect(capped.statement).not.toMatch(/Derived from up to the 2 most recent/);
    expect(describePaymentLedgerCoverage(200).statement).not.toMatch(/Read cap reached/);
  });
});
