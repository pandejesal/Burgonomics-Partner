/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * A11y lane 2, finding (2b): the outlet weekly-revenue chart is
 * colour-only SVG with no accessible name and no data table.
 */

import { StoreAnalyticsCharts } from "./StoreAnalyticsCharts";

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

const TREND = [100, 200, 300, 400, 500, 600, 700]; // total 2800

async function renderChart(trend: number[] = TREND) {
  await act(async () =>
    root.render(
      <StoreAnalyticsCharts avgOrderValue={250} peakHour="7 PM" weeklyRevenueTrend={trend} />,
    ),
  );
}

describe("StoreAnalyticsCharts text alternative", () => {
  it("weekly figure exposes series and total in its accessible label", async () => {
    await renderChart();
    const figure = host.querySelector("figure");
    expect(figure).not.toBeNull();
    const label = figure!.querySelector("[aria-label]")?.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/weekly revenue/i);
    expect(label).toMatch(/2,?800/);
  });

  it("weekly figure contains a hidden table with one row per weekday", async () => {
    await renderChart();
    const figure = host.querySelector("figure");
    expect(figure).not.toBeNull();
    const table = figure!.querySelector("table");
    expect(table).not.toBeNull();
    expect(table!.querySelector("caption")).not.toBeNull();
    expect(table!.querySelectorAll("thead th").length).toBeGreaterThanOrEqual(2);
    const rows = table!.querySelectorAll("tbody tr");
    expect(rows.length).toBe(7);
    const bodyText = table!.textContent ?? "";
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
      expect(bodyText).toContain(day);
    }
    for (const value of TREND.map(String)) {
      expect(bodyText).toContain(value);
    }
  });

  it("all-zero defaults read as no-data, never a fabricated zero total", async () => {
    await renderChart([0, 0, 0, 0, 0, 0, 0]);
    const figure = host.querySelector("figure");
    expect(figure).not.toBeNull();
    const label = figure!.querySelector("[aria-label]")?.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/no data available/i);
    expect(figure!.textContent).not.toContain("₹0");
    expect(figure!.querySelectorAll("table tbody tr").length).toBe(0);
  });
});
