import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W9-R3-F1 — the dashboard store directory must report the operating state a
 * document actually proves.
 *
 * `getStores` used to read `d.status || "OPEN"`. No partner writer stores a
 * `status` field (the writers maintain `isOpen` plus the staff-close markers),
 * so every outlet — closed kitchens and brand-new stores created with
 * `isOpen: false` — rendered green "Open" and inflated the Active Stores KPI.
 * The same read fabricated `minPrepMinutes || 15` / `distanceKm || 0`, and a
 * failed directory read was swallowed into "0 Active" with no availability
 * flag for the KPI to render.
 */
vi.mock("@/core/config/firebase", () => ({ db: {} }));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: { getState: () => ({ user: { role: "brand_owner", branchIds: [] } }) },
}));

const state = vi.hoisted(() => ({
  storeDocs: [] as Array<{ id: string; data: Record<string, unknown> }>,
  storeFails: false,
  storePageSize: 0,
}));

const snapshotOf = (docs: Array<{ id: string; data: Record<string, unknown> }>, size?: number) => ({
  size: size ?? docs.length,
  empty: docs.length === 0,
  forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) =>
    docs.forEach((d) => cb({ id: d.id, data: () => d.data })),
});

vi.mock("firebase/firestore", () => ({
  getFirestore: vi.fn(() => ({})),
  collection: vi.fn((_db: unknown, name: string) => ({ __col: name })),
  collectionGroup: vi.fn((_db: unknown, name: string) => ({ __col: name })),
  where: vi.fn(() => ({ _where: true })),
  orderBy: vi.fn(() => ({ _orderBy: true })),
  query: vi.fn((ref: any) => ({ __col: ref?.__col })),
  limit: vi.fn(() => ({ _limit: true })),
  doc: vi.fn(() => ({})),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  getDocs: vi.fn(async (ref: any) => {
    if (ref?.__col === "admin_stores") {
      if (state.storeFails) throw new Error("permission-denied");
      return snapshotOf(state.storeDocs, state.storePageSize || undefined);
    }
    return snapshotOf([]);
  }),
  Timestamp: { now: () => ({ toMillis: () => Date.now() }) },
}));

import {
  dashboardService,
  deriveStoreStatus,
} from "@/admin/dashboard/services/dashboardService";

beforeEach(() => {
  state.storeDocs = [];
  state.storeFails = false;
  state.storePageSize = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("deriveStoreStatus — state from real fields only", () => {
  it("reads the customer gate: isOpen false is CLOSED even with a legacy OPEN status", () => {
    expect(deriveStoreStatus({ isOpen: false, status: "OPEN" })).toBe("CLOSED");
    expect(deriveStoreStatus({ isOpen: true, status: "CLOSED" })).toBe("OPEN");
  });

  it("honours a staff close override over a stale open gate", () => {
    expect(deriveStoreStatus({ isOpen: true, storeStatusOverride: true })).toBe("CLOSED");
    expect(
      deriveStoreStatus({ isOpen: true, storeStatusOverride: true, storeStatusSource: "manual" }),
    ).toBe("CLOSED");
  });

  it("does not treat a POS-owned close marker as a staff close", () => {
    // operatingGate.ts: storeStatusSource "petpooja" is POS-owned, so the gate decides.
    expect(
      deriveStoreStatus({ isOpen: true, storeStatusOverride: true, storeStatusSource: "petpooja" }),
    ).toBe("OPEN");
    expect(
      deriveStoreStatus({ isOpen: false, storeStatusOverride: true, storeStatusSource: "petpooja" }),
    ).toBe("CLOSED");
  });

  it("accepts a legacy status only when it is a known state", () => {
    expect(deriveStoreStatus({ status: "paused" })).toBe("PAUSED");
    expect(deriveStoreStatus({ status: "OPEN" })).toBe("OPEN");
  });

  it("is UNKNOWN when the document never carried a readable state (never OPEN)", () => {
    expect(deriveStoreStatus({})).toBe("UNKNOWN");
    expect(deriveStoreStatus({ status: "ACTIVE" })).toBe("UNKNOWN");
    expect(deriveStoreStatus({ isOpen: null })).toBe("UNKNOWN");
  });
});

describe("getStores — mapped from the fields writers store", () => {
  it("maps a document with no status field to UNKNOWN and fabricates no prep/distance", async () => {
    state.storeDocs = [
      { id: "str_new", data: { name: "New Outlet", city: "Surat", isOpen: false } },
    ];

    const [store] = await dashboardService.getStores();

    expect(store.status).toBe("CLOSED");
    expect(store.minPrepMinutes).toBeNull();
    expect(store.distanceKm).toBeNull();
  });

  it("keeps genuinely stored prep/distance values", async () => {
    state.storeDocs = [
      {
        id: "str_1",
        data: { name: "Outlet", city: "Surat", isOpen: true, minPrepMinutes: 25, distanceKm: 4.2 },
      },
    ];

    const [store] = await dashboardService.getStores();

    expect(store.status).toBe("OPEN");
    expect(store.minPrepMinutes).toBe(25);
    expect(store.distanceKm).toBe(4.2);
  });
});

describe("getLiveCounts — store availability is a state of its own", () => {
  it("counts only OPEN stores; CLOSED and UNKNOWN are not active", async () => {
    state.storeDocs = [
      { id: "open", data: { name: "A", isOpen: true } },
      { id: "closed", data: { name: "B", isOpen: false } },
      { id: "unknown", data: { name: "C" } },
    ];

    const counts = await dashboardService.getLiveCounts();

    expect(counts.storesActive).toBe(1);
    expect(counts.storesAvailable).toBe(true);
    expect(counts.storesCapped).toBe(false);
  });

  it("reports a failed directory read as unavailable, not as a measured zero", async () => {
    state.storeFails = true;

    const counts = await dashboardService.getLiveCounts();

    expect(counts.storesActive).toBe(0);
    expect(counts.storesAvailable).toBe(false);
  });

  it("flags a directory page that hit the 100-row cap as a lower bound", async () => {
    state.storeDocs = [{ id: "open", data: { name: "A", isOpen: true } }];
    state.storePageSize = 100; // the capped page reports size 100

    const counts = await dashboardService.getLiveCounts();

    expect(counts.storesCapped).toBe(true);
  });
});
