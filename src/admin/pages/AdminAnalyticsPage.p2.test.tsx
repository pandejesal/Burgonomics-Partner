/// <reference types="node" />
/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "usr_01", name: "Support Operator", role: "developer" } }),
}));
vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "developer", isDeveloper: true, admin: { fullName: "Dev Lead" } }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useDashboardSnapshot: () => ({
    data: { revenue: { netRevenuePaise: 0, orderCount: 0, aov: 0 }, topProducts: [] },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useRevenueSeries: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useOrderSeries: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useStores: () => ({ data: [] }),
}));

// Admin-entered local campaign rows: 80 of 100 delivered, Rs 5,000 entered value.
vi.mock("./marketingData", () => ({
  marketingStorage: {
    getCampaigns: () => [
      {
        id: "cmp_1",
        name: "Monsoon Push",
        channels: ["Push"],
        createdAt: "2026-08-10T00:00:00.000Z",
        stats: { sent: 100, delivered: 80, clicked: 10, failed: 20, revenue: 5000 },
      },
    ],
    subscribe: () => () => undefined,
  },
}));

import { AdminAnalyticsPage, computeIstAnalyticsWindow } from "./AdminAnalyticsPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const source = readFileSync(
  resolve(process.cwd(), "src/admin/pages/AdminAnalyticsPage.tsx"),
  "utf8",
);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("AdminAnalyticsPage P2 honesty and dual-axis chart", () => {
  it("plots the merged order series on its own right-hand axis", () => {
    expect(source).toContain('dataKey="orders"');
    expect(source).toContain('dataKey="revenue"');
    expect(source).toContain('yAxisId="orders"');
    expect(source).toContain('yAxisId="revenue"');
    expect(source).toContain('orientation="right"');
  });

  it("does not present admin-entered gateway or voucher numbers as measured", async () => {
    expect(source).not.toContain("Consolidated gateway receipt rate");
    expect(source).not.toContain("Coupon-driven conversions");
    expect(source.match(/Not measured/g)?.length).toBeGreaterThanOrEqual(2);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminAnalyticsPage />
        </MemoryRouter>,
      );
    });
    const tab = Array.from(document.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Marketing & Campaigns ROI"),
    );
    expect(tab).toBeDefined();
    await act(async () => {
      tab!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("Gateway Receipt Rate");
    expect(text).toContain("Not measured");
    expect(text).toContain("Admin-entered delivered");
    expect(text).toContain("80.0%");
    expect(text).toContain("Not measured voucher revenue");
    expect(text).toContain("5,000");
    expect(text).not.toContain("Consolidated gateway receipt rate");
    expect(text).not.toContain("Coupon-driven conversions");
  });
});

/**
 * W1-R3-F7 — the analytics window is the IST business day, not the viewer's
 * local calendar day. The assertions pass fixed instants whose IST and UTC
 * calendar days differ, so they hold on any machine timezone.
 */
describe("AdminAnalyticsPage — IST day window (device-timezone independent)", () => {
  it("starts 7 IST days back at 18:30Z (IST midnight), not at local midnight", () => {
    // 2026-12-18 01:30 IST → IST day 2026-12-18; 7 days = 12 Dec..18 Dec IST.
    const { from, to } = computeIstAnalyticsWindow(7, Date.UTC(2026, 11, 17, 20, 0, 0));
    expect(from).toBe("2026-12-11T18:30:00.000Z");
    expect(to).toBe("2026-12-17T20:00:00.000Z");
  });

  it("puts 23:59 IST on the day that is still current in India (UTC already tomorrow)", () => {
    // 2026-12-17 23:59 IST is 2026-12-17T18:29Z.
    const { from } = computeIstAnalyticsWindow(1, Date.UTC(2026, 11, 17, 18, 29, 0));
    expect(from).toBe("2026-12-16T18:30:00.000Z");
  });

  it("flips the day exactly at IST midnight (18:30Z)", () => {
    const justBefore = computeIstAnalyticsWindow(1, Date.UTC(2026, 11, 17, 18, 29, 59));
    const atMidnight = computeIstAnalyticsWindow(1, Date.UTC(2026, 11, 17, 18, 30, 0));
    expect(justBefore.from).toBe("2026-12-16T18:30:00.000Z");
    expect(atMidnight.from).toBe("2026-12-17T18:30:00.000Z");
  });

  it("treats a bad range as one IST day instead of an empty/NaN window", () => {
    const { from, to } = computeIstAnalyticsWindow(0, Date.UTC(2026, 11, 17, 20, 0, 0));
    expect(from).toBe("2026-12-17T18:30:00.000Z");
    expect(to).toBe("2026-12-17T20:00:00.000Z");
  });

  it("the page no longer anchors the window with a local setHours", () => {
    expect(source).not.toContain("setHours(0, 0, 0, 0)");
    expect(source).not.toContain("setDate(d.getDate() - (rangeDays - 1))");
    expect(source).toContain("computeIstAnalyticsWindow");
  });
});

