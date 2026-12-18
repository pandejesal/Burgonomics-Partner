// @vitest-environment jsdom
/**
 * Admin accessibility lane 3 (medium findings), Admin → Stores.
 *
 * (1) Radar pins were mouse-only `<g onClick>` nodes and the sidebar rows were
 *     mouse-only `<div onClick>` nodes; both encoded state only in dot colour.
 * (2) The search box had only a placeholder and the filter `<select>`s had
 *     unassociated `<span>` labels.
 * (3) The unavailable POS sync controls carried their reason in `title` and
 *     were natively `disabled` — unreachable by Tab and undiscoverable.
 * (4) The initial directory spinner had no accessible status announcement.
 *
 * These tests assert the observable keyboard/AT contract, not markup trivia.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAllByRole, getByRole, queryByRole } from "../src/test/a11yQueries";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const harness = vi.hoisted(() => {
  type Row = { id: string; data: Record<string, unknown> };
  const state = {
    publicRows: [] as Row[],
    privateRows: [] as Row[],
    // A pending promise holds the directory in its loading state on demand.
    loadGate: null as Promise<void> | null,
    role: "brand_owner",
    isDeveloper: true,
    permissions: ["admin.developer"] as string[],
  };
  const snap = (rows: Row[]) => {
    const entries = rows.map((row) => ({ id: row.id, data: () => row.data }));
    return {
      empty: entries.length === 0,
      size: entries.length,
      docs: entries,
      forEach: (callback: (doc: { id: string; data: () => Record<string, unknown> }) => void) =>
        entries.forEach(callback),
    };
  };
  return { state, snap };
});

const apiSpy = vi.hoisted(() => ({
  syncPetpoojaMenu: vi.fn(async () => ({ itemCount: 0, categoriesCount: 0 })),
  setStoreOperatingStatus: vi.fn(),
  listAdminStores: vi.fn(async () => {
    if (harness.state.loadGate) await harness.state.loadGate;
    return {
      stores: harness.state.publicRows.map((row) => ({ id: row.id, ...row.data })),
      limit: 100,
      nextCursor: null,
    };
  }),
  getStoreLink: vi.fn(async (storeId: string) => {
    const row = harness.state.publicRows.find((r) => r.id === storeId);
    const branchId = row?.data?.partnerBranchId ?? row?.data?.branchId ?? null;
    if (!branchId) return null;
    return { storeId, branchId, restId: null };
  }),
}));

// Console analytics are a separate, lazily loaded chart; the radar contract
// under test does not depend on it and its private-data fixtures are out of scope.
vi.mock("../src/admin/pages/StoreAnalyticsCharts", () => ({ default: () => null }));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(() => "toast-1"),
    dismiss: vi.fn(),
  },
}));
vi.mock("@/services/partnerFunctionsApi", () => ({ partnerFunctionsApi: apiSpy }));
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, name: string) => ({ kind: "collection", collection: name }),
  doc: (_db: unknown, collection: string, id: string) => ({ kind: "doc", collection, id }),
  query: (ref: unknown) => ref,
  getDocs: async (ref: { collection: string }) => {
    if (harness.state.loadGate) await harness.state.loadGate;
    return harness.snap(
      ref.collection === "admin_stores_private"
        ? harness.state.privateRows
        : harness.state.publicRows,
    );
  },
  getDoc: async () => ({ exists: () => false }),
  writeBatch: () => ({ set: () => undefined, commit: async () => undefined }),
  runTransaction: async () => {
    throw new Error("no transaction expected in this page test");
  },
  setDoc: () => undefined,
  updateDoc: () => undefined,
  limit: (n: number) => n,
}));
vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: harness.state.role === "brand_owner" ? "brand_1" : "reg_1", role: harness.state.role } }),
}));
vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({
    role: harness.state.role,
    isDeveloper: harness.state.isDeveloper,
    permissions: harness.state.permissions,
    admin: { id: "brand_1", fullName: "Ops" },
    assignedStoreIds: [],
  }),
}));

import { AdminStoresPage } from "../src/admin/pages/AdminStoresPage";
import { clearStoreLinkCache } from "@/utils/branchScope";

const SEARCH_NAME = "Search by name, area, city, petpoojaRestId...";
const SYNC_REASON = /not available for your role/i;

function publicRow(id: string, name: string, city: string, lat: number, lng: number, isOpen: boolean, isBusy: boolean) {
  return {
    id,
    data: {
      name,
      city,
      area: id,
      address: "Test address",
      lat,
      lng,
      phone: "+919820011223",
      isOpen,
      isBusy,
      partnerBranchId: `branch_${id}`,
      supports: { delivery: true, takeaway: true, dineIn: true },
      hours: { open: "10:00", close: "23:00" },
    },
  };
}

let container: HTMLDivElement;
let root: Root;

async function flush(times = 8) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderPage() {
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(AdminStoresPage, null)));
  });
  await flush();
}

async function renderRadar() {
  await renderPage();
  await click(getByRole(container, "button", { name: "Logistics Radar" }));
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush(4);
}

async function pressKey(element: Element, key: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await flush(4);
}

/** The referenced description element, mirroring `aria-describedby` resolution. */
function describedText(rootNode: ParentNode, element: Element): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => Array.from(rootNode.querySelectorAll("[id]")).find((node) => node.id === id)?.textContent ?? "")
    .join(" ")
    .trim();
}

