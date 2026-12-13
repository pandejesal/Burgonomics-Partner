import { describe, it, expect, vi } from "vitest";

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

import { isUncertainRefundError as refundsUncertain } from "./AdminRefundsPage";
import { isUncertainRefundError as ordersUncertain } from "./AdminOrdersPage";
import { isUncertainRefundError as orderDetailUncertain } from "../../pages/OrderDetailPage";
import {
  isUncertainRefundError as ticketUncertain,
  ticketRefundErrorMessage,
  ticketRefundSuccessMessage,
} from "../../pages/TicketDetailPage";

// Verbatim server shape: uncertain.code = "REFUND_RECONCILIATION_REQUIRED"
// (functions razorpay.service.ts, claim retained — money may have moved).
const uncertainByCode = Object.assign(new Error("Refund gateway failed"), {
  code: "REFUND_RECONCILIATION_REQUIRED",
  status: 409,
});
const uncertainByMessage = new Error(
  "Refund outcome is uncertain for order BUR-1 — do not retry with a new key; reconcile before issuing another refund.",
);
const provenRejection = Object.assign(new Error("Refund failed: bad request"), {
  code: "REFUND_GATEWAY_FAILED",
  status: 502,
});

describe("refund outcome honesty — uncertain failures never claim no money moved", () => {
  it.each([
    ["AdminRefundsPage", refundsUncertain],
    ["AdminOrdersPage", ordersUncertain],
    ["OrderDetailPage", orderDetailUncertain],
    ["TicketDetailPage", ticketUncertain],
  ])("%s flags the server reconciliation code and message", (_name, isUncertain) => {
    expect(isUncertain(uncertainByCode)).toBe(true);
    expect(isUncertain(uncertainByMessage)).toBe(true);
    // AdminRefundsPage receives only the message string from its release path.
    expect(isUncertain(uncertainByMessage.message)).toBe(true);
    expect(isUncertain("REFUND_RECONCILIATION_REQUIRED")).toBe(true);
  });

  it.each([
    ["AdminRefundsPage", refundsUncertain],
    ["AdminOrdersPage", ordersUncertain],
    ["OrderDetailPage", orderDetailUncertain],
    ["TicketDetailPage", ticketUncertain],
  ])("%s keeps proven rejections and unknowns out of the uncertain branch", (_name, isUncertain) => {
    expect(isUncertain(provenRejection)).toBe(false);
    expect(isUncertain(new Error("Network unreachable"))).toBe(false);
    expect(isUncertain(undefined)).toBe(false);
    expect(isUncertain(null)).toBe(false);
  });

  it("TicketDetailPage error copy says outcome uncertain — reconcile, not no money moved", () => {
    const msg = ticketRefundErrorMessage(uncertainByCode);
    expect(msg).toContain("outcome uncertain — reconcile");
    expect(msg).not.toContain("no money moved");
    // Proven failures keep their server message / fallback.
    expect(ticketRefundErrorMessage(provenRejection)).toBe("Refund failed: bad request");
    expect(ticketRefundErrorMessage("boom")).toContain("no money moved");
  });

  it("TicketDetailPage branches pending gateway refunds away from executed", () => {
    const pendingFull = ticketRefundSuccessMessage("full", undefined, {
      refundId: "rfnd_p",
      status: "pending",
    });
    expect(pendingFull).toContain("pending");
    expect(pendingFull).toContain("rfnd_p");
    expect(pendingFull).not.toContain("executed");

    const pendingPartial = ticketRefundSuccessMessage("partial", 250, {
      id: "rfnd_p2",
      status: "PENDING",
    });
    expect(pendingPartial).toContain("₹250");
    expect(pendingPartial).toContain("pending");
    expect(pendingPartial).not.toContain("executed");

    const processed = ticketRefundSuccessMessage("full", undefined, {
      refundId: "rfnd_ok",
      status: "processed",
    });
    expect(processed).toContain("executed");
    expect(processed).not.toContain("pending");
  });
});
