/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression lane: (1) KpiSection must forward the selected store to every
 * scoped query (it dropped `storeId`, so KPIs stayed brand-wide); (2) its
 * revenue caption must not claim "net of refunds" while showing the gross
 * total; (3) DashboardService.scopedOrderIds must use the live
 * `admins/{uid}` registry for a regional manager, not the stale session
 * claim / brand-wide null; (4) fetchPayments must resolve paise through the
 * same totals fallback as revenue (`totals.grandTotal`), not drop captures.
 */

const fake = vi.hoisted(() => {
  const db = { id: "hermetic-fake-db" };
  return {
    db,
    collection: vi.fn((_db: unknown, name: string) => ({ kind: "collection", name })),
    doc: vi.fn((_db: unknown, collectionName: string, id: string) => ({
      kind: "doc",
      collection: collectionName,
      id,
    })),
    where: vi.fn((field: string, op: string, value: unknown) => ({ kind: "where", field, op, value })),
    orderBy: vi.fn((field: string, direction: string) => ({ kind: "orderBy", field, direction })),
    limit: vi.fn((count: number) => ({ kind: "limit", count })),
    query: vi.fn((source: unknown, ...constraints: unknown[]) => ({ source, constraints })),
    getDocs: vi.fn(),
    getDoc: vi.fn(),
    Timestamp: class FakeTimestamp {},
  };
});

const session = vi.hoisted(() => ({
  user: null as null | { id: string; role: string; branchIds: string[] },
  registry: null as null | { role: string; branchIds: string[] },
}));

vi.mock("@/core/config/firebase", () => ({ db: fake.db }));
vi.mock("firebase/firestore", () => ({
  collection: fake.collection,
  doc: fake.doc,
  where: fake.where,
  orderBy: fake.orderBy,
  limit: fake.limit,
  query: fake.query,
  getDocs: fake.getDocs,
  getDoc: fake.getDoc,
  Timestamp: fake.Timestamp,
}));
vi.mock("@/stores/authStore", () => {
  const useAuthStore = Object.assign(() => ({ user: session.user }), {
    getState: () => ({ user: session.user }),
  });
  return { useAuthStore };
});

vi.mock("../../hooks/useDashboardData", () => {
  const now = 1_700_000_000_000;
  const query = (data: unknown) => ({
    data,
    isLoading: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: now,
    refetch: vi.fn(),
  });
  const summary = {
    revenue: { totalRevenuePaise: 125000, netRevenuePaise: 120000, refundsPaise: 5000, orderCount: 25, aov: 5000 },
    customers: { newCustomers: 7, returningCustomers: 3, totalActive: 10 },
    customersAvailable: true,
    statusBreakdown: [{ status: "COMPLETED", count: 20 }],
  };
  return {
    useAnalyticsSummary: vi.fn(() => query(summary)),
    useLiveCounts: vi.fn(() => query({ ordersActive: 4, storesActive: 2 })),
    useRevenueSeries: vi.fn(() => query([])),
    useOrderSeries: vi.fn(() => query([])),
  };
});

import { KpiSection } from "./KpiSection";
import { DashboardService } from "../../services/dashboardService";
import {
  useAnalyticsSummary,
  useRevenueSeries,
  useOrderSeries,
} from "../../hooks/useDashboardData";

type FakeDoc = { id: string; data: Record<string, unknown> };
type FakeConstraint = { kind: string; field?: string; op?: string; value?: unknown; count?: number };
type FakeQuery = { source: { name?: string }; constraints: FakeConstraint[] };

class ExposedDashboardService extends DashboardService {
  readScopedOrderIds() {
    return this.scopedOrderIds();
  }
  readPayments() {
    return this.fetchPayments();
  }
}

function snapshotFor(docs: FakeDoc[]) {
  return {
    size: docs.length,
    empty: docs.length === 0,
    forEach: (callback: (doc: { id: string; data: () => Record<string, unknown> }) => void) => {
      docs.forEach((doc) => callback({ id: doc.id, data: () => doc.data }));
    },
  };
}

function fieldAt(data: Record<string, unknown>, dottedPath: string): unknown {
  return dottedPath.split(".").reduce<unknown>((value, part) => {
    if (!value || typeof value !== "object") return undefined;
    return (value as Record<string, unknown>)[part];
  }, data);
}

