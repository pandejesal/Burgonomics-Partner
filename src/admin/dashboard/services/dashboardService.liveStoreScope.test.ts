import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W10-R3-F1 — the outlet filter must narrow the LIVE counts too.
 *
 * `getLiveCounts` counted payments/refunds from unfiltered collection reads and
 * "Active Stores" from the whole directory, so selecting one outlet changed the
 * order numbers while the ledgers and store count stayed brand-wide. The filter
 * now narrows every source against the same outlet-scoped order ids.
 */
vi.mock("@/core/config/firebase", () => ({ db: {} }));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: {
    getState: () => ({ user: { id: "u1", role: "brand_owner", branchIds: [] } }),
  },
}));
vi.mock("@/utils/branchScope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/branchScope")>();
  return {
    ...actual,
    getStoreLink: vi.fn(async (storeId: string) => ({
      storeId,
      branchId: storeId === "str_1" ? "br_1" : "br_2",
      restId: null,
    })),
  };
});

const state = vi.hoisted(() => ({
  orders: [] as Array<{ id: string; data: Record<string, unknown> }>,
  refunds: [] as Array<{ id: string; data: Record<string, unknown> }>,
  stores: [] as Array<{ id: string; data: Record<string, unknown> }>,
}));

const snapshotOf = (docs: Array<{ id: string; data: Record<string, unknown> }>) => ({
  size: docs.length,
  empty: docs.length === 0,
  forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) =>
    docs.forEach((d) => cb({ id: d.id, data: () => d.data })),
});

const readPath = (data: Record<string, unknown>, field: string): unknown =>
  field.split(".").reduce<unknown>((value, key) => {
    if (value && typeof value === "object") {
      return (value as Record<string, unknown>)[key];
    }
    return undefined;
  }, data);

const matchesWhere = (
  doc: { data: Record<string, unknown> },
  clause: { field: string; op: string; value: unknown } | undefined,
): boolean => {
  if (!clause) return true;
  const actual = readPath(doc.data, clause.field);
  if (clause.op === "==") return actual === clause.value;
  if (clause.op === "in") {
    return Array.isArray(clause.value) && clause.value.includes(actual);
  }
  return true;
};

vi.mock("firebase/firestore", () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ __col: name })),
  where: vi.fn((field: string, op: string, value: unknown) => ({
    __where: { field, op, value },
  })),
  orderBy: vi.fn(() => ({})),
  query: vi.fn((ref: any, ...clauses: any[]) => ({
    __col: ref?.__col,
    __wheres: clauses.filter((clause) => clause && clause.__where).map((clause) => clause.__where),
  })),
  limit: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  getDocs: vi.fn(async (ref: any) => {
    const byCollection: Record<string, Array<{ id: string; data: Record<string, unknown> }>> = {
      orders: state.orders,
      refunds: state.refunds,
      admin_stores: state.stores,
    };
    const rows = byCollection[ref?.__col] ?? [];
    const wheres = Array.isArray(ref?.__wheres) ? ref.__wheres : [];
    return snapshotOf(rows.filter((row) => wheres.every((clause: any) => matchesWhere(row, clause))));
  }),
  Timestamp: class FakeTimestamp {},
}));

import { dashboardService } from "@/admin/dashboard/services/dashboardService";

const nowIso = new Date().toISOString();
const order = (id: string, storeId: string, paid: boolean, branchId: string) => ({
  id,
  data: {
    createdAt: nowIso,
    branchId,
    store: { id: storeId },
    status: { code: "COMPLETED" },
    paymentStatus: "captured",
    totals: { grandTotal: 500 },
    ...(paid ? { payment: { status: "captured", capturedAmountPaise: 50000 } } : {}),
  },
});

beforeEach(() => {
  state.orders = [order("o1", "str_1", true, "br_1"), order("o2", "str_2", true, "br_2")];
  state.refunds = [
    {
      id: "r1",
      data: {
        orderId: "o1",
        status: "PENDING",
        amountPaise: 1000,
        createdAt: nowIso,
      },
    },
    {
      id: "r2",
      data: {
        orderId: "o9",
        status: "PENDING",
        amountPaise: 1000,
        createdAt: nowIso,
      },
    },
  ];
  state.stores = [
    { id: "str_1", data: { name: "One", isOpen: true } },
    { id: "str_2", data: { name: "Two", isOpen: true } },
  ];
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("getLiveCounts — outlet filter narrows every source", () => {
  it("counts the whole read scope when no outlet is selected", async () => {
    const counts = await dashboardService.getLiveCounts();
    expect(counts.paymentsCapturedLast24h).toBe(2);
    expect(counts.refundsPendingCount).toBe(2);
    expect(counts.storesActive).toBe(2);
  });

  it("narrows payments, refunds and active stores to the selected outlet", async () => {
    const counts = await dashboardService.getLiveCounts("str_1");
    expect(counts.paymentsCapturedLast24h).toBe(1);
    // r2 belongs to an order outside the outlet scope.
    expect(counts.refundsPendingCount).toBe(1);
    expect(counts.storesActive).toBe(1);
  });

  it("treats 'all' as no filter", async () => {
    const counts = await dashboardService.getLiveCounts("all");
    expect(counts.paymentsCapturedLast24h).toBe(2);
    expect(counts.storesActive).toBe(2);
  });
});
