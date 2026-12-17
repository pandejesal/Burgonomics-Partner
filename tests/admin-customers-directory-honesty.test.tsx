// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W5-R3-F2 / F3 — the customer CRM board used to present two facts it did not
 * have:
 *
 *  * a constant "+14.2% Growth (MoM)" beside the total, though nothing computed
 *    a monthly delta (the payments board already renders an honest delta or a
 *    null); growth is now derived from `joinedAt` in IST months, and with no
 *    prior-month base the card says "No prior-month join baseline";
 *  * "profiles from database ledger" / "reset filters to fetch profiles" while
 *    it reads `customerStorage` (localStorage `burg_crm_customers`). The card is
 *    now labelled as the device-local scratch list, and the empty states
 *    distinguish "nothing stored here" from "nothing matches the filters".
 */

vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner", admin: { fullName: "Dev" } }),
}));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

import {
  AdminCustomersPage,
  directoryEmptyState,
  monthlyJoinGrowth,
} from "../src/admin/pages/AdminCustomersPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

async function renderPage(): Promise<string> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminCustomersPage />
      </MemoryRouter>,
    );
  });
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("AdminCustomersPage directory source honesty", () => {
  it("labels the list as device-local and never as a database ledger", async () => {
    const text = await renderPage();
    expect(text).toContain("Local CRM scratch list (this device)");
    expect(text).toContain("not the live customer directory");
    expect(text).not.toContain("database ledger");
    expect(text).not.toContain("profiles from database ledger");
  });

  it("does not blame filters when nothing is stored on the device", async () => {
    const text = await renderPage();
    expect(text).toContain("No customer records on this device");
    expect(text).toContain("nothing was filtered out");
    // The old copy told staff to reset filters "to fetch profiles" — a server
    // read this page does not perform.
    expect(text).not.toContain("Reset your active search");
    expect(text).not.toContain("to fetch profiles");
  });

  it("separates a filtered-empty list from an empty device store", () => {
    expect(directoryEmptyState(0).heading).toBe("No customer records on this device");
    expect(directoryEmptyState(0).body).toContain("nothing was filtered out");

    const filtered = directoryEmptyState(3);
    expect(filtered.heading).toBe("No profiles match the active filters");
    expect(filtered.body).toContain("None of the 3 profiles stored on this device");
    expect(filtered.body).toContain("Clear the search box or filters");
    // Neither state may imply a server fetch.
    expect(filtered.body).not.toMatch(/fetch/i);
    expect(directoryEmptyState(0).body).not.toMatch(/fetch/i);
  });
});

describe("AdminCustomersPage growth honesty (W5-R3-F2)", () => {
  it("renders no fabricated growth percentage with zero customers", async () => {
    const text = await renderPage();
    expect(text).not.toContain("+14.2%");
    expect(text).not.toContain("Growth (MoM)");
    expect(text).toContain("No prior-month join baseline");
    expect(text).toContain("0 joined this month, 0 last month");
  });
});

describe("monthlyJoinGrowth", () => {
  // 12:00 IST on 18 Dec 2026.
  const now = Date.parse("2026-12-18T06:30:00.000Z");

  it("has no percentage without a previous-month base", () => {
    expect(
      monthlyJoinGrowth([{ joinedAt: "2026-12-02T06:30:00.000Z" }], now),
    ).toEqual({ thisMonthJoined: 1, previousMonthJoined: 0, percent: null });
    expect(monthlyJoinGrowth([], now)).toEqual({
      thisMonthJoined: 0,
      previousMonthJoined: 0,
      percent: null,
    });
  });

  it("computes a real month-over-month percentage from joinedAt", () => {
    const growth = monthlyJoinGrowth(
      [
        { joinedAt: "2026-12-02T06:30:00.000Z" },
        { joinedAt: "2026-12-09T06:30:00.000Z" },
        { joinedAt: "2026-12-16T06:30:00.000Z" },
        { joinedAt: "2026-12-18T06:30:00.000Z" },
        { joinedAt: "2026-11-04T06:30:00.000Z" },
        { joinedAt: "2026-11-21T06:30:00.000Z" },
      ],
      now,
    );
    expect(growth.thisMonthJoined).toBe(4);
    expect(growth.previousMonthJoined).toBe(2);
    expect(growth.percent).toBe(100);
  });

  it("buckets joins on the IST month, not the device month", () => {
    // 30 Nov 2026 20:00Z is already 1 Dec 01:30 IST.
    const growth = monthlyJoinGrowth(
      [
        { joinedAt: "2026-11-30T20:00:00.000Z" },
        { joinedAt: "2026-11-30T18:29:59.999Z" },
      ],
      now,
    );
    // The first counts as December, the second (23:59:59.999 IST on 30 Nov) as
    // November.
    expect(growth.thisMonthJoined).toBe(1);
    expect(growth.previousMonthJoined).toBe(1);
    expect(growth.percent).toBe(0);
  });

  it("skips missing and unparseable join dates instead of counting them", () => {
    const growth = monthlyJoinGrowth(
      [
        { joinedAt: null },
        { joinedAt: "" },
        { joinedAt: "not-a-date" },
        { joinedAt: "2026-11-10T06:30:00.000Z" },
      ],
      now,
    );
    expect(growth.thisMonthJoined).toBe(0);
    expect(growth.previousMonthJoined).toBe(1);
    expect(growth.percent).toBe(-100);
  });
});
