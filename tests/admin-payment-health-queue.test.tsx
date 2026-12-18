// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression: AdminPaymentHealthPage counted the gateway retry queue with
 *   data.filter((d) => d.status === "UNRESOLVED")
 * over RAW `payment_discrepancies` documents. Every writer stores
 * `status: "needs_review"` (razorpay.service / webhookHandler parks /
 * reconciliation.ts) and the resolver stores "resolved"; "UNRESOLVED" is an
 * Admin-side display token produced only by mapServerDiscrepancy, which this
 * page never used.
 *
 * Effect: the retry-queue KPI read 0 during a live double-capture storm, and
 * "clear queue" reported "already empty" while unresolved rows were waiting.
 *
 * W5-R3-F1 adds the honesty contract: the same card was labelled "BULLMQ RETRY
 * QUEUE" and sat beside invented Redis/BullMQ/Postgres/cron claims. The KPI is
 * a Firestore discrepancy count, and the page must say so.
 */

const captured = vi.hoisted(() => ({
  rows: [] as any[],
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "usr_1", role: "brand_owner" } }),
}));
vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner", isDeveloper: true, admin: { fullName: "Dev" } }),
}));
vi.mock("@/admin/services/adminPaymentsService", () => ({
  DISCREPANCY_PAGE_LIMIT: 100,
  adminPaymentsService: {
    listenLiveDiscrepancies: (cb: (rows: any[]) => void) => {
      cb(captured.rows);
      return () => undefined;
    },
  },
}));
vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: { checkApiHealth: vi.fn(async () => ({ ok: true, latencyMs: 12 })) },
}));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("sonner", () => ({ toast: captured.toast }));

import { AdminPaymentHealthPage } from "../src/admin/pages/AdminPaymentHealthPage";
import {
  countUnresolvedDiscrepancies,
  SCHEDULED_PAYMENT_RECOVERY_JOBS,
} from "../src/admin/pages/AdminPaymentHealthPage";
import { readFileSync } from "node:fs";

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
        <AdminPaymentHealthPage />
      </MemoryRouter>,
    );
  });
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((button) =>
    (button.textContent ?? "").includes(text),
  ) as HTMLButtonElement | undefined;
}

beforeEach(() => {
  captured.rows = [];
  vi.clearAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("payment health retry queue counts real writer statuses", () => {
  it("counts needs_review rows (what the server actually writes)", () => {
    expect(
      countUnresolvedDiscrepancies([
        { status: "needs_review" },
        { status: "needs_review" },
        { status: "resolved" },
      ]),
    ).toBe(2);
  });

  it("does not count resolved rows", () => {
    expect(countUnresolvedDiscrepancies([{ status: "resolved" }])).toBe(0);
  });

  it("treats a missing status as unresolved (fail-visible, never silently zero)", () => {
    expect(countUnresolvedDiscrepancies([{ status: undefined }, {}])).toBe(2);
  });

  it("still understands the Admin display token if a mapper produced it", () => {
    expect(countUnresolvedDiscrepancies([{ status: "UNRESOLVED" }])).toBe(1);
  });

  it("renders the real unresolved count, not a permanent zero", async () => {
    captured.rows = [
      {
        id: "dis_1",
        orderId: "ord_1",
        razorpayPaymentId: "pay_1",
        reason: "SECOND_CAPTURE_MISMATCH",
        status: "needs_review",
        expectedPaise: 26000,
        actualPaise: 26000,
        createdAt: "2026-11-02T09:00:00.000Z",
      },
    ];
    const text = await renderPage();
    expect(text).not.toContain("NaN");
    expect(text).toContain("UNRESOLVED PAYMENT DISCREPANCIES");
    expect(text).toContain("1 items");
  });
});

describe("W5-R3-F1: the page names the platform that actually exists", () => {
  it("never labels the Firestore discrepancy count as a BullMQ retry queue", async () => {
    const text = await renderPage();
    expect(text).not.toMatch(/bullmq/i);
    expect(text).not.toContain("BULLMQ RETRY QUEUE");
    expect(text).not.toContain("Force Clear Retry Queue");
  });

  it("drops the invented Redis broker, worker pool, backoff and Postgres claims", async () => {
    const text = await renderPage();
    for (const falseClaim of [
      "Redis Broker Cluster",
      "5 workers configured",
      "Exponential Backoff",
      "Hourly Ledger Verification Sweep",
      "postgres",
    ]) {
      expect(text.toLowerCase()).not.toContain(falseClaim.toLowerCase());
    }
    // The old cron trigger was not even a valid expression.
    expect(text).not.toMatch(/\*\s*\/\s*60/);
  });

  it("states the no-cache truth SystemCacheTab already states", async () => {
    const text = await renderPage();
    expect(text).toContain("No cache layer (Redis or otherwise) is deployed");
  });

  it("names the real scheduled recovery jobs and admits the hourly ledger sweep does not exist", async () => {
    const text = await renderPage();
    for (const entry of SCHEDULED_PAYMENT_RECOVERY_JOBS) {
      expect(text).toContain(entry.job);
      expect(text).toContain(entry.cadence);
    }
    expect(text).toContain("No hourly Razorpay-versus-ledger comparison job is deployed");
    expect(text).toContain("payment_discrepancies");
  });

  it("re-checks the queue instead of claiming to clear it", async () => {
    captured.rows = [
      { id: "dis_1", status: "needs_review" },
      { id: "dis_2", status: "needs_review" },
      { id: "dis_3", status: "resolved" },
    ];
    const text = await renderPage();
    expect(text).toContain("2 items");

    const recheck = buttonByText("Re-check unresolved queue");
    expect(recheck).toBeDefined();

    await act(async () => {
      recheck!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(captured.toast.success).not.toHaveBeenCalled();
    expect(captured.toast.warning).toHaveBeenCalledWith(
      "Re-checked: 2 unresolved discrepancies remain.",
      expect.objectContaining({
        description: expect.stringContaining("no bulk-resolve yet"),
      }),
    );
    // A re-check never zeroes the measured count.
    expect((container.textContent ?? "").replace(/\s+/g, " ")).toContain("2 items");
  });
});

/**
 * W8-R3-F15 — the latency series was keyed `razorpay` while it holds the
 * Functions API ping, and the error card promised telemetry "once the
 * monitoring pipeline reports" — no such source exists.
 */
describe("payment health latency series and error card", () => {
  it("keys the series by apiPingMs and names it an API ping", () => {
    const source = readFileSync("src/admin/pages/AdminPaymentHealthPage.tsx", "utf8");
    expect(source).toContain("apiPingMs: latency");
    expect(source).toContain('dataKey="apiPingMs"');
    expect(source).not.toContain("razorpay: latency");
    expect(source).not.toContain('dataKey="razorpay"');
  });

  it("states that no error-rate source exists instead of promising a pipeline", async () => {
    const text = await renderPage();
    expect(text).toContain("no error-rate source exists in this stack");
    expect(text).not.toContain("monitoring pipeline reports");
  });
});
