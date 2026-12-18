/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W9-R3-F1 — the Active Stores KPI read `liveCounts.storesActive ?? 0`, so a
 * failed directory read rendered a measured-looking "0 Active". Availability
 * and the 100-row cap now travel with the count.
 */
const live = vi.hoisted(() => ({
  counts: {} as Record<string, unknown>,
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
  const summary = {
    revenue: { totalRevenuePaise: 125000, orderCount: 25, aov: 5000 },
    statusBreakdown: [{ status: "COMPLETED", count: 20 }],
  };
  return {
    useAnalyticsSummary: vi.fn(() => query(summary)),
    useLiveCounts: vi.fn(() => query(live.counts)),
    useRevenueSeries: vi.fn(() => query([])),
    useOrderSeries: vi.fn(() => query([])),
  };
});

vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "u1", role: "brand_owner" } }),
}));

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

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <KpiSection dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />
      </MemoryRouter>,
    );
  });
}

function cardByTitle(title: string): HTMLElement {
  const cards = [...host.querySelectorAll<HTMLElement>("div, a")];
  const match = cards.find((card) => card.querySelector("span")?.textContent === title);
  if (!match) throw new Error(`No KPI card titled ${title}`);
  return match;
}

describe("Active Stores KPI availability (W9-R3-F1)", () => {
  it("renders — and the reason when the directory read failed", async () => {
    live.counts = { ordersActive: 4, storesActive: 0, storesAvailable: false };
    await render();

    const card = cardByTitle("Active Stores");
    expect(card.textContent).toContain("—");
    expect(card.textContent).toContain("Active stores unavailable");
    expect(card.textContent).not.toContain("0 Active");
    // An unavailable metric is not a link into a directory it could not read.
    expect(card.closest("a")).toBeNull();
  });

  it("renders the measured count when the read succeeded", async () => {
    live.counts = { ordersActive: 4, storesActive: 3, storesAvailable: true, storesCapped: false };
    await render();

    const card = cardByTitle("Active Stores");
    expect(card.textContent).toContain("3 Active");
    expect(card.textContent).not.toContain("Active stores unavailable");
  });

  it("prefixes a capped directory as a lower bound", async () => {
    live.counts = { ordersActive: 4, storesActive: 100, storesAvailable: true, storesCapped: true };
    await render();

    expect(cardByTitle("Active Stores").textContent).toContain("≥ 100 Active");
  });
});
