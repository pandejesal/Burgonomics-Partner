// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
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
    (b.textContent ?? "").trim().startsWith("Activate Campaign"),
  );
  expect(btn, "Activate Campaign confirm").toBeTruthy();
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
