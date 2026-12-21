import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Real directory-save path: AdminStoresPage -> bulkUpsert -> partitioned
 * writers. A staff-closed outlet must reach POST /admin/stores/resolveWrite
 * (via updateStore's scrubbed server payload); open outlets keep the single
 * paired writeBatch. Everything is realmocked: no emulator, no network.
 */

type WireWrite = {
  collection: string;
  id: string;
  data: Record<string, any>;
  options?: { merge?: boolean };
};

const state = vi.hoisted(() => ({
  docs: new Map<string, Record<string, any>>(),
  links: new Map<string, { branchId: string | null; restId: string | null }>(),
  reads: [] as string[],
  writes: [] as WireWrite[],
  batches: 0,
  commits: 0,
}));

const api = vi.hoisted(() => ({
  resolveAdminStoreWrite: vi.fn(),
  getStoreLink: vi.fn(async (storeId: string) => {
    const explicit = state.links.get(storeId);
    if (explicit) return { storeId, ...explicit };
    const docData = state.docs.get(`admin_stores/${storeId}`);
    if (docData?.partnerBranchId) {
      return { storeId, branchId: docData.partnerBranchId, restId: null };
    }
    return null;
  }),
}));

vi.mock("@/core/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));
vi.mock("@/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));
vi.mock("@/services/partnerFunctionsApi", () => ({ partnerFunctionsApi: api }));

vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, name: string) => ({
    kind: "collection",
    collection: name,
  }),
  doc: (_db: unknown, collection: string, id: string) => ({
    kind: "doc",
    collection,
    id,
  }),
  query: (ref: unknown) => ref,
  getDocs: async () => ({ forEach: () => undefined }),
  getDoc: async (ref: { collection: string; id: string }) => {
    const key = `${ref.collection}/${ref.id}`;
    state.reads.push(key);
    const data = state.docs.get(key);
    return { exists: () => data !== undefined, data: () => data };
  },
  writeBatch: () => {
    state.batches += 1;
    const staged: WireWrite[] = [];
    return {
      set: (
        ref: { collection: string; id: string },
        data: Record<string, any>,
        options?: { merge?: boolean },
      ) => {
        staged.push({ collection: ref.collection, id: ref.id, data, options });
      },
      commit: async () => {
        state.commits += 1;
        state.writes.push(...staged);
      },
    };
  },
  runTransaction: async () => {
    throw new Error("runTransaction must not be used by bulkUpsert");
  },
  setDoc: () => {
    throw new Error("setDoc must not be used by bulkUpsert");
  },
  updateDoc: () => {
    throw new Error("updateDoc must not be used by bulkUpsert");
  },
}));

import { adminStoresService } from "../src/admin/services/adminStoresService";
import { clearStoreLinkCache } from "@/utils/branchScope";

const store = (id: string, overrides: Record<string, any> = {}): any => ({
  id,
  name: `Store ${id}`,
  address: "Adajan Gam, Surat",
  city: "Surat",
  partnerBranchId: `br_${id}`,
  isOpen: true,
  status: "OPEN",
  ...overrides,
});

const cachedClosed = (
  id: string,
  overrides: Record<string, any> = {},
): Record<string, any> => ({
  ...store(id),
  isOpen: false,
  status: "CLOSED",
  storeStatusOverride: true,
  storeStatusSource: "manual",
  storeStatusReason: "Gas leak",
  storeStatusUpdatedAt: "2026-11-28T10:00:00.000Z",
  ...overrides,
});

// storeStatusOverride/storeStatusSource are server-owned close markers echoed
// unchanged onto the public projection so rules can pin them across a save.
// Reason/timestamp and private/legacy fields still must never reach it.
const FORBIDDEN_PUBLIC_KEYS = [
  "storeStatusReason",
  "storeStatusUpdatedAt",
  "acceptingOrdersStatus",
  "active",
  "email",
  "staff",
  "documents",
];

function expectScrubbed(publicDoc: Record<string, any>): void {
  for (const key of FORBIDDEN_PUBLIC_KEYS) {
    expect(key in publicDoc).toBe(false);
  }
}

beforeEach(() => {
  clearStoreLinkCache();
  state.docs.clear();
  state.links.clear();
  state.reads.length = 0;
  state.writes.length = 0;
  state.batches = 0;
  state.commits = 0;
  api.resolveAdminStoreWrite.mockReset();
  api.getStoreLink.mockClear();
});

