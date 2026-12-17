// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketingCampaign } from "./marketingData";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  campaigns: [] as unknown[],
  updateCampaignStatus: vi.fn(),
  deleteCampaign: vi.fn(),
  duplicateCampaign: vi.fn(),
}));

vi.mock("./marketingData", () => ({
  marketingStorage: {
    getCampaigns: () => mocks.campaigns,
    subscribe: () => () => undefined,
    updateCampaignStatus: mocks.updateCampaignStatus,
    deleteCampaign: mocks.deleteCampaign,
    duplicateCampaign: mocks.duplicateCampaign,
  },
}));

import {
  AdminCampaignsPage,
  getCampaignActivationBlockReason,
} from "./AdminCampaignsPage";

function campaign(overrides: Partial<MarketingCampaign>): MarketingCampaign {
  return {
    id: "CAM-1",
    name: "Winter Sale",
    description: "desc",
    objective: "Sales Conversion",
    channels: ["Push"],
    status: "Draft",
    audienceType: "Entire Base",
    messageTitle: "Hi",
    messageBody: "Body",
    createdAt: "2026-01-01 10:00:00",
    createdBy: "Admin",
    stats: { sent: 0, delivered: 0, clicked: 0, failed: 0, revenue: 0 },
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminCampaignsPage />
      </MemoryRouter>,
    );
  });
  await Promise.resolve();
}

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await Promise.resolve();
}

function buttonByLabel(label: string): HTMLButtonElement {
  const btn = container.querySelector(`button[aria-label="${label}"]`);
  expect(btn, `button ${label}`).toBeTruthy();
  return btn as HTMLButtonElement;
}

function dialogConfirmButton(): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll("button")).find((b) =>
    (b.textContent ?? "").trim().startsWith("Activate Locally"),
  );
  expect(btn, "Activate Locally confirm").toBeTruthy();
  return btn as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.campaigns = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("defect 1 — failed sends are not reported as 'Not yet sent'", () => {
  it("shows Send failed when sent=0 but failed>0", async () => {
    mocks.campaigns = [
      campaign({
        status: "Completed",
        stats: { sent: 0, delivered: 0, clicked: 0, failed: 12, revenue: 0 },
      }),
    ];
    await render();
    expect(container.textContent).toMatch(/Send failed/);
    expect(container.textContent).toMatch(/12 failed/);
    expect(container.textContent).not.toMatch(/Not yet sent/);
  });

  it("still shows Not yet sent when nothing was attempted, and Failed count after a partial send", async () => {
    mocks.campaigns = [
      campaign({
        id: "CAM-2",
        name: "Partial Run",
        status: "Completed",
        stats: { sent: 100, delivered: 80, clicked: 8, failed: 20, revenue: 500 },
      }),
      campaign({ id: "CAM-3", name: "Never Ran", status: "Draft" }),
    ];
    await render();
    expect(container.textContent).toMatch(/Failed:/);
    expect(container.textContent).toMatch(/Not yet sent/);
  });
});

describe("defect 2 — empty audience/channel cannot be activated", () => {
  it("blocks segmented campaigns with no audience selected", () => {
    expect(
      getCampaignActivationBlockReason(
        campaign({ audienceType: "Store Specific", audienceFilterValue: "  " }),
      ),
    ).toMatch(/no audience is selected/);
    expect(
      getCampaignActivationBlockReason(campaign({ channels: [] })),
    ).toMatch(/no delivery channel/);
    expect(
      getCampaignActivationBlockReason(
        campaign({ audienceType: "Store Specific", audienceFilterValue: "Downtown" }),
      ),
    ).toBeNull();
    expect(getCampaignActivationBlockReason(campaign({}))).toBeNull();
  });

  it("refuses resume in the dialog, shows the reason, and never updates status", async () => {
    mocks.campaigns = [
      campaign({ audienceType: "City Specific", audienceFilterValue: undefined }),
    ];
    await render();
    await click(buttonByLabel("Resume campaign Winter Sale"));
    expect(container.textContent).toMatch(/no audience is selected/);
    await click(dialogConfirmButton());
    expect(mocks.updateCampaignStatus).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/no audience is selected/);
    // Dialog stays open for correction rather than closing as if it succeeded.
    expect(dialogConfirmButton()).toBeTruthy();
  });

  it("still activates a valid campaign", async () => {
    mocks.campaigns = [campaign({})];
    await render();
    await click(buttonByLabel("Resume campaign Winter Sale"));
    await click(dialogConfirmButton());
    expect(mocks.updateCampaignStatus).toHaveBeenCalledWith("CAM-1", "Active");
  });
});

describe("W6-R3-F2 — campaign attribution names the acting operator", () => {
  const read = (path: string) => readFileSync(path, "utf8");

  it("requires createdBy and never stores a hardcoded identity", () => {
    const marketing = read("src/admin/pages/marketingData.ts");
    // Payload type no longer omits createdBy: every caller must supply it.
    expect(marketing).not.toContain(
      'Omit<MarketingCampaign, "id" | "createdAt" | "createdBy" | "stats">',
    );
    expect(marketing).toContain('campaign.createdBy?.trim() || "Unknown operator"');
  });

  it("passes the acting admin label from the create wizard", () => {
    const create = read("src/admin/pages/AdminCreateCampaignPage.tsx");
    expect(create).toContain("const actorLabel = actorLabelFor(admin?.fullName, role);");
    expect(create).toContain("createdBy: actorLabel,");
    expect(create).toContain('} from "./AdminCustomersPage"');
  });

  it("keeps a person's name out of every src/admin source file", () => {
    // Assembled from code points so the retired name is not itself a literal
    // in src/admin/** — only the absence check remains.
    const retiredFirstName = String.fromCharCode(74, 101, 115, 97, 108);
    const retiredName = new RegExp(retiredFirstName, "i");
    const root = "src/admin";
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        // Test files may name the historical literal as an assertion target.
        if (entry.name.includes(".test.")) continue;
        if (retiredName.test(read(full))) offenders.push(full);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
