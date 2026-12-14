/**
 * The orders read is the report itself. A failed orders query used to be
 * swallowed into `orders = []`, so the AnalyticsPage error panel was
 * unreachable and every KPI/CSV showed plausible zeros. It must reject;
 * alias-store degradation stays a warning on partial data.
 */
import { describe, expect, it, vi } from "vitest";
import type { AnalyticsResult } from "./useAnalytics";

const { captured, session } = vi.hoisted(() => ({
  captured: { queryFn: null as null | (() => Promise<AnalyticsResult>) },
  session: {
    user: { id: "u1", role: "developer", branchIds: [] as string[] },
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryFn: () => Promise<AnalyticsResult> }) => {
    captured.queryFn = options.queryFn;
    return { data: undefined, isLoading: true };
  },
}));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: session.user }),
}));
vi.mock("@/stores/appStore", () => ({
  useAppStore: () => ({ selectedBranchId: undefined, selectedCity: undefined }),
}));
vi.mock("@/config/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => null })),
  getDocs: vi.fn(async () => {
    throw new Error("permission-denied");
  }),
  Timestamp: { fromDate: (value: Date) => value },
}));
vi.mock("@/utils/analyticsOrders", () => ({
  fetchOrdersForBranchChunks: vi.fn(async () => ({ docs: [], windowCapped: false })),
}));
vi.mock("@/utils/orderContract", async () => {
  const actual = await vi.importActual<typeof import("@/utils/orderContract")>(
    "@/utils/orderContract",
  );
  return { ...actual, fetchAliasedStoreOrders: async () => [] };
});

import { useAnalytics } from "./useAnalytics";

describe("useAnalytics orders failure", () => {
  it("rejects instead of returning zeroed analytics", async () => {
    session.user = { id: "u1", role: "developer", branchIds: [] };
    useAnalytics("month");
    expect(captured.queryFn).not.toBeNull();

    await expect(captured.queryFn!()).rejects.toThrow("permission-denied");
  });
});
