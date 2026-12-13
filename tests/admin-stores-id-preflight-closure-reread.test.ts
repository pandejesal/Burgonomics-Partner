import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression tests for two gaps in adminStoresService:
 *
 * 1. bulkUpsert did not validate outlet ids before classifying/staging.
 *    An entry with a blank/non-string/path-separator id was classified
 *    "open" and only blew up when the batch was staged (after any closed
 *    outlets in the same call had already been written via the resolver),
 *    and a duplicated id staged the same document pair twice — silently
 *    letting the later entry overwrite the earlier one while double-counting
 *    the 500-write batch ceiling. Both must now fail INVALID_INPUT with
 *    zero backend effects, before any read.
 *
 * 2. updateStore chose the open client-write path from a preflight closure
 *    read, but the transaction never re-checked staff closure against the
 *    documents it freshly read. An outlet closed between preflight and
 *    commit would take the paired write whose public full replacement drops
 *    the closure marker. The transaction must re-read the linked branch and
 *    re-run the canonical predicate, refusing with zero writes.
 *
 * The Firestore SDK is realmocked; no emulator or network is involved.
 */

type WireWrite = {
  collection: string;
  id: string;
  data: Record<string, any>;
  options?: { merge?: boolean };
};

const state = vi.hoisted(() => ({
  docs: new Map<string, Record<string, any>>(),
  // What the PREFLIGHT branch read (getDoc) sees.
  preflightBranch: null as Record<string, any> | null,
  // What the IN-TRANSACTION branch read (tx.get) sees.
  txBranch: null as Record<string, any> | null,
  reads: [] as string[],
  writes: [] as WireWrite[],
  batches: 0,
  commits: 0,
  transactions: 0,
}));

const api = vi.hoisted(() => ({
  resolveAdminStoreWrite: vi.fn(async () => ({ ok: true })),
  getStoreLink: vi.fn(async () => null),
  listAdminStores: vi.fn(async () => ({ stores: [], limit: 100, nextCursor: null })),
}));

vi.mock("@/core/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));

vi.mock("@/services/partnerFunctionsApi", () => ({ partnerFunctionsApi: api }));

vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, name: string) => ({ kind: "collection" as const, collection: name }),
  doc: (_db: unknown, collection: string, id: string) => ({
    kind: "doc" as const,
    collection,
    id,
  }),
  query: (ref: unknown) => ref,
  getDocs: async () => ({ forEach: () => undefined }),
  getDoc: async (ref: { collection: string; id: string }) => {
    const key = `${ref.collection}/${ref.id}`;
    state.reads.push(key);
    const data =
      ref.collection === "branches" ? state.preflightBranch : state.docs.get(key);
    return { exists: () => data !== undefined && data !== null, id: ref.id, data: () => data };
  },
  writeBatch: (_db: unknown) => {
    state.batches += 1;
    return {
      set: (ref: { collection: string; id: string }, data: Record<string, any>, options?: { merge?: boolean }) => {
        state.writes.push({ collection: ref.collection, id: ref.id, data, options });
      },
      commit: async () => {
        state.commits += 1;
      },
    };
  },
  runTransaction: async (
    _db: unknown,
    fn: (tx: {
      get: (ref: { collection: string; id: string }) => Promise<unknown>;
      set: (
        ref: { collection: string; id: string },
        data: Record<string, any>,
        options?: { merge?: boolean },
      ) => void;
    }) => Promise<unknown>,
  ) => {
    state.transactions += 1;
    const staged: WireWrite[] = [];
    const result = await fn({
      get: async (ref: { collection: string; id: string }) => {
        const key = `${ref.collection}/${ref.id}`;
        state.reads.push(`tx:${key}`);
        const data = ref.collection === "branches" ? state.txBranch : state.docs.get(key);
        return {
          exists: () => data !== undefined && data !== null,
          id: ref.id,
          data: () => data,
        };
      },
      set: (ref, data, options) => {
        staged.push({ collection: ref.collection, id: ref.id, data, options });
      },
    });
    // A throw inside fn discards the staged writes, like a real rollback.
    state.writes.push(...staged);
    return result;
  },
  setDoc: vi.fn(() => {
    throw new Error("setDoc must not be used");
  }),
  updateDoc: vi.fn(() => {
    throw new Error("updateDoc must not be used");
  }),
}));

import { adminStoresService } from "../src/admin/services/adminStoresService";
import { clearStoreLinkCache } from "@/utils/branchScope";
import type { RichStore } from "../src/admin/pages/storesData";

