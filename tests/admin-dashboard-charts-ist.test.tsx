// @vitest-environment jsdom
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * W5-R3-F6 / F7 — DashboardCharts rendered its bucket labels, the period label
 * and the screen-reader table dates with the DEVICE timezone. A `YYYY-MM-DD`
 * bucket is UTC midnight, so a US device showed the previous day while an IST
 * viewer saw the correct one; the same off-by-one landed in the a11y table.
 * The error state also blamed "Postgres time-series aggregates" — there is no
 * Postgres in this stack.
 */

const state = vi.hoisted(() => ({
  revenue: [] as Array<{ bucket: string; value: number }>,
  isError: false,
}));

vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useRevenueSeries: () => ({
    data: state.revenue,
    isLoading: false,
    isError: state.isError,
    refetch: vi.fn(),
  }),
  useOrderSeries: () => ({
    data: [],
    isLoading: false,
    isError: state.isError,
    refetch: vi.fn(),
  }),
}));

import {
  DashboardCharts,
  chartBucketLabel,
  formatPeriodLabel,
} from "../src/admin/dashboard/components/charts/DashboardCharts";

function render(): string {
  return renderToStaticMarkup(
    React.createElement(DashboardCharts, {
      dateRange: { from: "2026-12-17T18:30:00.000Z", to: "2026-12-18T18:29:59.999Z" },
    }),
  );
}

describe("DashboardCharts IST day labels", () => {
  it("does not shift a date-only bucket for a device west of IST", () => {
    // What a New York device renders for the same instant — the old bug.
    const ny = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      month: "short",
      day: "numeric",
    }).format(new Date("2026-12-17"));
    expect(ny).toBe("Dec 16");

    expect(chartBucketLabel("2026-12-17")).toBe("Dec 17");
  });

  it("labels an ISO bucket on its IST day", () => {
    // 20:00Z is already 18 Dec 01:30 IST, but still 17 Dec in New York.
    expect(chartBucketLabel("2026-12-17T20:00:00.000Z")).toBe("Dec 18");
  });

  it("keeps an unparseable bucket visible instead of blanking it", () => {
    expect(chartBucketLabel("not-a-bucket")).toBe("not-a-bucket");
  });

  it("writes the period label on IST days", () => {
    // 18 Dec 00:00 IST to 19 Dec 23:59:59.999 IST.
    expect(
      formatPeriodLabel("2026-12-17T18:30:00.000Z", "2026-12-19T18:29:59.999Z"),
    ).toBe("Dec 18 to Dec 19");
  });

  it("renders IST bucket labels in the screen-reader table", () => {
    state.isError = false;
    state.revenue = [
      { bucket: "2026-12-17", value: 100000 },
      { bucket: "2026-12-17T20:00:00.000Z", value: 200000 },
    ];
    const html = render();
    expect(html).toContain("Dec 17");
    expect(html).toContain("Dec 18");
    expect(html).not.toContain("Dec 16");
  });
});

describe("DashboardCharts error copy", () => {
  it("names the partner time-series API, not a Postgres aggregate", () => {
    state.isError = true;
    state.revenue = [];
    const html = render();
    expect(html).toContain("The partner time-series API did not answer");
    expect(html).not.toContain("Postgres");
    expect(html).not.toContain("time-series aggregates");
  });
});
