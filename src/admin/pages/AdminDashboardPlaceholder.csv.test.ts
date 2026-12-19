import { describe, expect, it, vi } from "vitest";

// The page module only needs the pure CSV builder here, but its static
// imports reach Firebase and the auth store; stub them so the test stays
// hermetic (same stubs as AdminDashboardPlaceholder.scope.test.ts).
vi.mock("@/config/firebase", () => ({ auth: {}, db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})),
  getDocs: vi.fn(async () => ({ docs: [], size: 0, forEach: () => undefined })),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  orderBy: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  Timestamp: class {},
}));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: Object.assign(() => ({ user: null }), {
    getState: () => ({ user: null }),
    subscribe: () => () => undefined,
  }),
}));

import { buildDashboardCsv, undatedDisclosureLines, type DashboardCsvInput } from "./AdminDashboardPlaceholder";

const baseInput: DashboardCsvInput = {
  windowFrom: "2026-12-18T00:00:00.000Z",
  windowTo: "2026-12-18T12:00:00.000Z",
  storeFilter: "all",
  cityFilter: "all",
  metricsScope: "all outlets in your read scope",
  cityFilterApplied: "no city filter",
  operatorRole: "brand_owner",
  revenueTotalPaise: 123450,
  orderCount: 7,
  aovPaise: 17635,
  newCustomers: 3,
  customersAvailable: true,
  statusBreakdown: [
    { status: "COMPLETED", count: 5 },
    { status: "CANCELLED", count: 2 },
  ],
};

describe("buildDashboardCsv", () => {
  it("names the new-customer column as the rolling 7-day brand-wide count it is", () => {
    const csv = buildDashboardCsv(baseInput);
    const [header, metricsRow] = csv.split("\r\n");
    expect(header).toContain('"new_customers_last_7d_brand_wide"');
    expect(header).not.toContain('"new_customers_brand_wide"');
    expect(metricsRow).toContain('"3"');
  });

  it("exports unavailable instead of a numeric 0 when the customer read is denied", () => {
    const csv = buildDashboardCsv({
      ...baseInput,
      customersAvailable: false,
      newCustomers: 0,
    });
    const metricsRow = csv.split("\r\n")[1];
    expect(metricsRow).toContain('"unavailable"');
    // The last column must not read as a measured zero.
    expect(metricsRow.endsWith('"0"')).toBe(false);
  });

  it("marks a capped customer directory as a lower bound, not an exact count", () => {
    const csv = buildDashboardCsv({
      ...baseInput,
      customersCapped: true,
    });
    const metricsRow = csv.split("\r\n")[1];
    expect(metricsRow).toContain(
      '"≥ 3 (lower bound: user directory capped at 500 accounts)"',
    );
  });

  it("neutralises spreadsheet formula triggers in exported cells", () => {
    const csv = buildDashboardCsv({
      ...baseInput,
      storeFilter: "=cmd()",
      cityFilter: "  @SUM(A1)",
      metricsScope: "+HYPERLINK()",
    });
    expect(csv).toContain("\"'=cmd()\"");
    expect(csv).toContain("\"'  @SUM(A1)\"");
    expect(csv).toContain("\"'+HYPERLINK()\"");
  });

  it("keeps one status row per breakdown entry with a stable key", () => {
    const csv = buildDashboardCsv(baseInput);
    const rows = csv.split("\r\n");
    expect(rows).toHaveLength(2 + baseInput.statusBreakdown.length);
    expect(rows[2]).toContain('"orders_completed"');
    expect(rows[2]).toContain('"5"');
    expect(rows[3]).toContain('"orders_cancelled"');
  });

  it("bounds revenue and orders but marks AOV not exact when the orders read is capped", () => {
    const metricsRow = buildDashboardCsv({ ...baseInput, ordersCapped: true }).split("\r\n")[1];
    expect(metricsRow).toContain('"≥ 123450"');
    expect(metricsRow).toContain('"≥ 7"');
    // AOV is a ratio of the two: the cap gives it no bound direction.
    expect(metricsRow).toContain('"17635 (not exact: orders read capped)"');
    expect(metricsRow).not.toContain('"≥ 17635"');
  });

  it("marks AOV not applicable instead of exporting a measured 0 when no orders counted", () => {
    const metricsRow = buildDashboardCsv({
      ...baseInput,
      orderCount: 0,
      aovPaise: 0,
    }).split("\r\n")[1];
    const cells = metricsRow.slice(1, -1).split('","');
    expect(cells[9]).toBe("not applicable (no counted orders)");
    // The order-count cell may honestly be 0; the AOV cell must not read as a
    // measured ₹0 ticket.
    expect(cells[8]).toBe("0");
    expect(cells[9]).not.toBe("0");
  });

  it("keeps the no-orders AOV verdict even when the orders read is capped", () => {
    const metricsRow = buildDashboardCsv({
      ...baseInput,
      orderCount: 0,
      aovPaise: 0,
      ordersCapped: true,
    }).split("\r\n")[1];
    expect(metricsRow).toContain('"not applicable (no counted orders)"');
  });

  it("keeps the money cells exact when the orders read is not capped", () => {
    const metricsRow = buildDashboardCsv(baseInput).split("\r\n")[1];
    expect(metricsRow).toContain('"123450"');
    expect(metricsRow).toContain('"7"');
    expect(metricsRow).toContain('"17635"');
    expect(metricsRow).not.toContain("≥");
  });
});

describe("undatedDisclosureLines", () => {
  it("says nothing when every row is dated", () => {
    expect(undatedDisclosureLines({})).toEqual([]);
    expect(
      undatedDisclosureLines({
        undatedOrderCount: 0,
        paymentsUndatedCount: 0,
        refundsUndatedCount: 0,
      }),
    ).toEqual([]);
  });

  it("discloses each affected total and keeps the counts out of the window", () => {
    const lines = undatedDisclosureLines({
      undatedOrderCount: 2,
      paymentsUndatedCount: 1,
      refundsUndatedCount: 3,
    });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("2 orders have no recorded timestamp");
    expect(lines[0]).toContain("excluded from the order totals");
    expect(lines[1]).toContain("1 captured payment has no recorded time");
    expect(lines[1]).toContain("excluded from the 24-hour captured count");
    expect(lines[2]).toContain("3 refunds have no recorded time");
    expect(lines[2]).toContain("excluded from time-window refund totals");
  });

  it("uses singular copy for one row", () => {
    const [line] = undatedDisclosureLines({ undatedOrderCount: 1 });
    expect(line).toContain("1 order has no recorded timestamp");
    expect(line).toContain("is excluded");
  });
});