function makeStore(id: string): RichStore {
  return {
    id,
    name: "Burgonomics Test",
    address: "1 Test Street",
    city: "Surat",
    area: "Adajan",
    lat: 21.195,
    lng: 72.793,
    phone: "+919820011223",
    imageUrl: null,
    hours: { open: "10:00", close: "23:00" },
    isOpen: true,
    isBusy: false,
    isRecentlyOpened: false,
    supports: { delivery: true, takeaway: true, dineIn: true },
    etaMinutes: 30,
    richHours: {
      monday: { open: "10:00", close: "23:00" },
      tuesday: { open: "10:00", close: "23:00" },
      wednesday: { open: "10:00", close: "23:00" },
      thursday: { open: "10:00", close: "23:00" },
      friday: { open: "10:00", close: "23:00" },
      saturday: { open: "10:00", close: "23:00" },
      sunday: { open: "10:00", close: "23:00" },
    },
    email: null,
    managerName: null,
    managerPhone: null,
    webhookUrl: null,
    webhookStatus: "unknown",
    circuitBreaker: null,
    lastSyncTime: null,
    menuVersion: null,
    webhookFailures: 0,
    retryCount: 0,
    queueOrdersWaiting: 0,
    queueOrdersActive: 0,
    queueFailedJobs: 0,
    queueDeadLetters: 0,
    queueWorkerStatus: "unknown",
    todayRevenue: 0,
    todayOrders: 0,
    avgOrderValue: 0,
    customerCount: 0,
    weeklyRevenueTrend: [],
    monthlyRevenueTrend: [],
    autoAcceptOrders: false,
    kitchenDisplayEnabled: false,
    onlinePaymentEnabled: false,
    cashOnDeliveryEnabled: false,
    staff: [],
    documents: [],
    deliveryMinOrder: 0,
    deliveryMaxDistance: 0,
    media: { heroBanner: null, logo: null, gallery: [] },
  } as RichStore;
}

beforeEach(() => {
  clearStoreLinkCache();
  state.docs.clear();
  state.reads.length = 0;
  state.writes.length = 0;
  state.batches = 0;
  state.commits = 0;
  state.transactions = 0;
  state.preflightBranch = null;
  state.txBranch = null;
  api.resolveAdminStoreWrite.mockClear();
  api.getStoreLink.mockClear();
});

describe("bulkUpsert outlet-id preflight", () => {
  it("rejects duplicate outlet ids with zero backend effects", async () => {
    const res = await adminStoresService.bulkUpsert([
      makeStore("str_dup"),
      makeStore("str_dup"),
    ]);
    expect(res.success).toBe(false);
    if (res.success) return;
    expect(res.error.code).toBe("INVALID_INPUT");
    expect(res.error.retryable).toBe(false);
    expect(state.batches).toBe(0);
    expect(state.writes).toHaveLength(0);
    expect(state.reads).toHaveLength(0);
  });

  it("rejects entries with unusable outlet ids before any read or write", async () => {
    const badEntries: unknown[] = [
      null,
      {},
      { id: "" },
      { id: "   " },
      { id: 42 },
      { id: "admin_stores/str_evil" },
      { id: ".." },
    ];
    for (const bad of badEntries) {
      const res = await adminStoresService.bulkUpsert([
        makeStore("str_ok"),
        bad as RichStore,
      ]);
      expect(res.success).toBe(false);
      if (!res.success) expect(res.error.code).toBe("INVALID_INPUT");
      expect(state.batches).toBe(0);
      expect(state.writes).toHaveLength(0);
      expect(state.reads).toHaveLength(0);
    }
  });

  it("still saves distinct valid outlets in one paired batch", async () => {
    const res = await adminStoresService.bulkUpsert([
      makeStore("str_one"),
      makeStore("str_two"),
    ]);
    expect(res.success).toBe(true);
    expect(state.batches).toBe(1);
    expect(state.commits).toBe(1);
    expect(state.writes).toHaveLength(4);
  });
});

describe("updateStore in-transaction closure re-check", () => {
  function seedOpenOutlet() {
    state.docs.set("admin_stores/str_race", {
      name: "Burgonomics Race",
      city: "Surat",
      branchId: "br_race",
      isOpen: true,
      lat: 21.195,
      lng: 72.793,
    });
    state.docs.set("admin_stores_private/str_race", { staff: [] });
    state.preflightBranch = { active: true, acceptingOrdersStatus: "open" };
  }

  it("refuses the paired write when the branch was staff-closed after preflight", async () => {
    seedOpenOutlet();
    state.txBranch = { active: true, acceptingOrdersStatus: "open", storeStatusOverride: true };

    const res = await adminStoresService.updateStore("str_race", { name: "Renamed" });

    expect(res.success).toBe(false);
    if (res.success) return;
    expect(res.error.code).toBe("UPDATE_FAILED");
    expect(res.error.message).toMatch(/closed/i);
    expect(state.writes).toHaveLength(0);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
  });

  it("still writes the pair when the outlet is open at commit time (control)", async () => {
    seedOpenOutlet();
    state.txBranch = { active: true, acceptingOrdersStatus: "open" };

    const res = await adminStoresService.updateStore("str_race", { name: "Renamed" });

    expect(res.success).toBe(true);
    expect(state.transactions).toBe(1);
    expect(state.writes).toHaveLength(2);
    expect(state.writes[0].data.name).toBe("Renamed");
  });
});
