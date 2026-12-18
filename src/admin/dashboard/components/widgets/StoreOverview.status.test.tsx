/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W9-R3-F1 — StoreOverview used `store.status === "OPEN"` on a service that
 * defaulted every missing status to "OPEN". An outlet with no readable state
 * must now render a grey "Status unknown" badge, never a green "Open".
 */
const stores = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, capped: false }));
const navigateSpy = vi.hoisted(() => vi.fn());

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigateSpy };
});

vi.mock("../../hooks/useDashboardData", () => ({
  useStores: () => ({
    data: stores.rows,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
    capped: stores.capped,
  }),
}));

import { StoreOverview } from "./StoreOverview";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  navigateSpy.mockClear();
  stores.capped = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <StoreOverview />
      </MemoryRouter>,
    );
  });
}

describe("StoreOverview operating-state badges", () => {
  it("renders Status unknown for an outlet with no readable state", async () => {
    stores.rows = [
      { id: "a", name: "Unknown Outlet", city: "Surat", state: "GJ", status: "UNKNOWN" },
    ];
    await render();

    expect(host.textContent).toContain("Status unknown");
    expect(host.textContent).not.toMatch(/\bOpen\b/);
  });

  it("discloses a capped directory read as a lower bound", async () => {
    stores.rows = [
      { id: "a", name: "Open Outlet", city: "Surat", state: "GJ", status: "OPEN" },
    ];
    stores.capped = true;
    await render();

    expect(host.textContent).toContain("directory read is capped");
    expect(host.textContent).toContain("lower bound");
  });

  it("does not imply a complete directory on an uncapped read", async () => {
    stores.rows = [
      { id: "a", name: "Open Outlet", city: "Surat", state: "GJ", status: "OPEN" },
    ];
    stores.capped = false;
    await render();

    expect(host.textContent).not.toContain("directory read is capped");
  });

  it("keeps Open and Closed badges for measured states", async () => {
    stores.rows = [
      { id: "a", name: "Open Outlet", city: "Surat", state: "GJ", status: "OPEN" },
      { id: "b", name: "Closed Outlet", city: "Surat", state: "GJ", status: "CLOSED" },
    ];
    await render();

    expect(host.textContent).toContain("Open");
    expect(host.textContent).toContain("Closed");
    expect(host.textContent).not.toContain("Status unknown");
  });
});

describe("StoreOverview outlet row keyboard access", () => {
  it("is a focusable control activated by Enter and Space", async () => {
    stores.rows = [
      { id: "a", name: "Open Outlet", city: "Surat", state: "GJ", status: "OPEN" },
    ];
    await render();

    const row = [...host.querySelectorAll('[role="button"]')].find((el) =>
      (el.textContent ?? "").includes("Open Outlet"),
    ) as HTMLElement | undefined;
    expect(row).toBeTruthy();
    // Reachable by Tab and announced as a control.
    expect(row!.tabIndex).toBe(0);
    expect(row!.getAttribute("aria-label")).toContain("Open Outlet");

    navigateSpy.mockClear();
    await act(async () => {
      row!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(navigateSpy).toHaveBeenCalledWith("/admin/stores");

    navigateSpy.mockClear();
    await act(async () => {
      row!.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(navigateSpy).toHaveBeenCalledWith("/admin/stores");
  });
});
