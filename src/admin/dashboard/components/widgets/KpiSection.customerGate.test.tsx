/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Customer insights read `users`, which firestore.rules grants only to brand
 * roles. The CustomerInsights widget already says "not available"; the KPI
 * strip must not contradict it with a real-looking `New Customers: 0` and a
 * link into the denied route.
 */

const session = vi.hoisted(() => ({
  role: "regional_manager" as string,
  capped: false,
  unavailable: false,
  orderCount: 25,
  aov: 5000,
  ordersCapped: false,
  prevOrderCount: 25,
  prevAov: 5000,
}));

vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "viewer", role: session.role } }),
}));

vi.mock("../../hooks/useDashboardData", () => {
  const now = 1_700_000_000_000;
  const query = (data: unknown) => ({
    data,
    isLoading: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: now,
    refetch: vi.fn(),
  });
  // The widget runs the selected window first and the shifted comparison
  // window second; only the former is the range renderSection passes.
  const CURRENT_FROM = "2026-11-01T00:00:00.000Z";
  const summary = () => ({
    revenue: {
      totalRevenuePaise: 125000,
      netRevenuePaise: 120000,
      refundsPaise: 5000,
      orderCount: session.orderCount,
      aov: session.aov,
      ordersCapped: session.ordersCapped,
    },
    customers: { newCustomers: 7, returningCustomers: 3, totalActive: 10 },
    customersAvailable:
      !session.unavailable &&
      (session.role === "brand_owner" || session.role === "developer"),
    customersCapped: session.capped,
    statusBreakdown: [
      { status: "COMPLETED", count: 20 },
      { status: "CANCELLED", count: 2 },
    ],
  });
  const prevSummary = () => ({
    revenue: {
      totalRevenuePaise: 125000,
      orderCount: session.prevOrderCount,
      aov: session.prevAov,
    },
    customers: { newCustomers: 7, returningCustomers: 3, totalActive: 10 },
    customersAvailable: true,
    customersCapped: false,
    statusBreakdown: [
      { status: "COMPLETED", count: 20 },
      { status: "CANCELLED", count: 2 },
    ],
  });
  return {
    useAnalyticsSummary: vi.fn((range?: { from?: string }) =>
      query(range?.from === CURRENT_FROM ? summary() : prevSummary()),
    ),
    useLiveCounts: vi.fn(() => query({ ordersActive: 4, storesActive: 2 })),
    useRevenueSeries: vi.fn(() => query([])),
    useOrderSeries: vi.fn(() => query([])),
  };
});

import { KpiSection, NEW_CUSTOMERS_CAPTION } from "./KpiSection";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  session.role = "regional_manager";
  session.capped = false;
  session.unavailable = false;
  session.orderCount = 25;
  session.aov = 5000;
  session.ordersCapped = false;
  session.prevOrderCount = 25;
  session.prevAov = 5000;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderSection(storeId?: string) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <KpiSection
          dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }}
          storeId={storeId}
        />
      </MemoryRouter>,
    ),
  );
}

function customerCard(): HTMLElement | null {
  return [...host.querySelectorAll("a,div")].find((node) =>
    (node.textContent ?? "").includes("New Customers") &&
    (node.className ?? "").includes("rounded-[20px]"),
  ) as HTMLElement | null;
}

describe("KpiSection customer KPI availability", () => {
  it("regional role sees the unavailable label and no customers link", async () => {
    session.role = "regional_manager";
    await renderSection();

    expect(host.querySelector('a[href="/admin/customers"]')).toBeNull();
    const card = customerCard();
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("Not available for your role");
    expect(card!.textContent).toContain("—");
    expect(card!.textContent).not.toContain("New Customers0");
  });

  it("brand owner sees the real number and the customers link", async () => {
    session.role = "brand_owner";
    await renderSection();

    const link = host.querySelector<HTMLAnchorElement>('a[href="/admin/customers"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toContain("New Customers");
    expect(link!.textContent).toContain("7");
    expect(link!.textContent).not.toContain("Not available for your role");
  });

  it("developer is a brand role and keeps the same customer link", async () => {
    session.role = "developer";
    await renderSection();

    const link = host.querySelector<HTMLAnchorElement>('a[href="/admin/customers"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toContain("7");
  });

  it("always captions New Customers as rolling 7-day brand-wide, with no store selected", async () => {
    session.role = "brand_owner";
    session.capped = false;
    await renderSection();

    expect(customerCard()!.textContent).toContain(NEW_CUSTOMERS_CAPTION);
  });

  it("keeps the same caption when a store is selected (the metric ignores the outlet)", async () => {
    session.role = "brand_owner";
    session.capped = false;
    await renderSection("str_001");

    expect(customerCard()!.textContent).toContain(NEW_CUSTOMERS_CAPTION);
  });

  it("marks a capped customer directory as a lower bound", async () => {
    session.role = "brand_owner";
    session.capped = true;
    await renderSection();

    const text = customerCard()!.textContent ?? "";
    expect(text).toContain("≥ 7");
    expect(text).toContain("capped at 500 accounts");
    session.capped = false;
  });

  it("brand role with a failed users read gets failure copy, not a role restriction", async () => {
    session.role = "brand_owner";
    session.unavailable = true;
    await renderSection();

    const card = customerCard();
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("Customer data unavailable (read failed)");
    expect(card!.textContent).not.toContain("Not available for your role");
  });

  it("renders an em dash for AOV when no order was counted, with no % trend chip", async () => {
    session.role = "brand_owner";
    session.orderCount = 0;
    session.aov = 0;
    // A real previous AOV: without zero-order gating this would show -100%.
    session.prevAov = 5000;
    await renderSection();

    const aovCard = host.querySelector('a[href="/admin/analytics-hub"]');
    expect(aovCard).not.toBeNull();
    expect(aovCard!.textContent).toContain("Avg Order Value");
    expect(aovCard!.textContent).toContain("—");
    expect(aovCard!.textContent).not.toContain("₹0.00");
    expect(aovCard!.textContent).not.toContain("%");
  });

  it("keeps the real AOV trend when at least one order was counted", async () => {
    session.role = "brand_owner";
    session.orderCount = 25;
    session.aov = 5000;
    session.prevAov = 4000;
    await renderSection();

    const aovCard = host.querySelector('a[href="/admin/analytics-hub"]');
    expect(aovCard!.textContent).toContain("25%");
  });

  it("does not bound AOV when the orders read is capped, while revenue and orders stay bounded", async () => {
    session.role = "brand_owner";
    session.ordersCapped = true;
    session.orderCount = 25;
    session.aov = 5000;
    await renderSection();

    const aovCard = host.querySelector('a[href="/admin/analytics-hub"]');
    expect(aovCard).not.toBeNull();
    expect(aovCard!.textContent).toContain("₹50.00");
    // AOV is a ratio: a capped read gives it no monotone lower bound.
    expect(aovCard!.textContent).not.toContain("≥");
    expect(aovCard!.textContent).toContain("not exact");

    const revenueCard = host.querySelector('a[href="/admin/payments"]');
    expect(revenueCard!.textContent).toContain("≥");
    const ordersCard = host.querySelector('a[href="/admin/orders"]');
    expect(ordersCard!.textContent).toContain("≥");
  });

  it("does not title a past window Today's", async () => {
    session.role = "brand_owner";
    await renderSection();

    // The rendered range is a fixed November window, never today's IST day.
    expect(host.textContent).not.toContain("Today's Revenue");
    expect(host.textContent).not.toContain("Today's Orders");
    expect(host.textContent).toContain("Revenue");
  });
});
