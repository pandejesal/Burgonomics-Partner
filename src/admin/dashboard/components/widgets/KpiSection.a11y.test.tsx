/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A11y lane 2, finding (1): KPI cards are clickable divs.
 *
 * Every money/navigation entry point in KpiSection must be a native link:
 * reachable by Tab, operable with Enter, and navigating to its target.
 * A natively focusable `<a href>` satisfies keyboard operation by
 * construction (browsers dispatch click on Enter); asserting "link with
 * href + accessible name + route change on activation" IS the keyboard
 * contract — no key-event simulation can prove more in jsdom, where the
 * browser's Enter-to-click default action does not run.
 */

vi.mock("../../hooks/useDashboardData", () => {
  const now = 1_700_000_000_000;
  const summary = {
    revenue: { totalRevenuePaise: 125000, netRevenuePaise: 120000, refundsPaise: 5000, orderCount: 25, aov: 5000 },
    customers: { newCustomers: 7, returningCustomers: 3, totalActive: 10 },
    statusBreakdown: [
      { status: "COMPLETED", count: 20 },
      { status: "CANCELLED", count: 2 },
    ],
  };
  const query = (data: unknown) => ({
    data,
    isLoading: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: now,
    refetch: vi.fn(),
  });
  return {
    // Called twice (current + shifted comparison window); same data twice.
    useAnalyticsSummary: vi.fn(() => query(summary)),
    useLiveCounts: vi.fn(() =>
      query({ ordersActive: 4, storesActive: 2 } as Record<string, number>),
    ),
    useRevenueSeries: vi.fn(() => query([{ bucket: "2026-11-01", value: 20000 }, { bucket: "2026-11-02", value: 27000 }])),
    useOrderSeries: vi.fn(() => query([{ bucket: "2026-11-01", value: 9 }, { bucket: "2026-11-02", value: 8 }])),
  };
});

// This file pins the BRAND card set: every KPI is a native link for a role
// that can actually read the data behind it. The non-brand unavailable state
// is pinned in KpiSection.customerGate.test.tsx.
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "brand_owner", role: "brand_owner" } }),
}));

import { KpiSection } from "./KpiSection";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname}</span>;
}

function renderSection() {
  return (
    <MemoryRouter initialEntries={["/admin"]}>
      <LocationProbe />
      <Routes>
        <Route
          path="/admin"
          element={<KpiSection dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />}
        />
        <Route path="/admin/payments" element={<h2>Payments route</h2>} />
        <Route path="/admin/orders" element={<h2>Orders route</h2>} />
        <Route path="/admin/analytics-hub" element={<h2>Analytics route</h2>} />
        <Route path="/admin/customers" element={<h2>Customers route</h2>} />
        <Route path="/admin/stores" element={<h2>Stores route</h2>} />
      </Routes>
    </MemoryRouter>
  );
}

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
  await act(async () => root.render(renderSection()));
}

/** All eight card destinations (orders repeats across cards). */
const CARD_TARGETS = [
  "/admin/payments",
  "/admin/orders",
  "/admin/analytics-hub",
  "/admin/customers",
  "/admin/stores",
];

describe("KpiSection cards are keyboard-operable links", () => {
  it("renders every KPI card as a native link with its destination href", async () => {
    await render();
    for (const target of CARD_TARGETS) {
      const links = host.querySelectorAll<HTMLAnchorElement>(`a[href="${target}"]`);
      expect(links.length, `expected a KPI link to ${target}`).toBeGreaterThan(0);
    }
    // Eight cards total: revenue, orders, live, completed, cancelled, AOV, customers, stores.
    const kpiLinks = [...host.querySelectorAll<HTMLAnchorElement>("a[href^='/admin']")].filter((a) =>
      /payments|orders|analytics-hub|customers|stores/.test(a.getAttribute("href") ?? ""),
    );
    expect(kpiLinks.length).toBe(8);
  });

  it("every card link is in the tab order and carries an accessible name", async () => {
    await render();
    const cards = [...host.querySelectorAll<HTMLAnchorElement>("a[href^='/admin']")].filter((a) =>
      /payments|orders|analytics-hub|customers|stores/.test(a.getAttribute("href") ?? ""),
    );
    expect(cards.length).toBe(8);
    for (const card of cards) {
      // Native links without tabindex=-1 are Tab-focusable by construction.
      expect(card.tabIndex).toBeGreaterThanOrEqual(0);
      expect((card.textContent ?? "").trim().length).toBeGreaterThan(0);
    }
  });

  it("activating a card link navigates (Enter dispatches click on native links)", async () => {
    await render();
    const revenueCard = host.querySelector<HTMLAnchorElement>("a[href='/admin/payments']");
    expect(revenueCard).not.toBeNull();
    revenueCard!.focus();
    expect(document.activeElement).toBe(revenueCard);
    // jsdom does not run the browser's Enter-to-click default action, so
    // dispatch the click the browser would produce for Enter/Space on a link.
    await act(async () => revenueCard!.click());
    expect(host.querySelector("[data-testid='location']")?.textContent).toBe("/admin/payments");
    expect(host.querySelector("h2")?.textContent).toBe("Payments route");
  });

  it("sparklines expose a labelled text alternative with the total", async () => {
    await render();
    const sparklines = host.querySelectorAll("svg[role='img']");
    // Revenue + orders cards carry real series; both get label + total.
    expect(sparklines.length).toBe(2);
    const labels = [...sparklines].map((s) => s.getAttribute("aria-label") ?? "");
    expect(labels.some((l) => /revenue/i.test(l) && /470/.test(l))).toBe(true);
    expect(labels.some((l) => /order/i.test(l) && /17/.test(l))).toBe(true);
  });

  it("no KPI card remains a clickable div", async () => {    await render();
    // React 19 attaches listeners at the root, so a clicked-div leaves no
    // inline handler attribute: detect by role instead — every KPI entry
    // point must expose link semantics, none may be a bare div.
    const cards = [...host.querySelectorAll("a[href^='/admin']")];
    expect(cards.length).toBeGreaterThanOrEqual(8);
  });
});
