/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P1: the conversion-rate card hardcoded "68.4%" and rendered it as measured.
 * The analytics summary carries cohort counts only (no funnel denominator),
 * so the card must say "— / Not measured" and never a fabricated percentage.
 */

const auth = vi.hoisted(() => ({ role: "brand_owner" as string }));

vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "owner", role: auth.role } }),
}));

const insight = vi.hoisted(() => ({
  value: { newCustomers: 7, returningCustomers: 3, totalActive: 10 } as {
    newCustomers: number;
    returningCustomers: number;
    totalActive: number;
    undatedAccounts?: number;
  },
  capped: false,
  available: true,
  error: false,
}));

vi.mock("../../hooks/useDashboardData", () => {
  const query = (data: unknown) => ({
    data,
    isLoading: false,
    isError: insight.error,
    isFetching: false,
    dataUpdatedAt: 1_700_000_000_000,
    refetch: vi.fn(),
  });
  return {
    useAnalyticsSummary: vi.fn(() =>
      query(
        insight.error
          ? undefined
          : {
              revenue: { totalRevenuePaise: 0, netRevenuePaise: 0, refundsPaise: 0, orderCount: 0, aov: 0 },
              customers: insight.value,
              customersAvailable: insight.available,
              customersCapped: insight.capped,
            },
      ),
    ),
  };
});

import { CustomerInsights } from "./CustomerInsights";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  insight.value = { newCustomers: 7, returningCustomers: 3, totalActive: 10 };
  insight.capped = false;
  insight.available = true;
  insight.error = false;
  auth.role = "brand_owner";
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

  it("renders a real 0 total for an empty directory instead of a 1 fallback", async () => {
    insight.value = { newCustomers: 0, returningCustomers: 0, totalActive: 0 };
    await act(async () =>
      root.render(
        <CustomerInsights dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />,
      ),
    );

    const total = host.querySelector(".text-lg.font-black.font-mono");
    expect(total?.textContent).toBe("0");
    expect(host.textContent).toContain("Total accounts");
    expect(host.textContent).not.toContain("Total Active");
    // Percentages still use the never-zero denominator.
    expect(host.textContent).toContain("0 (0%)");
  });

  it("discloses a capped customer directory as a lower bound", async () => {
    insight.capped = true;
    await act(async () =>
      root.render(
        <CustomerInsights dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />,
      ),
    );

    expect(host.textContent).toContain("User directory capped at 500 accounts");
    expect(host.textContent).toContain("lower bound");
  });

  it("discloses accounts with no creation time instead of leaving the shares short", async () => {
    insight.value = {
      newCustomers: 7,
      returningCustomers: 3,
      totalActive: 11,
      undatedAccounts: 1,
    };
    await act(async () =>
      root.render(
        <CustomerInsights dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />,
      ),
    );

    const text = host.textContent ?? "";
    expect(text).toContain("1 account has no recorded creation time");
    expect(text).toContain("included in the total");
    // The real total (including the undated account) is still displayed.
    expect(host.querySelector(".text-lg.font-black.font-mono")?.textContent).toBe("11");
  });

  it("uses cohort copy, not conversion/search copy, in the error state", async () => {
    insight.error = true;
    await act(async () =>
      root.render(
        <CustomerInsights dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />,
      ),
    );

    const text = host.textContent ?? "";
    expect(text).toContain("Customer Cohorts");
    expect(text).toContain("Retry");
    expect(text).not.toContain("Customer Conversion");
    expect(text).not.toContain("Search");
  });

  it("a brand role whose users read failed gets failure copy, not a role restriction", async () => {
    auth.role = "brand_owner";
    insight.available = false;
    await act(async () =>
      root.render(
        <CustomerInsights dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />,
      ),
    );

    const text = host.textContent ?? "";
    expect(text).toContain("Customer data unavailable (read failed)");
    expect(text).not.toContain("not available for your role");
  });

  it("a non-brand role keeps the role restriction copy", async () => {
    auth.role = "regional_manager";
    insight.available = false;
    await act(async () =>
      root.render(
        <CustomerInsights dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />,
      ),
    );

    expect(host.textContent).toContain("not available for your role");
  });
});
