/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A11y lane 2, finding (3): admin nav has no skip link, no current
 * state, and no route-change focus management.
 *
 * - A skip link is the FIRST focusable element and targets #admin-main.
 * - The active nav link carries aria-current="page" and follows the route.
 * - Moving routes focuses <main id="admin-main" tabindex="-1">;
 *   the first mount must NOT steal focus.
 */

const session = vi.hoisted(() => ({ role: "brand_owner" as string | null, signOut: vi.fn() }));

vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({
    user:
      session.role === null
        ? null
        : {
            id: "unit-operator",
            name: "Unit Operator",
            email: "operator@example.invalid",
            role: session.role,
            branchIds: ["unit-branch"],
          },
    firebaseUser: null,
    loading: false,
    signOut: session.signOut,
  }),
}));
vi.mock("../theme/ThemeContext", () => ({ useAdminTheme: () => ({ theme: "light", setTheme: vi.fn() }) }));
vi.mock("../components/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("../components/Utilities", () => ({ AdminAvatar: () => null }));

import { AdminLayout } from "./AdminLayout";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

function layout(initialPath = "/admin/orders") {
  return (
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<h2>Dashboard route</h2>} />
          <Route path="orders" element={<h2>Orders route</h2>} />
          <Route path="stores" element={<h2>Stores route</h2>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  session.role = "brand_owner";
  session.signOut.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(initialPath = "/admin/orders") {
  await act(async () => root.render(layout(initialPath)));
}

/** Tab-order members in document order (links/buttons without disabled or tabindex=-1). */
function focusableInOrder(scope: ParentNode): Element[] {
  return [...scope.querySelectorAll("a[href], button")].filter((el) => {
    if ((el as HTMLButtonElement).disabled) return false;
    if ((el as HTMLElement).tabIndex < 0) return false;
    return true;
  });
}

describe("AdminLayout navigation landmarks", () => {
  it("skip link is the first focusable element and targets the main workspace", async () => {
    await render();
    const skip = host.querySelector<HTMLAnchorElement>("a[href='#admin-main']");
    expect(skip).not.toBeNull();
    expect((skip!.textContent ?? "").toLowerCase()).toContain("skip");
    const first = focusableInOrder(host)[0];
    expect(first).toBe(skip);
    expect(host.querySelector("main#admin-main")).not.toBeNull();
  });

  it("marks the active nav link with aria-current=page and follows the route", async () => {
    await render("/admin/orders");
    const ordersLink = host.querySelector("aside a[href='/admin/orders']");
    const dashLink = host.querySelector("aside a[href='/admin']");
    expect(ordersLink).not.toBeNull();
    expect(ordersLink!.getAttribute("aria-current")).toBe("page");
    expect(dashLink?.getAttribute("aria-current")).toBeNull();
  });

  it("moving routes focuses main, but the first mount does not steal focus", async () => {
    await render("/admin/orders");
    const main = host.querySelector<HTMLElement>("main#admin-main");
    expect(main).not.toBeNull();
    // First mount leaves focus alone (body), not yanked into main.
    expect(document.activeElement).not.toBe(main);
    const storesLink = host.querySelector<HTMLAnchorElement>("aside a[href='/admin/stores']");
    expect(storesLink).not.toBeNull();
    await act(async () => storesLink!.click());
    expect(host.querySelector("main h2")?.textContent).toBe("Stores route");
    expect(document.activeElement).toBe(main);
  });
});
