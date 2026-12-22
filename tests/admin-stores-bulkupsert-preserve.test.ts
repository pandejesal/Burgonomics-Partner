import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * P1: bulkUpsert stages from the admin_stores list snapshot, which omits
 * phone/branch links/storeStatusOverride. The open-store batch is a FULL
 * public replacement, so staging must start from the fresh public doc
 * (`{ ...existingPublic, ...store }`), and legacy private fields must carry
 * when the private raw doc lacks the key — even though normalization
 * synthesized `staff: []` / `documents: []` / default `richHours` into the
 * snapshot. Genuine snapshot values still win over both.
 */

type WireWrite = {
  collection: string;
  id: string;
  data: Record<string, any>;
  options?: { merge?: boolean };
};

const state = vi.hoisted(() => ({
  docs: new Map<string, Record<string, any>>(),
  writes: [] as WireWrite[],
}));

vi.mock("@/core/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: {
    listAdminStores: vi.fn(async () => ({ stores: [], nextCursor: null })),
    getStoreLink: vi.fn(async () => null),
    resolveAdminStoreWrite: vi.fn(async () => ({ ok: true })),
  },
}));
vi.mock("@/utils/branchScope", () => ({
  resolveStoreBranchId: vi.fn(async () => null),
  clearStoreLinkCache: vi.fn(),
}));

vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, name: string) => ({ kind: "collection", collection: name }),
  doc: (_db: unknown, collection: string, id: string) => ({ kind: "doc", collection, id }),
  query: (ref: unknown) => ref,
  getDocs: async () => ({ forEach: () => undefined }),
  getDoc: async (ref: { collection: string; id: string }) => {
    const data = state.docs.get(`${ref.collection}/${ref.id}`);
    return { exists: () => data !== undefined, data: () => data };
  },
  writeBatch: () => {
    const staged: WireWrite[] = [];
    return {
      set: (ref: { collection: string; id: string }, data: Record<string, any>, options?: { merge?: boolean }) => {
        staged.push({ collection: ref.collection, id: ref.id, data, options });
      },
      commit: async () => {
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
}));

import {
  adminStoresService,
  normalizeAdminStoreDoc,
} from "../src/admin/services/adminStoresService";

const publicWrite = (id?: string) =>
  state.writes.find((w) => w.collection === "admin_stores" && (id === undefined || w.id === id));
const privateWrite = (id?: string) =>
  state.writes.find((w) => w.collection === "admin_stores_private" && (id === undefined || w.id === id));

const legacyStaff = [
  { id: "STF-1", name: "Ravi Kumar", role: "Chef", phone: "+919820011224", email: "ravi@example.test", isOnline: true },
];
const legacyDocuments = [
  { id: "DOC-1", name: "FSSAI licence", type: "FSSAI", expiryDate: "2027-01-31", status: "active" },
];
const legacyRichHours = {
  monday: { open: "09:00", close: "21:00" },
  tuesday: { open: "09:00", close: "21:00" },
  wednesday: { open: "09:00", close: "21:00" },
  thursday: { open: "09:00", close: "21:00" },
  friday: { open: "09:00", close: "22:00" },
  saturday: { open: "09:00", close: "22:00" },
  sunday: { open: "09:00", close: "22:00", closed: true },
};

beforeEach(() => {
  state.docs.clear();
  state.writes.length = 0;
});

