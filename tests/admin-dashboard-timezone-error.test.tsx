// @vitest-environment jsdom
/**
 * Admin dashboard (AdminDashboardPlaceholder): two defects.
 *
 * 1. Timezone: the window was built with local setHours(0,0,0,0) on two
 *    separate `new Date()` bases, so "Today" was the browser's calendar
 *    day, not the IST business day. Windows are now derived in
 *    Asia/Kolkata (UTC+05:30, no DST) from the single nowTick.
 * 2. Silent failure / stale export: query errors were ignored — no alert,
 *    freshness read "—", and Export stayed enabled during a refetch,
 *    labelling the previous window's numbers with the new window.
 *    A role=alert banner now names the failure, freshness reads
 *    "update failed", and Export is disabled while fetching or failed.
 *    Toolbar controls also gained accessible names / pressed state.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  summaryFailed: false,
  storesFailed: false,
  summaryFetching: false,
  hasData: false,
  capturedRange: null as { from: string; to: string } | null,
}));

const MIN_SUMMARY = {
  revenue: { totalRevenuePaise: 100, orderCount: 1, aov: 100 },
  customers: { newCustomers: 0 },
  statusBreakdown: [] as Array<{ status: string; count: number }>,
};

vi.mock("@/admin/hooks/useAdmin", () => ({ useAdmin: () => ({ role: "brand_owner" }) }));
vi.mock("@/admin/components/BrandMoneyAccess", () => ({ useBrandMoneyAccess: () => false }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useIsFetching: () => 0,
}));
vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useStores: () => ({ data: [], isError: state.storesFailed }),
  useAnalyticsSummary: () => ({
    data: state.hasData ? MIN_SUMMARY : undefined,
    dataUpdatedAt: state.hasData ? Date.now() - 5_000 : 0,
    isFetching: state.summaryFetching,
    isError: state.summaryFailed,
  }),
  useSystemHealth: () => ({ data: undefined }),
}));
vi.mock("@/admin/dashboard/components/widgets/KpiSection", () => ({
  KpiSection: (props: { dateRange: { from: string; to: string } }) => {
    state.capturedRange = props.dateRange;
    return null;
  },
  formatFreshness: () => "just now",
}));
vi.mock("@/admin/dashboard/components/widgets/LiveOperations", () => ({ LiveOperations: () => null }));
vi.mock("@/admin/dashboard/components/widgets/StoreOverview", () => ({ StoreOverview: () => null }));
vi.mock("@/admin/dashboard/components/widgets/PetpoojaStatus", () => ({ PetpoojaStatus: () => null }));
vi.mock("@/admin/dashboard/components/widgets/CustomerInsights", () => ({ CustomerInsights: () => null }));
vi.mock("@/admin/dashboard/components/widgets/MenuInsights", () => ({ MenuInsights: () => null }));
vi.mock("@/admin/dashboard/components/widgets/PaymentOverview", () => ({ PaymentOverview: () => null }));
vi.mock("@/admin/dashboard/components/charts/DashboardCharts", () => ({ DashboardCharts: () => null }));
vi.mock("@/admin/components/Badges", () => ({ RoleChip: () => null }));
vi.mock("@/admin/components/Headers", () => ({ PageHeader: () => null }));

import { AdminDashboardPlaceholder, computeDashboardRange } from "../src/admin/pages/AdminDashboardPlaceholder";

let container: HTMLDivElement;
let root: Root;

async function renderDashboard() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<AdminDashboardPlaceholder />);
  });
}

beforeEach(() => {
  state.summaryFailed = false;
  state.storesFailed = false;
  state.summaryFetching = false;
  state.hasData = false;
  state.capturedRange = null;
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("computeDashboardRange (Asia/Kolkata business day)", () => {
  // 2026-01-01 01:00 IST — still Dec 31 in US timezones.
  const newYearIst = Date.parse("2025-12-31T19:30:00.000Z");

  it("today starts at IST midnight, not browser-local midnight", () => {
    expect(computeDashboardRange("today", newYearIst)).toEqual({
      from: "2025-12-31T18:30:00.000Z",
      to: "2025-12-31T19:30:00.000Z",
    });
  });

  it("yesterday is the full previous IST calendar day", () => {
    expect(computeDashboardRange("yesterday", newYearIst)).toEqual({
      from: "2025-12-30T18:30:00.000Z",
      to: "2025-12-31T18:29:59.999Z",
    });
  });

  it("7days starts at IST midnight six days back (7 calendar days inclusive)", () => {
    expect(computeDashboardRange("7days", newYearIst).from).toBe("2025-12-25T18:30:00.000Z");
  });

  it("7days and 30days span exactly 7 / 30 IST calendar days", () => {
    const noonIst = Date.parse("2026-01-05T06:30:00.000Z"); // 12:00 IST
    const calendarDays = (range: { from: string; to: string }) =>
      Math.floor((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;

    expect(calendarDays(computeDashboardRange("7days", noonIst))).toBe(7);
    expect(calendarDays(computeDashboardRange("30days", noonIst))).toBe(30);
    expect(calendarDays(computeDashboardRange("today", noonIst))).toBe(1);
    expect(calendarDays(computeDashboardRange("yesterday", noonIst))).toBe(1);
  });

  it("20:00Z is already the next IST day", () => {
    const eveningUtc = Date.parse("2026-06-15T20:00:00.000Z"); // Jun 16 01:30 IST
    expect(computeDashboardRange("today", eveningUtc).from).toBe("2026-06-15T18:30:00.000Z");
  });
});

describe("rendered dashboard", () => {
  it("queries with the IST window on first render and names its controls", async () => {
    const fixed = Date.parse("2025-12-31T19:30:00.000Z");
    vi.spyOn(Date, "now").mockReturnValue(fixed);
    await renderDashboard();

    expect(state.capturedRange?.from).toBe("2025-12-31T18:30:00.000Z");
    expect(container.querySelector('[aria-label="Refresh dashboard data"]')).not.toBeNull();
    expect(container.querySelector('select[aria-label="Filter by store"]')).not.toBeNull();
    expect(container.querySelector('select[aria-label="Filter by city"]')).not.toBeNull();
    const today = [...container.querySelectorAll("button")].find((b) => b.textContent === "Today");
    expect(today?.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows a role=alert and disables Export when the summary query fails", async () => {
    state.summaryFailed = true;
    await renderDashboard();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("failed to update");
    expect(container.textContent).toContain("update failed");
    const exportButton = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Export CSV"),
    );
    expect((exportButton as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables Export while a refetch is in flight (no stale-window CSV)", async () => {
    state.hasData = true;
    state.summaryFetching = true;
    await renderDashboard();

    expect(container.querySelector('[role="alert"]')).toBeNull();
    const exportButton = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Export CSV"),
    );
    expect((exportButton as HTMLButtonElement).disabled).toBe(true);
  });

  it("names a store-directory failure in the alert", async () => {
    state.storesFailed = true;
    await renderDashboard();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("store directory");
  });
});
