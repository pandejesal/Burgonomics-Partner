// @vitest-environment jsdom
/**
 * Admin → Stores: the open/close + busy controls and the customer-gate confirm
 * dialog (A11Y-06, audit findings 1 and 3).
 *
 * BEFORE:
 *  - OPEN/CLOSED and BUSY/NORMAL were `<span onClick>`: no role, no focus stop,
 *    no keyboard activation, no announced state. A keyboard user could not reach
 *    the customer gate at all, and a screen reader heard two loose words.
 *  - The "CONFIRM TOGGLE STORE" dialog had role=dialog aria-modal but no
 *    accessible name, no focus trap and no Escape handling, so it announced as
 *    "dialog", Tab walked out behind the overlay, and Escape did nothing.
 *
 * AFTER: real <button type="button"> controls whose accessible names carry the
 * visible state text plus the target store ("OPEN — toggle store status for
 * <store>", "NORMAL QUEUE — toggle queue status for <store>") with
 * aria-pressed, and a dialog named by its heading + description, focusing
 * Cancel (the safe action), containing Tab and closing on Escape whenever no
 * write is in flight.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAllByRole, getByRole, queryByRole } from "../src/test/a11yQueries";

const sdk = vi.hoisted(() => {
  type Row = { id: string; data: Record<string, any> };
  const state = {
    publicRows: [] as Row[],
    privateRows: [] as Row[],
  };
  const snap = (rows: Row[]) => {
    const entries = rows.map((r) => ({ id: r.id, data: () => r.data }));
    return {
      empty: entries.length === 0,
      size: entries.length,
      docs: entries,
      forEach: (cb: (d: { id: string; data: () => Record<string, any> }) => void) =>
        entries.forEach(cb),
    };
  };
  return { state, snap };
});

const toastSpy = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  loading: vi.fn(() => "toast-1"),
  dismiss: vi.fn(),
}));

const apiSpy = vi.hoisted(() => ({
  syncPetpoojaMenu: vi.fn(async () => ({ itemCount: 0, categoriesCount: 0 })),
  setStoreOperatingStatus: vi.fn(),
  listAdminStores: vi.fn(async () => ({
    stores: sdk.state.publicRows.map((row) => ({ id: row.id, ...row.data })),
    limit: 100,
    nextCursor: null,
  })),
  getStoreLink: vi.fn(async (storeId: string) => {
    const row = sdk.state.publicRows.find((r) => r.id === storeId);
    const branchId = row?.data?.partnerBranchId ?? row?.data?.branchId ?? null;
    if (!branchId) return null;
    return { storeId, branchId, restId: null };
  }),
}));

vi.mock("sonner", () => ({ toast: toastSpy }));
vi.mock("@/services/partnerFunctionsApi", () => ({ partnerFunctionsApi: apiSpy }));

vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, name: string) => ({ kind: "collection", collection: name }),
  doc: (_db: unknown, collection: string, id: string) => ({ kind: "doc", collection, id }),
  query: (ref: unknown) => ref,
  getDocs: async (ref: { collection: string }) =>
    sdk.snap(
      ref.collection === "admin_stores_private" ? sdk.state.privateRows : sdk.state.publicRows,
    ),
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
  useAuthStore: () => ({ user: { id: "brand_1", role: "brand_owner" } }),
}));
vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({
    role: "brand_owner",
    isDeveloper: true,
    permissions: ["admin.developer"],
    admin: { id: "brand_1", fullName: "Ops" },
    assignedStoreIds: [],
  }),
}));

import { AdminStoresPage } from "../src/admin/pages/AdminStoresPage";
import { clearStoreLinkCache } from "@/utils/branchScope";

const storeName = "Burgonomics Adajan";

const publicRow = {
  id: "str_linked",
  data: {
    name: storeName,
    address: "Adajan Gam, Surat",
    city: "Surat",
    area: "Adajan",
    lat: 21.195,
    lng: 72.793,
    phone: "+919820011223",
    isOpen: true,
    isBusy: false,
    partnerBranchId: "branch_adajan",
    supports: { delivery: true, takeaway: true, dineIn: true },
    hours: { open: "10:00", close: "23:00" },
  },
};

let container: HTMLDivElement;
let root: Root;

async function flush(times = 8) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render() {
  await act(async () => {
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(AdminStoresPage, null)),
    );
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush(4);
}

async function press(key: string) {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
  await flush(2);
}

/**
 * Keyboard activation. jsdom does not implement a browser's default action for
 * Enter/Space on a button, so the control must BE a native button (the only
 * shape assistive tech and the UA activate) and we then dispatch the click the
 * UA would synthesise.
 */
