/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W7-R3-F5 — the discrepancy listener reads a bounded page (100 rows), but the
 * page called it without its coverage callback, so:
 *
 *  • a full page's counts rendered as exact totals;
 *  • a page of 100 RESOLVED rows produced "LEDGER COHERENCE 100.00%", i.e. a
 *    clean, coherent ledger were older unresolved rows could exist;
 *  • "Scan Ledger" toasted "no unresolved discrepancies" from that same
 *    bounded snapshot.
 *
 * The page now consumes coverage: counts read "N+", coherence is NOT measured
 * on a capped page, and the scan can never report clean from a full page.
 */

const listener = vi.hoisted(() => ({
  onUpdate: null as null | ((rows: any[]) => void),
  onError: null as null | ((err: Error) => void),
  onCoverage: null as null | ((coverage: any) => void),
  limit: null as number | null,
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
}));

// The page imports the demo store as "./paymentsData"; from tests/ that
// specifier does not resolve, so the mock must use the same alias the page's
// module graph resolves ("@/admin/pages/paymentsData"). Asserted below via
// `subscribe`, so a silently unapplied mock cannot pass.
const paymentsMock = vi.hoisted(() => ({
  getDuplicates: vi.fn(() => []),
  subscribe: vi.fn(() => () => undefined),
  resolveDuplicate: vi.fn(),
}));

vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner" }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/admin/services/adminPaymentsService", () => ({
  DISCREPANCY_PAGE_LIMIT: 100,
  adminPaymentsService: {
    listenLiveDiscrepancies: (
      onUpdate: (rows: any[]) => void,
      onError: (err: Error) => void,
      limit: number,
      onCoverage?: (coverage: any) => void,
    ) => {
      listener.onUpdate = onUpdate;
      listener.onError = onError;
      listener.limit = limit;
      listener.onCoverage = onCoverage ?? null;
      return () => undefined;
    },
  },
}));
vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: { resolveDiscrepancy: vi.fn() },
}));
vi.mock("@/admin/pages/paymentsData", () => ({ paymentStorage: paymentsMock }));

import { AdminReconciliationPage } from "../src/admin/pages/AdminReconciliationPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

const text = () => (container.textContent ?? "").replace(/\s+/g, " ");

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

const resolvedRow = (index: number) => ({
  id: `disc_${index}`,
  orderId: `ord_${index}`,
  razorpayPaymentId: `pay_${index}`,
  reason: "AMOUNT_MISMATCH",
  status: "resolved",
  expectedPaise: 1000,
  actualPaise: 1000,
});

async function deliver(rows: any[], coverage: { limit: number; capped: boolean }) {
  await act(async () => {
    listener.onUpdate?.(rows);
    listener.onCoverage?.({ source: "payment_discrepancies", ...coverage });
  });
}

async function clickScan() {
  await act(async () => {
    const button = [...container.querySelectorAll("button")].find((candidate) =>
      (candidate.textContent ?? "").includes("Scan Ledger Discrepancies"),
    ) as HTMLButtonElement | undefined;
    expect(button).toBeTruthy();
    button!.click();
  });
}

beforeEach(() => {
  listener.onUpdate = null;
  listener.onError = null;
  listener.onCoverage = null;
  listener.limit = null;
  vi.clearAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("W7-R3-F5 — capped discrepancy page is a lower bound, never a clean ledger", () => {
  it("subscribes with the page limit AND a coverage callback", async () => {
    await renderPage();
    expect(listener.limit).toBe(100);
    expect(listener.onCoverage).toBeTypeOf("function");
    // The paymentsData mock resolved from tests/ (aliased path) actually
    // applies: the page's demo-store subscription went through it.
    expect(paymentsMock.subscribe).toHaveBeenCalledTimes(1);
  });

  it("a full page of resolved rows shows N+ counts, no coherence figure and no clean scan", async () => {
    await renderPage();
    await deliver(
      Array.from({ length: 100 }, (_, index) => resolvedRow(index)),
      { limit: 100, capped: true },
    );

    // Counts are lower bounds, not totals.
    expect(text()).toMatch(/UNRESOLVED DISCREPANCIES\s*0\+/);
    expect(text()).toMatch(/RESOLVED ALERTS\s*100\+/);
    expect(text()).toContain("the loaded page is capped at 100 rows; older rows may exist");
    // Coherence is not measured from a bounded page.
    expect(text()).toMatch(/LEDGER COHERENCE\s*—/);
    expect(text()).toContain("ledger coherence cannot be asserted");
    expect(text()).not.toContain("100.00%");

    await clickScan();

    const cleanToasts = toastMock.success.mock.calls.map((call) => String(call[0]));
    expect(cleanToasts.some((message) => message.includes("no unresolved"))).toBe(false);
    const warningToasts = toastMock.warning.mock.calls.map((call) => String(call[0]));
    expect(warningToasts.some((message) => message.includes("not a clean ledger result"))).toBe(
      true,
    );
  });

  it("an uncapped page stays exact and can report clean", async () => {
    await renderPage();
    await deliver(
      Array.from({ length: 12 }, (_, index) => resolvedRow(index)),
      { limit: 100, capped: false },
    );

    expect(text()).toMatch(/UNRESOLVED DISCREPANCIES\s*0(?!\+)/);
    expect(text()).toMatch(/RESOLVED ALERTS\s*12(?!\+)/);
    expect(text()).not.toContain("0+");
    expect(text()).not.toContain("12+");
    expect(text()).not.toContain("older rows may exist");
    expect(text()).toContain("100.00%");

    await clickScan();

    const cleanToasts = toastMock.success.mock.calls.map((call) => String(call[0]));
    expect(cleanToasts.some((message) => message.includes("no unresolved"))).toBe(true);
  });
});