function serveOrders(documents: FakeDoc[]): void {
  fake.getDocs.mockImplementation((requested: unknown) => {
    const { source, constraints } = requested as FakeQuery;
    if (source.name !== "orders") return Promise.resolve(snapshotFor([]));
    const equality = constraints.filter((c) => c.kind === "where");
    const cap = constraints.find((c) => c.kind === "limit");
    const matched = documents.filter((doc) =>
      equality.every((c) => {
        const actual = fieldAt(doc.data, c.field ?? "");
        if (c.op === "in") return Array.isArray(c.value) && (c.value as unknown[]).includes(actual);
        return actual === c.value;
      }),
    );
    return Promise.resolve(snapshotFor(cap?.count === undefined ? matched : matched.slice(0, cap.count)));
  });
}

function serveRegistry(): void {
  fake.getDoc.mockImplementation((requested: unknown) => {
    const reference = requested as { kind?: string; collection?: string; id?: string };
    if (reference.collection === "admins") {
      return Promise.resolve({
        exists: () => session.registry !== null,
        metadata: { fromCache: false, hasPendingWrites: false },
        data: () => session.registry,
      });
    }
    return Promise.resolve({ exists: () => false, data: () => ({}) });
  });
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;
let service: ExposedDashboardService;

beforeEach(() => {
  vi.clearAllMocks();
  session.user = { id: "brand1", role: "brand_owner", branchIds: [] };
  session.registry = { role: "regional_manager", branchIds: [] };
  serveOrders([]);
  serveRegistry();
  service = new ExposedDashboardService();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("KpiSection store scope + revenue caption", () => {
  it("forwards storeId to summary (current + previous) and both series hooks", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <KpiSection
            dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }}
            storeId="str_42"
          />
        </MemoryRouter>,
      );
    });

    const summaryArgs = vi.mocked(useAnalyticsSummary).mock.calls.map((call) => call[0]);
    expect(summaryArgs.length).toBeGreaterThanOrEqual(2);
    for (const arg of summaryArgs) expect(arg.storeId).toBe("str_42");
    expect(vi.mocked(useRevenueSeries).mock.calls[0][0].storeId).toBe("str_42");
    expect(vi.mocked(useOrderSeries).mock.calls[0][0].storeId).toBe("str_42");
  });

  it("shows gross revenue without claiming it is net of refunds", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <KpiSection dateRange={{ from: "2026-11-01T00:00:00.000Z", to: "2026-11-08T00:00:00.000Z" }} />
        </MemoryRouter>,
      );
    });

    expect(host.textContent).toContain("₹1,250.00");
    expect(host.textContent).toContain("before refunds");
    expect(host.textContent).not.toContain("net of refunds");
  });
});

describe("DashboardService live registry + paise fallback", () => {
  it("scopedOrderIds follows the live admins registry for a regional manager, not the stale session", async () => {
    session.user = { id: "rm1", role: "regional_manager", branchIds: ["stale_branch"] };
    session.registry = { role: "regional_manager", branchIds: ["branch_live"] };
    serveOrders([
      { id: "ord_live", data: { branchId: "branch_live" } },
      { id: "ord_stale", data: { branchId: "stale_branch" } },
    ]);

    const ids = await service.readScopedOrderIds();

    expect(ids).not.toBeNull();
    expect([...ids!]).toEqual(["ord_live"]);
    const scopes = fake.where.mock.calls
      .filter((call) => call[0] === "branchId" && call[1] === "in")
      .map((call) => call[2]);
    expect(scopes).toEqual([["branch_live"]]);
  });

  it("fetchPayments falls back to totals.grandTotal paise when capturedAmountPaise is absent", async () => {
    serveOrders([
      {
        id: "ord_pay",
        data: {
          totals: { grandTotal: 250 },
          payment: { status: "captured" },
          createdAt: "2026-01-02T00:00:00.000Z",
        },
      },
    ]);

    const payments = await service.readPayments();

    expect(payments.rows).toHaveLength(1);
    expect(payments.rows[0].amountPaise).toBe(25000);
    expect(payments.available).toBe(true);
  });
});
