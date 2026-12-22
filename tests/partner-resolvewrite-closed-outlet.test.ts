import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Closed-outlet directory saves (rule C).
 *
 * A staff close is SERVER state. When the locally loaded public record carries
 * the server's closure marker, or the linked branch is locally known-closed,
 * `updateStore` must hand the save to POST /admin/stores/resolveWrite with only
 * the sanitized discovery projection. The paired client transaction is kept
 * for open outlets and must remain byte-identical in its payload shape.
 *
 * Everything here is realmocked: no emulator, no Firebase app, no network.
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
  transactions: 0,
  preflightError: null as Error | null,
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
    if (state.preflightError) throw state.preflightError;
    const data = state.docs.get(key);
    return { exists: () => data !== undefined, data: () => data };
  },
  writeBatch: () => {
    throw new Error("writeBatch must not be used by updateStore");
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
        const data = state.docs.get(`${ref.collection}/${ref.id}`);
        return { exists: () => data !== undefined, data: () => data };
      },
      set: (ref, data, options) => {
        staged.push({ collection: ref.collection, id: ref.id, data, options });
      },
    });
    state.writes.push(...staged);
    return result;
  },
  setDoc: () => {
    throw new Error("setDoc must not be used by updateStore");
  },
  updateDoc: () => {
    throw new Error("updateDoc must not be used by updateStore");
  },
}));

import { adminStoresService } from "../src/admin/services/adminStoresService";
import { clearStoreLinkCache } from "@/utils/branchScope";

const openPublic = () => ({
  name: "Burgonomics Adajan",
  address: "Adajan Gam, Surat",
  city: "Surat",
  phone: "+919820011223",
  partnerBranchId: "br_open",
  isOpen: true,
  isBusy: false,
  status: "OPEN",
  lat: 21.195,
  lng: 72.793,
  supports: { delivery: true, takeaway: true, dineIn: true },
});

const serverClosedPublic = () => ({
  ...openPublic(),
  partnerBranchId: "br_closed",
  isOpen: false,
  status: "CLOSED",
  storeStatusOverride: true,
  storeStatusSource: "manual",
  storeStatusReason: "Gas leak",
  storeStatusUpdatedAt: "2026-11-28T10:00:00.000Z",
});

// server-owned close markers echoed unchanged; reason/timestamp/private keys
// remain scrubbed from the public projection.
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

function expectFailed(result: { success: boolean }): void {
  expect(result.success).toBe(false);
}

beforeEach(() => {
  clearStoreLinkCache();
  state.docs.clear();
  state.links.clear();
  state.reads.length = 0;
  state.writes.length = 0;
  state.transactions = 0;
  state.preflightError = null;
  api.resolveAdminStoreWrite.mockReset();
  api.getStoreLink.mockClear();
});

