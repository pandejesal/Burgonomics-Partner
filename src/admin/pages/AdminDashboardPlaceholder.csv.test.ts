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

import { buildDashboardCsv, type DashboardCsvInput } from "./AdminDashboardPlaceholder";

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
});
