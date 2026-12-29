// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("sonner", () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { getAllByRole, getByRole } from "../src/test/a11yQueries";
import { AdminCampaignsPage } from "../src/admin/pages/AdminCampaignsPage";

const NAME = "Zero Delivery Blast";
// Seed localStorage in a hoisted block so marketingStorage's module-load
// constructor (static import above) reads the fixture campaign without needing
// vi.resetModules() + a dynamic import inside beforeAll.
const campaign = vi.hoisted(() => {
  const fixture = {
    id: "CAM-9001", name: "Zero Delivery Blast", description: "Undelivered run", objective: "Sales Conversion",
    channels: ["Push"], status: "Active", audienceType: "Entire Base", messageTitle: "T",
    messageBody: "B", createdAt: "2026-01-01", createdBy: "Admin",
    stats: { sent: 10, delivered: 0, clicked: 2, failed: 10, revenue: 0 },
  };
  localStorage.setItem("burg_mkt_campaigns", JSON.stringify([fixture]));
  return fixture;
});

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  localStorage.setItem("burg_mkt_campaigns", JSON.stringify([campaign]));
});

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render() {
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(AdminCampaignsPage, null)));
  });
}

describe("AdminCampaignsPage defects", () => {
  it("shows em-dash CTR, not Infinity%, when delivered=0 but sent>0", async () => {
    await render();
    expect(container.textContent).toContain("Dispatched:");
    expect(container.textContent).not.toMatch(/Infinity|NaN/);
    expect(container.textContent).toContain("—");
  });

  it("icon-only operations have campaign-specific accessible names", async () => {
    await render();
    for (const verb of ["Pause", "Duplicate", "Archive", "Delete"]) {
      const btn = getByRole(container, "button", { name: `${verb} campaign ${NAME}` });
      expect(btn.getAttribute("type")).toBe("button");
    }
  });

  it("status filter tabs expose tablist/tab + aria-selected", async () => {
    await render();
    expect(getAllByRole(container, "tablist")).toHaveLength(1);
    const tabs = getAllByRole(container, "tab");
    expect(tabs).toHaveLength(6);
    expect(tabs.filter((t) => t.getAttribute("aria-selected") === "true")).toHaveLength(1);
    expect(getByRole(container, "tab", { name: /All/ }).getAttribute("aria-selected")).toBe("true");
  });
});
