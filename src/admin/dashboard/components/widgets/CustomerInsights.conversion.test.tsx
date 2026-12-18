/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P1: the conversion-rate card hardcoded "68.4%" and rendered it as measured.
 * The analytics summary carries cohort counts only (no funnel denominator),
 * so the card must say "— / Not measured" and never a fabricated percentage.
 */

vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "owner", role: "brand_owner" } }),
}));

vi.mock("../../hooks/useDashboardData", () => {
  const query = (data: unknown) => ({
    data,
    isLoading: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: 1_700_000_000_000,
    refetch: vi.fn(),
  });
  return {
    useAnalyticsSummary: vi.fn(() =>
      query({
        revenue: { totalRevenuePaise: 0, netRevenuePaise: 0, refundsPaise: 0, orderCount: 0, aov: 0 },
        customers: { newCustomers: 7, returningCustomers: 3, totalActive: 10 },
        customersAvailable: true,
      }),
    ),
  };
});

import { CustomerInsights } from "./CustomerInsights";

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

describe("CustomerInsights conversion rate", () => {
  it("shows an honest em dash / Not measured instead of a hardcoded percentage", async () => {
    await act(async () =>
      root.render(
        <CustomerInsights dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />,
      ),
    );

    const text = host.textContent ?? "";
    expect(text).not.toContain("68.4%");
    expect(text).toContain("Conversion rate");
    expect(text).toContain("—");
    expect(text).toContain("Not measured");
    // Real cohort counts still render.
    expect(text).toContain("7 (70%)");
  });

  it("labels the age-based cohort truthfully instead of calling it repeat rate", async () => {
    await act(async () =>
      root.render(
        <CustomerInsights dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />,
      ),
    );

    const text = host.textContent ?? "";
    // 3 of 10 accounts are older than 7 days: an account-age share, not a
    // repeat-purchase rate.
    expect(text).toContain("Existing accounts (>7d)");
    expect(text).toContain("3 (30%)");
    expect(text).toContain("Accounts > 7 days");
    expect(text).not.toContain("Repeat Rate");
    expect(text).not.toContain("Returning");
  });
});