describe("bulkUpsert preserves fields the list snapshot omits", () => {
  it("stages { ...existingPublic, ...store }: omitted phone/branchId survive full replacement, snapshot edits win", async () => {
    state.docs.set("admin_stores/str_a", {
      name: "Old name",
      address: "Adajan Gam, Surat",
      city: "Surat",
      phone: "+919820011223",
      branchId: "br_legacy",
      partnerBranchId: "br_legacy",
      petpoojaRestId: "rest_1",
      storeStatusOverride: false,
      isOpen: true,
      status: "OPEN",
    });
    // No private doc at all.
    const snapshot = {
      id: "str_a",
      name: "Renamed",
      address: "Adajan Gam, Surat",
      city: "Surat",
      isOpen: true,
      status: "OPEN",
      // phone, branchId, partnerBranchId, petpoojaRestId deliberately omitted
    } as any;

    const result = await adminStoresService.bulkUpsert([snapshot]);

    expect(result.success).toBe(true);
    const pub = publicWrite()!;
    expect(pub.data.name).toBe("Renamed");
    expect(pub.data.phone).toBe("+919820011223");
    expect(pub.data.branchId).toBe("br_legacy");
    // Server link keys never enter the anonymous doc; the closure marker is
    // echoed unchanged from the fresh public read (rules pin it across saves).
    expect("partnerBranchId" in pub.data).toBe(false);
    expect("petpoojaRestId" in pub.data).toBe(false);
    expect(pub.data.storeStatusOverride).toBe(false);
  });

  it("carries legacy roster/documents/richHours when the private raw doc lacks them, despite synthesized snapshot defaults", async () => {
    state.docs.set("admin_stores/str_b", {
      name: "Legacy B",
      address: "Adajan Gam, Surat",
      city: "Surat",
      phone: "+919820011224",
      branchId: "br_b",
      staff: legacyStaff,
      documents: legacyDocuments,
      richHours: legacyRichHours,
    });
    state.docs.set("admin_stores_private/str_b", {}); // lacks every private key
    // Faithful snapshot: normalization synthesizes staff/documents/richHours.
    const snapshot = normalizeAdminStoreDoc("str_b", {
      name: "Legacy B",
      address: "Adajan Gam, Surat",
      city: "Surat",
    });
    expect(snapshot.staff).toEqual([]);
    expect(snapshot.documents).toEqual([]);
    expect(snapshot.richHours.monday).toEqual({ open: "10:00", close: "23:00" });

    const result = await adminStoresService.bulkUpsert([snapshot]);

    expect(result.success).toBe(true);
    const priv = privateWrite()!;
    expect(priv.data.staff).toEqual(legacyStaff);
    expect(priv.data.documents).toEqual(legacyDocuments);
    expect(priv.data.richHours).toEqual(legacyRichHours);
    const pub = publicWrite()!;
    expect("staff" in pub.data).toBe(false);
    expect("documents" in pub.data).toBe(false);
    expect("richHours" in pub.data).toBe(false);
  });

  it("snapshot and private values win: genuine edits beat legacy, and an authoritative empty private roster is not resurrected", async () => {
    // str_c: private doc carries staff: [] authoritatively; the snapshot is
    // normalized (synthesized staff: []), so legacy must NOT resurrect.
    state.docs.set("admin_stores/str_c", {
      name: "Legacy C",
      phone: "+910000000000",
      branchId: "br_c",
      staff: legacyStaff,
    });
    state.docs.set("admin_stores_private/str_c", { staff: [] });

    // str_d: private doc lacks the keys, but the snapshot carries genuine
    // edits (non-empty roster, non-default hours, new phone) — those win
    // over the legacy values instead of being overwritten by the carry.
    state.docs.set("admin_stores/str_d", {
      name: "Legacy D",
      phone: "+910000000000",
      branchId: "br_d",
      staff: legacyStaff,
      richHours: legacyRichHours,
    });
    const newStaff = [
      { id: "STF-9", name: "New Cook", role: "Chef", phone: "+919999999999", email: "cook@example.test", isOnline: false },
    ];
    const customHours = {
      monday: { open: "08:00", close: "20:00" },
      tuesday: { open: "08:00", close: "20:00" },
      wednesday: { open: "08:00", close: "20:00" },
      thursday: { open: "08:00", close: "20:00" },
      friday: { open: "08:00", close: "20:00" },
      saturday: { open: "08:00", close: "20:00" },
      sunday: { open: "08:00", close: "20:00" },
    };

    const result = await adminStoresService.bulkUpsert([
      normalizeAdminStoreDoc("str_c", { name: "Legacy C" }),
      {
        id: "str_d",
        name: "Legacy D",
        phone: "+919111111111",
        branchId: "br_d",
        staff: newStaff,
        richHours: customHours,
      } as any,
    ]);

    expect(result.success).toBe(true);
    expect(privateWrite("str_c")!.data.staff).toEqual([]);
    expect(publicWrite("str_d")!.data.phone).toBe("+919111111111");
    expect(privateWrite("str_d")!.data.staff).toEqual(newStaff);
    expect(privateWrite("str_d")!.data.richHours.monday).toEqual({ open: "08:00", close: "20:00" });
  });

  it("pins the server-owned isOpen gate to the fresh read against stale snapshots both ways", async () => {
    // str_e: Petpooja reopened it (fresh isOpen true) after this page loaded a
    // closed snapshot. An unrelated directory save (busy toggle) must not
    // overwrite the live gate with the stale false.
    state.docs.set("admin_stores/str_e", {
      name: "Outlet E",
      address: "Adajan Gam, Surat",
      city: "Surat",
      branchId: "br_e",
      partnerBranchId: "br_e",
      isOpen: true,
      isBusy: false,
      storeStatusOverride: false,
      storeStatusSource: "petpooja",
    });
    // str_f: the fresh gate is closed (no staff marker). A stale snapshot
    // claiming open must not reopen it through the directory save.
    state.docs.set("admin_stores/str_f", {
      name: "Outlet F",
      address: "Adajan Gam, Surat",
      city: "Surat",
      branchId: "br_f",
      partnerBranchId: "br_f",
      isOpen: false,
      isBusy: false,
      storeStatusOverride: false,
      storeStatusSource: "petpooja",
    });

    const result = await adminStoresService.bulkUpsert([
      {
        id: "str_e",
        name: "Outlet E renamed",
        address: "Adajan Gam, Surat",
        city: "Surat",
        isOpen: false,
        isBusy: true,
        storeStatusOverride: false,
      },
      {
        id: "str_f",
        name: "Outlet F renamed",
        address: "Adajan Gam, Surat",
        city: "Surat",
        isOpen: true,
        isBusy: true,
        storeStatusOverride: false,
      },
    ] as any);

    expect(result.success).toBe(true);
    const pubE = publicWrite("str_e")!;
    expect(pubE.data.name).toBe("Outlet E renamed");
    expect(pubE.data.isBusy).toBe(true);
    expect(pubE.data.isOpen).toBe(true);
    const pubF = publicWrite("str_f")!;
    expect(pubF.data.name).toBe("Outlet F renamed");
    expect(pubF.data.isOpen).toBe(false);
  });
});