beforeEach(() => {
  clearStoreLinkCache();
  harness.state.publicRows = [
    publicRow("str_open", "Burgonomics Adajan", "Surat", 21.195, 72.793, true, false),
    publicRow("str_busy", "Burgonomics Satellite", "Ahmedabad", 21.15, 72.8, true, true),
    publicRow("str_closed", "Burgonomics Vesu", "Surat", 21.19, 72.79, false, false),
  ];
  harness.state.privateRows = [];
  harness.state.loadGate = null;
  harness.state.role = "brand_owner";
  harness.state.isDeveloper = true;
  harness.state.permissions = ["admin.developer"];
  apiSpy.syncPetpoojaMenu.mockClear();
  apiSpy.setStoreOperatingStatus.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("finding 1 — radar pins and status dots are keyboard operable and named", () => {
  it("reaches every pin with Tab and includes its operating state in the name", async () => {
    await renderRadar();

    const pins = getAllByRole(container, "button").filter((node) => node.tagName.toLowerCase() === "g");
    expect(pins).toHaveLength(3);
    const names = pins.map((pin) => (pin.getAttribute("aria-label") ?? "").trim());
    expect(names).toContain("Burgonomics Adajan — Open — open outlet console on radar");
    expect(names).toContain("Burgonomics Satellite — Busy — open outlet console on radar");
    expect(names).toContain("Burgonomics Vesu — Closed — open outlet console on radar");
    for (const pin of pins) {
      expect(pin.getAttribute("tabindex")).toBe("0");
    }
  });

  it("opens the named outlet when Enter activates a focused pin", async () => {
    await renderRadar();
    const pin = getByRole(container, "button", {
      name: "Burgonomics Adajan — Open — open outlet console on radar",
    });
    await act(async () => {
      (pin as unknown as SVGElement).focus();
    });
    expect(document.activeElement).toBe(pin);

    await pressKey(pin, "Enter");
    expect(getByRole(container, "button", { name: "← Back to Outlets Directory" })).toBeTruthy();
  });

  it("opens the named outlet when Space activates a focused pin", async () => {
    await renderRadar();
    const pin = getByRole(container, "button", {
      name: "Burgonomics Vesu — Closed — open outlet console on radar",
    });
    await pressKey(pin, " ");
    expect(getByRole(container, "button", { name: "← Back to Outlets Directory" })).toBeTruthy();
  });

  it("exposes a visible colour-to-state legend", async () => {
    await renderRadar();
    const legend = getByRole(container, "group", { name: "Radar status legend" });
    for (const state of ["Open", "Busy", "Closed"]) {
      expect(legend.textContent).toContain(state);
    }
  });

  it("makes each sidebar store row a named button with textual state", async () => {
    await renderRadar();
    const row = getByRole(container, "button", {
      name: "Burgonomics Satellite — Busy — open outlet console",
    });
    expect(row.tagName).toBe("BUTTON");
    expect(row.textContent).toContain("Busy");
    await click(row);
    expect(getByRole(container, "button", { name: "← Back to Outlets Directory" })).toBeTruthy();
  });
});

describe("finding 2 — search and filter controls resolve by accessible name", () => {
  it("labels the search input and hides its decorative icon", async () => {
    await renderPage();
    const search = getByRole(container, "textbox", { name: SEARCH_NAME });
    expect(search.getAttribute("type")).toBe("text");
    expect(search.parentElement?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it("associates every filter select with its existing visible label text", async () => {
    await renderPage();
    for (const name of ["City:", "POS State:", "Petpooja Sync:"]) {
      const select = getByRole(container, "combobox", { name });
      expect(select.tagName).toBe("SELECT");
      const label = Array.from(container.querySelectorAll("label")).find((node) => node.htmlFor === select.id);
      expect(label).toBeTruthy();
      expect(label?.textContent?.trim()).toBe(name);
    }
  });
});

describe("finding 3 — unavailable sync controls keep their reason in the accessible description", () => {
  async function renderWithoutSyncPermission() {
    harness.state.role = "regional_manager";
    harness.state.isDeveloper = false;
    harness.state.permissions = [];
    await renderPage();
  }

  it("keeps POS Batch Sync focusable, aria-disabled and described", async () => {
    await renderWithoutSyncPermission();
    const batch = getByRole(container, "button", { name: /POS Batch Sync/ });
    expect(batch.hasAttribute("disabled")).toBe(false);
    expect(batch.getAttribute("aria-disabled")).toBe("true");
    expect(batch.getAttribute("tabindex") ?? "0").not.toBe("-1");
    expect(describedText(container, batch)).toMatch(SYNC_REASON);
    await click(batch);
    expect(apiSpy.syncPetpoojaMenu).not.toHaveBeenCalled();
  });

  it("keeps the per-store Sync Menu focusable, aria-disabled and described", async () => {
    await renderWithoutSyncPermission();
    // The per-store control lives in the list view; grid cards have no sync.
    await click(getByRole(container, "button", { name: "list View" }));
    const rowSync = getByRole(container, "button", { name: `Sync Menu for Burgonomics Adajan` });
    expect(rowSync.hasAttribute("disabled")).toBe(false);
    expect(rowSync.getAttribute("aria-disabled")).toBe("true");
    expect(rowSync.getAttribute("tabindex") ?? "0").not.toBe("-1");
    expect(describedText(container, rowSync)).toMatch(SYNC_REASON);
    await click(rowSync);
    expect(apiSpy.syncPetpoojaMenu).not.toHaveBeenCalled();
  });
});

describe("finding 4 — the directory loading state is announced", () => {
  it("announces 'Loading outlet directory' while loading and stops when loaded", async () => {
    let release!: () => void;
    harness.state.loadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => {
      root.render(React.createElement(MemoryRouter, null, React.createElement(AdminStoresPage, null)));
    });
    await flush(2);

    const status = getByRole(container, "status", { name: "Loading outlet directory" });
    expect(status.textContent).toContain("Loading outlet directory");

    await act(async () => {
      release();
    });
    await flush();

    expect(queryByRole(container, "status", { name: "Loading outlet directory" })).toBeNull();
    expect(getByRole(container, "textbox", { name: SEARCH_NAME })).toBeTruthy();
  });
});

describe("finding 5 — the directory export defers blob URL revocation", () => {
  it("revokes on a later task, never in the same tick as the download click", async () => {
    await renderPage();
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:stores-export");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      await click(getByRole(container, "button", { name: "Export CSV" }));

      expect(create).toHaveBeenCalledTimes(1);
      expect(anchorClick).toHaveBeenCalledTimes(1);
      // Revoking in the same tick can abort the download in some browsers.
      expect(revoke).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(revoke).toHaveBeenCalledWith("blob:stores-export");
    } finally {
      vi.useRealTimers();
      create.mockRestore();
      revoke.mockRestore();
      anchorClick.mockRestore();
    }
  });
});