describe("adminStoresService.updateStore closed-outlet routing", () => {
  it("routes a server-closed outlet to resolveWrite with a scrubbed public doc", async () => {
    state.docs.set("admin_stores/str_closed", serverClosedPublic());
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.updateStore("str_closed", {
      name: "Renamed outlet",
      isOpen: true,
      status: "OPEN",
      storeStatusOverride: false,
      storeStatusSource: "manual",
      storeStatusReason: "caller-supplied",
      storeStatusUpdatedAt: "caller-supplied",
    } as any);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    const body = api.resolveAdminStoreWrite.mock.calls[0][0];
    expect(Object.keys(body).sort()).toEqual(["publicDoc", "storeId"]);
    expect(body.storeId).toBe("str_closed");
    expect(body.publicDoc.name).toBe("Renamed outlet");
    expectScrubbed(body.publicDoc);
    // Cached gate evidence stays; a caller's attempted reopen is not authority.
    expect(body.publicDoc.isOpen).toBe(false);
    expect(body.publicDoc.status).toBe("CLOSED");
    // The fresh server close marker/source are echoed unchanged.
    expect(body.publicDoc.storeStatusOverride).toBe(true);
    expect(body.publicDoc.storeStatusSource).toBe("manual");
    // No paired client write at all.
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("routes a PETPOOJA-sourced override and branch close through the resolver", async () => {
    state.docs.set("admin_stores/str_pos_marker", {
      ...openPublic(),
      storeStatusOverride: true,
      storeStatusSource: "petpooja",
      partnerBranchId: "br_pos_open",
    });
    state.docs.set("branches/br_pos_open", {
      active: true,
      acceptingOrdersStatus: "open",
      storeStatusSource: "petpooja",
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });
    const markerResult = await adminStoresService.updateStore("str_pos_marker", {
      name: "Renamed POS marker",
    } as any);
    expect(markerResult.success).toBe(true);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);

    api.resolveAdminStoreWrite.mockReset();
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });
    state.docs.set("admin_stores/str_pos_branch", {
      ...openPublic(),
      partnerBranchId: "br_pos_closed",
    });
    state.docs.set("branches/br_pos_closed", {
      active: true,
      acceptingOrdersStatus: "closed",
      storeStatusSource: "petpooja",
    });
    const branchResult = await adminStoresService.updateStore("str_pos_branch", {
      name: "Renamed POS branch close",
    } as any);
    expect(branchResult.success).toBe(true);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    const body = api.resolveAdminStoreWrite.mock.calls[0][0];
    expect(body.storeId).toBe("str_pos_branch");
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("routes a locally known-closed branch through the server endpoint", async () => {
    state.docs.set("admin_stores/str_branch_closed", {
      ...openPublic(),
      partnerBranchId: "br_closed",
    });
    state.docs.set("branches/br_closed", {
      active: true,
      acceptingOrdersStatus: "closed",
      storeStatusOverride: true,
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.updateStore("str_branch_closed", {
      phone: "+919820099999",
      storeStatusOverride: false,
      storeStatusSource: "petpooja",
    } as any);

    expect(result.success).toBe(true);
    expect(state.reads).toContain("branches/br_closed");
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    const body = api.resolveAdminStoreWrite.mock.calls[0][0];
    expect(body.storeId).toBe("str_branch_closed");
    expect(body.publicDoc.phone).toBe("+919820099999");
    // The caller's attempted reopen/source is dropped; no fresh marker exists
    // on this local public doc, so none is invented.
    expect(body.publicDoc.storeStatusOverride).toBeUndefined();
    expect(body.publicDoc.storeStatusSource).toBeUndefined();
    expectScrubbed(body.publicDoc);
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("keeps the existing paired transaction for an open outlet", async () => {
    state.docs.set("admin_stores/str_open", openPublic());
    state.docs.set("admin_stores_private/str_open", {
      email: "manager@example.test",
      todayRevenue: 10,
      staff: [{ id: "s1", name: "Ravi" }],
    });
    state.docs.set("branches/br_open", {
      active: true,
      acceptingOrdersStatus: "open",
    });

    const result = await adminStoresService.updateStore("str_open", {
      name: "Open Renamed",
      email: "new.manager@example.test",
      storeStatusOverride: true,
    } as any);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.transactions).toBe(1);
    expect(state.writes).toHaveLength(2);
    const [publicWrite, privateWrite] = state.writes;
    expect(publicWrite.collection).toBe("admin_stores");
    expect(publicWrite.options).toBeUndefined();
    expect(publicWrite.data.name).toBe("Open Renamed");
    expectScrubbed(publicWrite.data);
    expect(privateWrite.collection).toBe("admin_stores_private");
    expect(privateWrite.options).toEqual({ merge: true });
    expect(privateWrite.data.email).toBe("new.manager@example.test");
  });

  it("keeps the fresh isOpen gate on an open outlet while applying ordinary patches", async () => {
    state.docs.set("admin_stores/str_open", openPublic());
    state.docs.set("admin_stores_private/str_open", { email: "manager@example.test" });

    const result = await adminStoresService.updateStore("str_open", {
      name: "Open Renamed",
      isOpen: false,
      isBusy: true,
    } as any);

    expect(result.success).toBe(true);
    expect(state.transactions).toBe(1);
    const [publicWrite] = state.writes;
    expect(publicWrite.collection).toBe("admin_stores");
    expect(publicWrite.data.name).toBe("Open Renamed");
    expect(publicWrite.data.isBusy).toBe(true);
    // Server-owned customer gate: a stale/direct patch cannot close it.
    expect(publicWrite.data.isOpen).toBe(true);
  });

  it("keeps a fresh closed isOpen on an open-classified outlet against a stale reopen patch", async () => {
    state.docs.set("admin_stores/str_open", { ...openPublic(), isOpen: false });

    const result = await adminStoresService.updateStore("str_open", {
      name: "Still closed",
      isOpen: true,
    } as any);

    expect(result.success).toBe(true);
    const [publicWrite] = state.writes;
    expect(publicWrite.data.name).toBe("Still closed");
    expect(publicWrite.data.isOpen).toBe(false);
  });

  it("surfaces a server failure cleanly with no local mutation", async () => {
    state.docs.set("admin_stores/str_closed", serverClosedPublic());
    api.resolveAdminStoreWrite.mockRejectedValueOnce(
      new Error("Server refused the write"),
    );
    const before = JSON.stringify(Array.from(state.docs.entries()));

    const result = await adminStoresService.updateStore("str_closed", {
      name: "Should not be saved",
    } as any);

    expectFailed(result);
    if (result.success) throw new Error("unreachable");
    expect(result.error.code).toBe("UPDATE_FAILED");
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
    expect(JSON.stringify(Array.from(state.docs.entries()))).toBe(before);
  });

  it("fails closed when the cached authority read itself fails", async () => {
    state.preflightError = new Error("permission-denied");
    state.docs.set("admin_stores/str_open", openPublic());

    const result = await adminStoresService.updateStore("str_open", {
      name: "Should not be saved",
    } as any);

    expectFailed(result);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  // Review R2(a): the branch link is server-owned. A closed outlet must not be
  // able to re-point itself at another branch (or drop its link) through this
  // endpoint — the server authorised the write against the pre-write branch.

  it("refuses a cross-branch relink through the closed-outlet endpoint with zero mutations", async () => {
    state.docs.set("admin_stores/str_closed", serverClosedPublic()); // partnerBranchId br_closed
    const before = JSON.stringify(Array.from(state.docs.entries()));

    const result = await adminStoresService.updateStore("str_closed", {
      name: "Should not be saved",
      partnerBranchId: "br_other",
    } as any);

    expectFailed(result);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
    expect(JSON.stringify(Array.from(state.docs.entries()))).toBe(before);
  });

  it("refuses a legacy-branchId relink through the closed-outlet endpoint with zero mutations", async () => {
    state.docs.set("admin_stores/str_closed", {
      ...serverClosedPublic(),
      branchId: "br_legacy",
    });
    const before = JSON.stringify(Array.from(state.docs.entries()));

    const result = await adminStoresService.updateStore("str_closed", {
      name: "Should not be saved",
      branchId: "br_other",
    } as any);

    expectFailed(result);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
    expect(JSON.stringify(Array.from(state.docs.entries()))).toBe(before);
  });

  it("refuses clearing a branch link through the closed-outlet endpoint with zero mutations", async () => {
    state.docs.set("admin_stores/str_closed", serverClosedPublic());
    const before = JSON.stringify(Array.from(state.docs.entries()));

    const result = await adminStoresService.updateStore("str_closed", {
      partnerBranchId: null,
    } as any);

    expectFailed(result);
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
    expect(JSON.stringify(Array.from(state.docs.entries()))).toBe(before);
  });

  // Review R2(b): the canonical branch is partnerBranchId-first, then branchId,
  // and the full closure predicate includes legacy branch evidence. Both sides
  // must resolve the same branch for the chosen path to agree with the server.

  it("resolves server link first when it diverges from legacy branchId and that branch is closed", async () => {
    state.links.set("str_divergent", {
      branchId: "br_closed",
      restId: "rest_1",
    });
    state.docs.set("admin_stores/str_divergent", {
      ...openPublic(),
      branchId: "br_open",
    });
    state.docs.set("branches/br_closed", {
      active: true,
      acceptingOrdersStatus: "open",
      storeStatusOverride: true,
    });
    state.docs.set("branches/br_open", {
      active: true,
      acceptingOrdersStatus: "open",
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.updateStore("str_divergent", {
      name: "Renamed",
    } as any);

    expect(result.success).toBe(true);
    expect(state.reads).toContain("branches/br_closed");
    expect(state.reads).not.toContain("branches/br_open");
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    const body = api.resolveAdminStoreWrite.mock.calls[0][0];
    // Server owns partnerBranchId and petpoojaRestId — client never sends them.
    expect("partnerBranchId" in body.publicDoc).toBe(false);
    expect("petpoojaRestId" in body.publicDoc).toBe(false);
    expect(body.publicDoc.branchId).toBe("br_open");
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("resolves server link first when it is open even if the legacy branchId is closed", async () => {
    state.links.set("str_divergent", { branchId: "br_open", restId: null });
    state.docs.set("admin_stores/str_divergent", {
      ...openPublic(),
      branchId: "br_closed",
    });
    state.docs.set("admin_stores_private/str_divergent", { email: "m@x.test" });
    state.docs.set("branches/br_open", {
      active: true,
      acceptingOrdersStatus: "open",
    });
    state.docs.set("branches/br_closed", {
      active: true,
      acceptingOrdersStatus: "closed",
    });

    const result = await adminStoresService.updateStore("str_divergent", {
      name: "Renamed",
    } as any);

    expect(result.success).toBe(true);
    expect(state.reads).toContain("branches/br_open");
    expect(state.reads).not.toContain("branches/br_closed");
    expect(api.resolveAdminStoreWrite).not.toHaveBeenCalled();
    expect(state.transactions).toBe(1);
    expect(state.writes).toHaveLength(2);
  });

  it("routes a branch closed only by legacy acceptingOrdersStatus through the resolver", async () => {
    state.docs.set("admin_stores/str_legacy", {
      ...openPublic(),
      partnerBranchId: "br_legacy",
    });
    state.docs.set("branches/br_legacy", {
      active: true,
      acceptingOrdersStatus: "closed",
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.updateStore("str_legacy", {
      name: "Renamed",
    } as any);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("routes a branch closed only by active:false through the resolver", async () => {
    state.docs.set("admin_stores/str_legacy", {
      ...openPublic(),
      partnerBranchId: "br_legacy",
    });
    state.docs.set("branches/br_legacy", {
      active: false,
      acceptingOrdersStatus: "open",
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.updateStore("str_legacy", {
      name: "Renamed",
    } as any);

    expect(result.success).toBe(true);
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    expect(state.transactions).toBe(0);
    expect(state.writes).toHaveLength(0);
  });

  it("carries legacy staff into an ids-only private doc before the server replacement, without overwriting private values", async () => {
    const legacyStaff = [
      {
        id: "STF-1",
        name: "Ravi Kumar",
        role: "Chef",
        phone: "+919820011224",
        email: "ravi.personal@example.test",
        isOnline: true,
      },
    ];
    state.docs.set("admin_stores/str_shadowed", {
      ...serverClosedPublic(),
      staff: legacyStaff,
      email: "legacy-manager@example.test",
    });
    // Ids-only companion: its presence shadows the legacy roster, and its
    // existing email must never be overwritten by the legacy value.
    state.docs.set("admin_stores_private/str_shadowed", {
      id: "str_shadowed",
      email: "private-manager@example.test",
    });
    api.resolveAdminStoreWrite.mockResolvedValueOnce({ ok: true });

    const result = await adminStoresService.updateStore("str_shadowed", {
      name: "Renamed shadowed outlet",
    } as any);

    expect(result.success).toBe(true);
    // Exactly one carry transaction merging only the missing staff key.
    expect(state.transactions).toBe(1);
    expect(state.writes).toHaveLength(1);
    const [carryWrite] = state.writes;
    expect(carryWrite.collection).toBe("admin_stores_private");
    expect(carryWrite.id).toBe("str_shadowed");
    expect(carryWrite.options).toEqual({ merge: true });
    expect(carryWrite.data.staff).toEqual(legacyStaff);
    expect("email" in carryWrite.data).toBe(false);
    // The server replacement still happens, with no private data published.
    expect(api.resolveAdminStoreWrite).toHaveBeenCalledTimes(1);
    const body = api.resolveAdminStoreWrite.mock.calls[0][0];
    expect(body.publicDoc.name).toBe("Renamed shadowed outlet");
    expect(body.publicDoc.storeStatusOverride).toBe(true);
    expect(body.publicDoc.storeStatusSource).toBe("manual");
    expectScrubbed(body.publicDoc);
  });
});