async function pressEnter(control: Element) {
  expect(control.tagName).toBe("BUTTON");
  expect(control.getAttribute("type")).toBe("button");
  await act(async () => {
    (control as HTMLElement).focus();
  });
  await click(control);
}

beforeEach(() => {
  clearStoreLinkCache();
  sdk.state.publicRows = [publicRow];
  sdk.state.privateRows = [];
  apiSpy.setStoreOperatingStatus.mockReset();
  toastSpy.success.mockClear();
  toastSpy.error.mockClear();
  toastSpy.error.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("A11Y-06: store status controls are real, stateful buttons", () => {
  const openLabel = `OPEN — toggle store status for ${storeName}`;
  const closedLabel = `CLOSED — toggle store status for ${storeName}`;
  const busyLabel = `NORMAL QUEUE — toggle queue status for ${storeName}`;

  it("exposes the open/close pill as a button named for its state and target", async () => {
    await render();

    const openClose = getByRole(container, "button", { name: openLabel });
    expect(openClose.getAttribute("aria-pressed")).toBe("true");
    // The pill wording is unchanged for sighted operators, and the accessible
    // name contains it (WCAG 2.5.3 "Label in Name").
    expect(openClose.textContent?.trim()).toBe("OPEN");
  });

  it("exposes the busy pill as a button announcing its own pressed state", async () => {
    await render();

    const busy = getByRole(container, "button", { name: busyLabel });
    expect(busy.getAttribute("aria-pressed")).toBe("false");
    expect(busy.textContent?.trim()).toBe("NORMAL QUEUE");
  });

  it("opens the confirmation from a keyboard-activated status button", async () => {
    await render();

    const openClose = getByRole(container, "button", { name: openLabel });
    await pressEnter(openClose);

    expect(queryByRole(document.body, "dialog")).not.toBeNull();
    // Nothing is written until the operator confirms.
    expect(apiSpy.setStoreOperatingStatus).not.toHaveBeenCalled();
  });

  it("closes through POST /stores/setOperatingStatus after confirming", async () => {
    apiSpy.setStoreOperatingStatus.mockResolvedValue({
      success: true,
      branchId: "branch_adajan",
      status: "closed",
      storeId: "str_linked",
      storeStatusOverride: true,
    });
    await render();

    await pressEnter(getByRole(container, "button", { name: openLabel }));
    await click(getByRole(document.body, "button", { name: "Confirm Toggle State" }));

    expect(apiSpy.setStoreOperatingStatus).toHaveBeenCalledWith({
      branchId: "branch_adajan",
      status: "closed",
    });
    // Re-rendered as closed: the accessible name and pressed state follow it.
    const reopened = getByRole(container, "button", { name: closedLabel });
    expect(reopened.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("A11Y-06: the confirm dialog is a labelled, trapped modal", () => {
  const openLabel = `OPEN — toggle store status for ${storeName}`;

  async function openDialog() {
    await render();
    await pressEnter(getByRole(container, "button", { name: openLabel }));
  }

  it("is named by its heading and described by its body copy", async () => {
    await openDialog();

    const dialog = getByRole(document.body, "dialog", {
      name: "CLOSE Burgonomics Outlet POS?",
    });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const describedBy = dialog.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const description = document.getElementById(describedBy!)?.textContent ?? "";
    expect(description).toContain(storeName);
  });

  it("moves initial focus to Cancel, the safe action", async () => {
    await openDialog();

    // Both the header X and the Cancel button answer to "Cancel"; the safe
    // action is the one with visible text.
    const cancels = getAllByRole(document.body, "button", { name: "Cancel" });
    expect(cancels.length).toBeGreaterThan(0);
    expect((document.activeElement?.textContent ?? "").trim()).toBe("Cancel");
    expect(cancels).toContain(document.activeElement);
  });

  it("keeps Tab inside the dialog instead of letting it escape to the page", async () => {
    await openDialog();

    const confirm = getByRole(document.body, "button", { name: "Confirm Toggle State" });
    await act(async () => {
      (confirm as HTMLElement).focus();
    });
    await press("Tab");

    const dialog = getByRole(document.body, "dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    // Wrapped to the first focusable control in the dialog (the header X).
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Cancel");
  });

  it("closes on Escape and returns focus to the invoking control", async () => {
    await render();
    const trigger = getByRole(container, "button", { name: openLabel });
    await pressEnter(trigger);

    await press("Escape");

    expect(queryByRole(document.body, "dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(apiSpy.setStoreOperatingStatus).not.toHaveBeenCalled();
  });
});
