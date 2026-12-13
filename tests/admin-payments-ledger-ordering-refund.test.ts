import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * Regressions for two payments-ledger defects:
 * 1. Scoped merge ordered rows by raw display-string comparison, so
 *    "Unknown (unparsed timestamp…)" rows (U > digit) sorted FIRST in the
 *    newest-first merge and could displace dated captures when the merged
 *    page was sliced to the cap — with coverage still reporting uncapped.
 * 2. Aggregate refund status returned the first unsettled marker found, so
 *    the same order read PENDING or FAILED depending on candidate order.
 * Plus coverage honesty: the page notice claimed a live listener on the
 * unwritten Firestore `payments` collection, long after the ledger moved
 * to deriving rows from `orders`.
 */

vi.mock("@/core/config/firebase", () => ({ db: {} }));
vi.mock("@/config/firebase", () => ({ app: {}, auth: {}, db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, path: string) => ({ path }),
  query: (ref: unknown, ...constraints: unknown[]) => ({ ref, constraints }),
  where: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  onSnapshot: vi.fn(),
}));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: { getState: () => ({ user: { id: "u1", role: "brand_owner" } }) },
}));

import {
  deriveAggregateRefundStatus,
  mergePaymentLedgerPages,
} from "@/admin/services/adminPaymentsService";
import type { TransactionDetails } from "@/admin/pages/paymentsData";

const row = (id: string, createdAt: string): TransactionDetails =>
  ({
    id,
    orderId: `ord_${id}`,
    amountPaise: 10000,
    currency: "INR",
    gateway: "razorpay",
    gatewayPaymentId: "",
    status: "CAPTURED",
    verificationStatus: "VERIFIED",
    createdAt,
    capturedAt: null,
    customer: { name: "Unknown customer", email: "", phone: "" },
    store: { id: "s1", name: "Unknown store" },
    timeline: [],
    metadata: {},
    signature: "",
    webhookEvents: [],
    refunds: [],
    auditLogs: [],
  }) as TransactionDetails;

describe("mergePaymentLedgerPages ordering and limits", () => {
  it("sorts by parsed time newest-first and puts undated rows last", () => {
    const undated = row("pay_undated", "Unknown (unparsed timestamp: 2026-13-40)");
    const older = row("pay_older", "2026-11-02T09:00:00.000Z");
    const newer = row("pay_newer", "2026-11-03T09:00:00.000Z");
    const { rows, truncated } = mergePaymentLedgerPages(
      [[undated, older], [newer]],
      200,
    );
    expect(rows.map((r) => r.id)).toEqual(["pay_newer", "pay_older", "pay_undated"]);
    expect(truncated).toBe(false);
  });

  it("keeps the newest dated captures when trimmed, and flags truncation", () => {
    const undated = row("pay_undated", "Unknown");
    const newest = row("pay_newest", "2026-11-03T09:00:00.000Z");
    const middle = row("pay_middle", "2026-11-02T09:00:00.000Z");
    // Two chunks each under the cap, but merged past it: no chunk capped,
    // yet an older loaded row is trimmed and must be reported truncated.
    const { rows, truncated } = mergePaymentLedgerPages(
      [[newest, undated], [middle]],
      2,
    );
    expect(rows.map((r) => r.id)).toEqual(["pay_newest", "pay_middle"]);
    expect(truncated).toBe(true);
  });

  it("tie-breaks equal timestamps deterministically by id", () => {
    const a = row("pay_a", "2026-11-02T09:00:00.000Z");
    const b = row("pay_b", "2026-11-02T09:00:00.000Z");
    const forward = mergePaymentLedgerPages([[a, b]], 200).rows.map((r) => r.id);
    const reverse = mergePaymentLedgerPages([[b, a]], 200).rows.map((r) => r.id);
    expect(forward).toEqual(reverse);
  });
});

describe("deriveAggregateRefundStatus precedence", () => {
  it("resolves conflicting pending+failed markers deterministically (FAILED)", () => {
    expect(deriveAggregateRefundStatus(["pending", "failed"])).toBe("FAILED");
    expect(deriveAggregateRefundStatus(["failed", "pending"])).toBe("FAILED");
    expect(deriveAggregateRefundStatus(["refunded", "refund_pending", "failed"])).toBe(
      "FAILED",
    );
  });

  it("never reports settled money while an unsettled marker exists", () => {
    expect(deriveAggregateRefundStatus(["refunded", "pending"])).toBe("PENDING");
    expect(deriveAggregateRefundStatus(["refunded"], true)).toBe("PENDING");
    expect(deriveAggregateRefundStatus(["failed"], true)).toBe("FAILED");
  });

  it("keeps single-marker classifications unchanged", () => {
    expect(deriveAggregateRefundStatus(["partially_refunded"])).toBe("COMPLETED");
    expect(deriveAggregateRefundStatus(["refund_pending"])).toBe("PENDING");
    expect(deriveAggregateRefundStatus(["gateway_failed"])).toBe("UNKNOWN");
    expect(deriveAggregateRefundStatus([])).toBe("UNKNOWN");
  });
});

describe("AdminPaymentsPage coverage honesty", () => {
  it("does not claim the ledger listens on the unwritten payments collection", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/admin/pages/AdminPaymentsPage.tsx"),
      "utf8",
    );
    expect(source).not.toContain("only a server payment writer can fill");
    expect(source).toContain("orders</span> collection");
  });
});
