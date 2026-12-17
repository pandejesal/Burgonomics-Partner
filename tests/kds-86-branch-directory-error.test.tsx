// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MenuItem } from "@/types";

/**
 * W5-R3-F9 — `/kds` ignored `useBranches().isError`. With a global role, a
 * rejected outlet-directory read and an empty board, the 86 drawer fell through
 * to "Ask a brand admin to assign this account to an outlet" — advice that can
 * never fix a failed read and is wrong for a brand owner in the first place.
 *
 * The drawer now receives the directory state and a retry callback: a failed
 * read says the outlet list could not be loaded and offers a working retry,
 * while the assignment wording stays for scoped roles with no outlet list.
 */

const items: MenuItem[] = [
  {
    id: "item-1",
    name: "Classic Smash Burger",
    description: "",
    price: 199,
    categoryId: "burgers",
    category: "Burgers",
    inStock: true,
    isAvailable: true,
    available: true,
  } as MenuItem,
];

vi.mock("@/features/menu/hooks/useBranchMenu", () => ({
  useBranchMenu: () => ({
    items,
    toggleAvailability: { mutate: vi.fn(), isPending: false },
    markItem86: { mutate: vi.fn(), isPending: false },
  }),
}));

import { KDSQuick86Drawer } from "../src/features/kds/components/KDSQuick86Drawer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

async function renderDrawer(element: React.ReactElement): Promise<string> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  // The drawer portals into document.body, not into the render container.
  return (document.body.textContent ?? "").replace(/\s+/g, " ");
}

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("KDS 86 drawer outlet-directory failure", () => {
  it("names the failed outlet read for a global role and offers a retry", async () => {
    const retry = vi.fn();
    const text = await renderDrawer(
      <KDSQuick86Drawer
        isOpen
        onClose={() => {}}
        branchId={null}
        branchDirectoryState="error"
        onRetryBranchDirectory={retry}
        isGlobalRole
      />,
    );

    expect(text).toContain("the outlet list could not be loaded");
    expect(text).toContain("Retry outlet list");
    // A brand owner must never be told to ask a brand admin for an assignment.
    expect(text).not.toContain("Ask a brand admin");
    expect(text).not.toContain("no single outlet to mark");

    const button = document.querySelector(
      '[data-testid="86-drawer-retry-directory"]',
    ) as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    await act(async () => {
      button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("keeps the assignment wording for a scoped role with no outlet list", async () => {
    const text = await renderDrawer(
      <KDSQuick86Drawer
        isOpen
        onClose={() => {}}
        branchId={null}
        branchDirectoryState="ok"
        isGlobalRole={false}
      />,
    );

    expect(text).toContain("Ask a brand admin to assign this account");
    expect(text).not.toContain("could not be loaded");
    expect(document.querySelector('[data-testid="86-drawer-retry-directory"]')).toBeNull();
  });

  it("does not tell a global role with an empty directory to ask for an assignment", async () => {
    const text = await renderDrawer(
      <KDSQuick86Drawer isOpen onClose={() => {}} branchId={null} isGlobalRole />,
    );
    expect(text).toContain("Add an outlet in Stores");
    expect(text).not.toContain("Ask a brand admin");
  });
});

describe("KDSPage wiring guard", () => {
  it("threads the branch-directory error and retry into the drawer", () => {
    const source = readFileSync("src/pages/KDSPage.tsx", "utf8");
    expect(source).toContain("isError: branchDirectoryFailed");
    expect(source).toContain("refetch: refetchBranchDirectory");
    expect(source).toContain("branchDirectoryState={branchDirectoryFailed ? 'error' : 'ok'}");
    expect(source).toContain("onRetryBranchDirectory=");
    expect(source).toContain("isGlobalRole={isGlobalRole(user?.role)}");
  });
});
