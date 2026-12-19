/** @vitest-environment jsdom */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  live: {} as Record<string, unknown>,
  analytics: {} as Record<string, unknown>,
}));

vi.mock("../../hooks/useDashboardData", () => ({
  useLiveCounts: () => ({
    data: state.live,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useAnalyticsSummary: () => ({
    data: state.analytics,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

import { LiveOperations } from "./LiveOperations";

const range = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" };

const render = () => renderToStaticMarkup(<LiveOperations dateRange={range} />);

/** The rendered value of the Payment Pending gauge. */
function paymentPendingValue(html: string): string {
  const afterLabel = html.split("Payment Pending")[1] ?? "";
  return afterLabel.match(/<span[^>]*>([^<]*)<\/span>/)?.[1] ?? "";
}

/** The markup after the Refund Pending label (it is the last gauge rendered). */
function refundPendingSegment(html: string): string {
  return html.split("Refund Pending")[1] ?? "";
}

beforeEach(() => {
  state.live = {};
  state.analytics = { statusBreakdown: [], revenue: {} };
});

describe("LiveOperations source availability", () => {
  it("renders Unavailable instead of 0, and no green Live pulse, when a money source failed", () => {
    state.live = {
      paymentsAvailable: false,
      refundsAvailable: false,
      paymentBacklogAvailable: false,
      petpoojaBacklogAvailable: false,
      paymentWebhooksPending: 0,
      petpoojaWebhooksPending: 0,
      refundsPendingCount: 0,
    };

    const html = render();

    expect(html).toContain("Partial live view");
    expect(html).toContain(">—<");
    // The green animated pulse is the "everything is live" claim; it must go.
    expect(html).not.toContain("animate-ping");
    expect(html).not.toContain("Refreshes continuously every 10 seconds");
  });

  it("keeps the green Live pulse and a real zero when every source succeeded", () => {
    state.live = {
      paymentsAvailable: true,
      refundsAvailable: true,
      paymentBacklogAvailable: true,
      petpoojaBacklogAvailable: true,
      paymentWebhooksPending: 0,
      petpoojaWebhooksPending: 0,
      refundsPendingCount: 0,
    };

    const html = render();

    expect(html).toContain("animate-ping");
    expect(html).not.toContain("Partial live view");
    expect(html).not.toContain(">—<");
  });

  it("gates Payment Pending on the payment backlog source, not the captured ledger", () => {
    state.live = {
      // The captured-payment ledger is readable, but the pending-backlog
      // source is not: its gauge must be "—", not a fabricated 0.
      paymentsAvailable: true,
      refundsAvailable: true,
      paymentBacklogAvailable: false,
      petpoojaBacklogAvailable: true,
      paymentWebhooksPending: 9,
      petpoojaWebhooksPending: 0,
      refundsPendingCount: 0,
    };

    const html = render();

    expect(html).toContain("Partial live view");
    expect(html).not.toContain("animate-ping");
    expect(paymentPendingValue(html)).toBe("—");
  });

  it("keeps a real bounded Payment Pending count when only the captured ledger failed", () => {
    state.live = {
      // The ledger read failed, but the backlog source answered: the pending
      // gauge is real (and bounded), and only the header is degraded.
      paymentsAvailable: false,
      refundsAvailable: true,
      paymentBacklogAvailable: true,
      petpoojaBacklogAvailable: true,
      paymentWebhooksPending: 42,
      paymentBacklogCapped: true,
      petpoojaWebhooksPending: 0,
      refundsPendingCount: 0,
    };

    const html = render();

    expect(html).toContain("Partial live view");
    expect(html).not.toContain("animate-ping");
    expect(paymentPendingValue(html)).toBe("≥42");
    expect(html).toContain("Bounded read: at least this value");
    // No gauge is unavailable in this case.
    expect(html).not.toContain(">—<");
  });

  it("labels a capped backlog as a lower bound", () => {
    state.live = {
      paymentsAvailable: true,
      refundsAvailable: true,
      paymentBacklogAvailable: true,
      petpoojaBacklogAvailable: true,
      paymentWebhooksPending: 100,
      paymentBacklogCapped: true,
      petpoojaWebhooksPending: 0,
      refundsPendingCount: 0,
    };

    const html = render();

    expect(html).toContain("≥100");
  });

  it("labels status counts from a capped orders read", () => {
    state.analytics = {
      statusBreakdown: [{ status: "PLACED", count: 12 }],
      revenue: { ordersCapped: true },
    };

    const html = render();

    expect(html).toContain("≥12");
  });

  it("does not label Petpooja Pending as bounded when the backlog source failed", () => {
    state.live = {
      paymentsAvailable: true,
      refundsAvailable: true,
      paymentBacklogAvailable: true,
      petpoojaBacklogAvailable: false,
      paymentWebhooksPending: 0,
      // The cap flag can still arrive from a capped orders read even though
      // the Petpooja backlog source itself failed and its gauge has no value.
      petpoojaWebhooksPending: 5,
      petpoojaBacklogCapped: true,
      refundsPendingCount: 0,
    };

    const html = render();
    const segment = (html.split("Petpooja Pending")[1] ?? "").split("Refund Pending")[0];

    expect(segment).toContain(">—<");
    expect(segment).not.toContain("Bounded read");
  });

  it("does not label Refund Pending as bounded when the refunds source failed", () => {
    state.live = {
      paymentsAvailable: true,
      refundsAvailable: false,
      paymentBacklogAvailable: true,
      petpoojaBacklogAvailable: true,
      paymentWebhooksPending: 0,
      petpoojaWebhooksPending: 0,
      // The cap can be inherited from the capped orders read even though the
      // refunds read itself failed and its gauge has no value.
      refundsCapped: true,
      refundsPendingCount: 5,
    };

    const html = render();
    const segment = refundPendingSegment(html);

    expect(segment).toContain(">—<");
    expect(segment).not.toContain("Bounded read");
  });

  it("keeps the bounded mark on Refund Pending when the refunds source answered", () => {
    state.live = {
      paymentsAvailable: true,
      refundsAvailable: true,
      paymentBacklogAvailable: true,
      petpoojaBacklogAvailable: true,
      paymentWebhooksPending: 0,
      petpoojaWebhooksPending: 0,
      refundsCapped: true,
      refundsPendingCount: 5,
    };

    const html = render();
    const segment = refundPendingSegment(html);

    expect(segment).toContain("≥5");
    expect(segment).toContain("Bounded read: at least this value");
  });
});
