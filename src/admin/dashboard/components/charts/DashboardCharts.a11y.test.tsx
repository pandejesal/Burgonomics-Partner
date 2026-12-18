/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A11y lane 2, finding (2a): revenue/orders charts are colour-only SVG
 * with no accessible name and no data table.
 *
 * Each chart must expose a text alternative derived from the buckets
 * already passed in (series + period + total) and a visually-hidden
 * table with the same values, so a screen-reader user gets the data
 * the SVG draws.
 */

const REVENUE_BUCKETS = [
  { bucket: "2026-11-01T00:00:00.000Z", value: 15000 },
  { bucket: "2026-11-02T00:00:00.000Z", value: 23000 },
  { bucket: "2026-11-03T00:00:00.000Z", value: 9000 },
];
const ORDER_BUCKETS = [
  { bucket: "2026-11-01T00:00:00.000Z", value: 12 },
  { bucket: "2026-11-02T00:00:00.000Z", value: 19 },
  { bucket: "2026-11-03T00:00:00.000Z", value: 7 },
];

vi.mock("../../hooks/useDashboardData", () => {
  const query = (data: unknown) => ({
    data,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
  return {
    useRevenueSeries: vi.fn(() => query(REVENUE_BUCKETS)),
    useOrderSeries: vi.fn(() => query(ORDER_BUCKETS)),
  };
});

import { DashboardCharts } from "./DashboardCharts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

const RANGE = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-03T00:00:00.000Z" };

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderCharts(ordersCapped = false) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <DashboardCharts dateRange={RANGE} ordersCapped={ordersCapped} />
      </MemoryRouter>,
    ),
  );
}

describe("DashboardCharts text alternatives", () => {
  it("revenue figure exposes series, period and total in its accessible label", async () => {
    await renderCharts();
    const figure = host.querySelector("figure");
    expect(figure).not.toBeNull();
    const labelled = figure!.querySelector("[aria-label]");
    expect(labelled).not.toBeNull();
    const label = labelled!.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/revenue/i);
    // Total of the buckets: (15000 + 23000 + 9000) paise = ₹470.00.
    expect(label).toMatch(/470/);
  });

  it("revenue figure contains a hidden table with one row per bucket", async () => {
    await renderCharts();
    const figure = host.querySelector("figure");
    expect(figure).not.toBeNull();
    const table = figure!.querySelector("table");
    expect(table).not.toBeNull();
    expect(table!.querySelector("caption")).not.toBeNull();
    expect(table!.querySelectorAll("thead th").length).toBeGreaterThanOrEqual(2);
    const rows = table!.querySelectorAll("tbody tr");
    expect(rows.length).toBe(REVENUE_BUCKETS.length);
    const bodyText = table!.textContent ?? "";
    for (const bucket of REVENUE_BUCKETS) {
      // Value in rupees appears in its row (150 / 230 / 90).
      expect(bodyText).toContain(String(bucket.value / 100));
    }
  });

  it("switching to Orders swaps the label and table to order counts", async () => {
    await renderCharts();
    const ordersTab = [...host.querySelectorAll("button")].find((b) =>
      /orders/i.test(b.textContent ?? ""),
    );
    expect(ordersTab).toBeDefined();
    await act(async () => ordersTab!.click());
    const figure = host.querySelector("figure");
    expect(figure).not.toBeNull();
    const label = figure!.querySelector("[aria-label]")?.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/order/i);
    // Total orders: 12 + 19 + 7 = 38.
    expect(label).toMatch(/38/);
    const rows = figure!.querySelectorAll("table tbody tr");
    expect(rows.length).toBe(ORDER_BUCKETS.length);
    expect(figure!.querySelector("table")?.textContent).toContain("19");
  });

  it("an all-zero series reads as no-data, never a fabricated zero total", async () => {
    const { useRevenueSeries } = await import("../../hooks/useDashboardData");
    vi.mocked(useRevenueSeries).mockReturnValueOnce({
      data: [
        { bucket: "2026-11-01T00:00:00.000Z", value: 0 },
        { bucket: "2026-11-02T00:00:00.000Z", value: 0 },
      ],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRevenueSeries>);
    await renderCharts();
    const figure = host.querySelector("figure");
    expect(figure).not.toBeNull();
    const label = figure!.querySelector("[aria-label]")?.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/no data available/i);
    expect(figure!.textContent).not.toContain("₹0");
    expect(figure!.querySelectorAll("table tbody tr").length).toBe(0);
  });

  it("marks a capped series total as a lower bound in the label and caption", async () => {
    await renderCharts(true);
    const figure = host.querySelector("figure");
    expect(figure).not.toBeNull();
    const label = figure!.querySelector("[aria-label]")?.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/at least/);
    const caption = figure!.querySelector("table caption")?.textContent ?? "";
    expect(caption).toMatch(/bounded read/i);
  });
});
