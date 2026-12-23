import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { RevenueChart } from "../src/components/analytics/RevenueChart";

/**
 * W8-R3-F10 — the revenue SVG had no accessible name and no data mirror,
 * unlike DashboardCharts. The figure now carries a summary and a visually
 * hidden table of the same values.
 */
const DATA = [
  { date: "2026-12-16", revenue: 15000, orders: 12 },
  { date: "2026-12-17", revenue: 9000, orders: 7 },
];

const html = renderToStaticMarkup(createElement(RevenueChart, { data: DATA }));

describe("RevenueChart exposes its data as text", () => {
  it("has a role=img region with a summary label", () => {
    expect(html).toContain('role="img"');
    expect(html).toContain("Revenue and sales trend chart");
    expect(html).toContain("net revenue");
    // 15000 + 9000 = 24000.
    expect(html).toContain("24,000");
  });

  it("mirrors every value in a table with IST day labels", () => {
    expect(html).toContain("<table");
    expect(html).toContain("Revenue and sales by IST day");
    expect(html).toContain("16 Dec 2026");
    expect(html).toContain("17 Dec 2026");
    expect(html).toContain("₹15,000");
    expect(html).toContain("₹9,000");
    expect(html).toContain("<td>12</td>");
    expect(html).toContain("<td>7</td>");
  });

  it("renders no table when there is nothing to mirror", () => {
    const empty = renderToStaticMarkup(createElement(RevenueChart, { data: [] }));
    expect(empty).toContain("No revenue recorded for this timeframe");
    expect(empty).not.toContain("<table");
  });
});