describe("adminStoresService.bulkUpsert closed-outlet partition", () => {
  it("sends a closed store to the server with a scrubbed, link-pinned doc and commits one open batch", async () => {
    state.docs.set(
      "admin_stores/str_closed",
      cachedClosed("str_closed", {
        partnerBranchId: "br_closed",
        branchId: "br_legacy",
      }),
    );
    state.docs.set("branches/br_closed", {
      active: true,
      acceptingOrdersStatus: "open",
    });
    state.docs.set("admin_stores/str_open", store("str_open"));
    state.docs.set("branches/br_open", {
      active: true,
      acceptingOrdersStatus: "open",
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.bulkUpsert([
      store("str_closed", {
        name: "Renamed closed",
        partnerBranchId: "br_closed",
        branchId: "br_legacy",
        isOpen: true,
        status: "OPEN",
        storeStatusOverride: false,
        storeStatusSource: "caller-supplied",
      }),
      store("str_open", {
        name: "Renamed open",
        email: "manager@example.test",
      }),
    ]);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    const body = api.resolveAdminStoreWrite.mock.calls[0][0];
    expect(Object.keys(body).sort()).toEqual(["publicDoc", "storeId"]);
    expect(body.storeId).toBe("str_closed");
    expect(body.publicDoc.name).toBe("Renamed closed");
    expect("partnerBranchId" in body.publicDoc).toBe(false);
    expect("petpoojaRestId" in body.publicDoc).toBe(false);
    expect(body.publicDoc.branchId).toBe("br_legacy");
    expect(body.publicDoc.isOpen).toBe(false);
    expect(body.publicDoc.status).toBe("CLOSED");
    // The fresh server marker/source are echoed; the caller's attempted
    // reopen/source attempt is not authority and never replaces them.
    expect(body.publicDoc.storeStatusOverride).toBe(true);
    expect(body.publicDoc.storeStatusSource).toBe("manual");
    expectScrubbed(body.publicDoc);

    expect(state.batches).toBe(1);
    expect(state.commits).toBe(1);
    expect(state.writes).toHaveLength(2);
    expect(state.writes.map((entry) => entry.collection)).toEqual([
      "admin_stores",
      "admin_stores_private",
    ]);
    expect(state.writes[0].id).toBe("str_open");
    expect(state.writes[0].data.name).toBe("Renamed open");
    expect("partnerBranchId" in state.writes[0].data).toBe(false);
    expect("petpoojaRestId" in state.writes[0].data).toBe(false);
    expectScrubbed(state.writes[0].data);
    expect(state.writes[1].data.email).toBe("manager@example.test");
  });

  it("keeps an all-open directory on zero server calls and one batch commit", async () => {
    state.docs.set("admin_stores/str_a", store("str_a"));
    state.docs.set("admin_stores/str_b", store("str_b"));
    state.docs.set("branches/br_str_a", {
      active: true,
      acceptingOrdersStatus: "open",
    });
    state.docs.set("branches/br_str_b", {
      active: true,
      acceptingOrdersStatus: "open",
    });

    const result = await adminStoresService.bulkUpsert([
      store("str_a", { name: "A saved" }),
      store("str_b", { name: "B saved" }),
    ]);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.batches).toBe(1);
    expect(state.commits).toBe(1);
    expect(state.writes).toHaveLength(4);
  });

  it("reports the successful-write count when a closed-store server write fails", async () => {
    state.docs.set("admin_stores/str_c1", cachedClosed("str_c1"));
    state.docs.set("admin_stores/str_c2", cachedClosed("str_c2"));
    state.docs.set("admin_stores/str_open", store("str_open"));
    api.resolveAdminStoreWrite
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error("Server refused the write"));

    const result = await adminStoresService.bulkUpsert([
      store("str_c1", { name: "First" }),
      store("str_c2", { name: "Second" }),
      store("str_open", { name: "Open" }),
    ]);

    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.error.code).toBe("UPSERT_FAILED");
    expect(result.error.message).toMatch(/1 of 3 store writes succeeded/);
    expect(result.error.message).toMatch(/not rolled back/);
    expect(result.error.message).not.toMatch(/all stores saved/i);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(2);
    expect(state.batches).toBe(0);
    expect(state.commits).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("detects a branch closed by acceptingOrdersStatus: closed", async () => {
    state.docs.set("admin_stores/str_a", store("str_a"));
    state.docs.set("branches/br_str_a", {
      active: true,
      acceptingOrdersStatus: "closed",
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.bulkUpsert([
      store("str_a", { name: "Renamed" }),
    ]);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    expect(api.resolveAdminStoreWrite.mock.calls[0][0].storeId).toBe("str_a");
    expectScrubbed(api.resolveAdminStoreWrite.mock.calls[0][0].publicDoc);
    expect(state.batches).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("detects a branch closed by active: false", async () => {
    state.docs.set("admin_stores/str_b", store("str_b"));
    state.docs.set("branches/br_str_b", {
      active: false,
      acceptingOrdersStatus: "open",
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.bulkUpsert([
      store("str_b", { name: "Renamed" }),
    ]);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    expect(api.resolveAdminStoreWrite.mock.calls[0][0].storeId).toBe("str_b");
    expectScrubbed(api.resolveAdminStoreWrite.mock.calls[0][0].publicDoc);
    expect(state.batches).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("refuses a closed outlet's branch relink with zero writes", async () => {
    state.docs.set("admin_stores/str_closed", cachedClosed("str_closed"));
    state.docs.set("admin_stores/str_open", store("str_open"));

    const result = await adminStoresService.bulkUpsert([
      store("str_closed", { partnerBranchId: "br_other" }),
      store("str_open"),
    ]);

    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.error.message).toMatch(/0 of 2 store writes succeeded/);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.batches).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("does nothing at all for an empty array", async () => {
    const result = await adminStoresService.bulkUpsert([]);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.batches).toBe(0);
    expect(state.commits).toBe(0);
    expect(state.writes).toHaveLength(0);
    expect(state.reads).toHaveLength(0);
  });

  it("still refuses an oversized OPEN set before any write", async () => {
    const oversized = Array.from({ length: 251 }, (_, index) =>
      store(`str_${index}`),
    );

    const result = await adminStoresService.bulkUpsert(oversized);

    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.error.code).toBe("BATCH_TOO_LARGE");
    expect(result.error.message).toMatch(/502 writes/);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.batches).toBe(0);
    expect(state.commits).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("keeps the non-array guard with zero backend effects", async () => {
    const result = await adminStoresService.bulkUpsert(
      null as unknown as any[],
    );

    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.error.code).toBe("INVALID_INPUT");
    expect(state.reads).toHaveLength(0);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.batches).toBe(0);
  });
});
