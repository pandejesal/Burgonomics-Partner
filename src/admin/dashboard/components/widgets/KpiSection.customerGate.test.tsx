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

const session = vi.hoisted(() => ({ role: "regional_manager" as string }));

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
  const summary = () => ({
    revenue: { totalRevenuePaise: 125000, netRevenuePaise: 120000, refundsPaise: 5000, orderCount: 25, aov: 5000 },
    customers: { newCustomers: 7, returningCustomers: 3, totalActive: 10 },
    customersAvailable: session.role === "brand_owner" || session.role === "developer",
    statusBreakdown: [
      { status: "COMPLETED", count: 20 },
      { status: "CANCELLED", count: 2 },
    ],
  });
  return {
    useAnalyticsSummary: vi.fn(() => query(summary())),
    useLiveCounts: vi.fn(() => query({ ordersActive: 4, storesActive: 2 })),
    useRevenueSeries: vi.fn(() => query([])),
    useOrderSeries: vi.fn(() => query([])),
  };
});

import { KpiSection } from "./KpiSection";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderSection() {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <KpiSection dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />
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
});
