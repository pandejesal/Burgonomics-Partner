import { describe, expect, it, vi } from "vitest";

// The page module only needs the pure `dashboardScope` helper here, but its
// static imports reach Firebase and the auth store; stub them so the test stays
// hermetic.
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

import { dashboardScope } from "./AdminDashboardPlaceholder";

/**
 * W10-R3-F1 — the dashboard's store/city filters must describe the numbers they
 * actually produce.
 *
 * Orders carry no city field the board can query, so a multi-outlet city cannot
 * scope an aggregate. The old page labelled the CSV with the raw select values
 * while the summary it exported was brand-wide.
 */
describe("dashboardScope", () => {
  it("brand-wide when nothing is selected", () => {
    expect(dashboardScope("all", "all", [])).toEqual({
      scopeStoreId: undefined,
      cityFilterDoesNotScopeMetrics: false,
      metricsScopeLabel: "all outlets in your read scope",
    });
  });

  it("scopes to the chosen outlet", () => {
    const scope = dashboardScope("str_1", "all", []);
    expect(scope.scopeStoreId).toBe("str_1");
    expect(scope.metricsScopeLabel).toBe("outlet:str_1");
    expect(scope.cityFilterDoesNotScopeMetrics).toBe(false);
  });

  it("uses a single-outlet city as the scope", () => {
    const scope = dashboardScope("all", "surat", ["str_surat"]);
    expect(scope.scopeStoreId).toBe("str_surat");
    expect(scope.metricsScopeLabel).toBe("outlet:str_surat");
    expect(scope.cityFilterDoesNotScopeMetrics).toBe(false);
  });

  it("says a multi-outlet city does NOT scope metrics", () => {
    const scope = dashboardScope("all", "ahmedabad", ["str_a", "str_b"]);
    expect(scope.scopeStoreId).toBeUndefined();
    expect(scope.metricsScopeLabel).toBe("all outlets in your read scope");
    expect(scope.cityFilterDoesNotScopeMetrics).toBe(true);
  });

  it("an explicit outlet wins over the city, including a mismatched one", () => {
    const scope = dashboardScope("str_x", "surat", ["str_surat"]);
    expect(scope.scopeStoreId).toBe("str_x");
    expect(scope.cityFilterDoesNotScopeMetrics).toBe(false);
  });
});
