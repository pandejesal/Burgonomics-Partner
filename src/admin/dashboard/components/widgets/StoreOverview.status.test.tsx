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
const stores = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));

vi.mock("../../hooks/useDashboardData", () => ({
  useStores: () => ({
    data: stores.rows,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

import { StoreOverview } from "./StoreOverview";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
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
