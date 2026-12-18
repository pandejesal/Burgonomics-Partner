// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W8-R3-F14 — a store card with no measured status rendered
 * `storeStates[store.id] || selectedState`, so the currently selected outlet's
 * live state leaked onto another store's card. The fallback is STANDBY_STATE.
 */
const gateway = vi.hoisted(() => ({
  getStores: vi.fn(),
  getStoreStatus: vi.fn(),
  getHealth: vi.fn(),
  resetStoreBreakers: vi.fn(),
  replayWebhook: vi.fn(),
  flushCache: vi.fn(),
  pushMenu: vi.fn(),
  pushStock: vi.fn(),
  runSync: vi.fn(),
  getWebhookLogs: vi.fn(),
  subscribeWebhookLogs: vi.fn(),
}));

vi.mock("@/core/integrations/petpooja", () => ({ petpoojaGateway: gateway }));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "u1", role: "brand_owner" } }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

import { PetpoojaStoresPage } from "../src/admin/pages/petpooja/PetpoojaStoresPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const STORES = [
  {
    id: "store_1",
    partnerBranchId: "branch_1",
    name: "Burgonomics Adajan",
    address: "Shop 4",
    city: "Surat",
    area: "Adajan",
    lat: 21.1,
    lng: 72.8,
    isOpen: true,
    isBusy: false,
    petpoojaRestId: "rest_1",
  },
  {
    id: "store_2",
    partnerBranchId: "branch_2",
    name: "Burgonomics Vesu",
    address: "Shop 9",
    city: "Surat",
    area: "Vesu",
    lat: 21.2,
    lng: 72.7,
    isOpen: true,
    isBusy: false,
    petpoojaRestId: "rest_2",
  },
];

const MEASURED = {
  storeId: "store_1",
  menuVersion: "menu-v9",
  lastSuccessfulVersion: "menu-v8",
  lastSyncTime: "2m ago",
  webhookStatus: "active",
  circuitBreaker: "open",
  queueState: "waiting",
  retryCount: 3,
  apiCredentialsLinked: true,
  webhookSecretLinked: true,
  posTerminalOnline: true,
};

let container: HTMLDivElement;
let root: Root;

const text = () => (container.textContent ?? "").replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  gateway.getStores.mockResolvedValue(STORES);
  gateway.getStoreStatus.mockImplementation(async (storeId: string) =>
    storeId === "store_1" ? MEASURED : (undefined as any),
  );
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("store card without measured state renders standby", () => {
  it("does not inherit the selected outlet's breaker/version", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<PetpoojaStoresPage />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The selected first outlet carries the measured OPEN state.
    expect(text()).toContain("menu-v9");
    expect(text()).toContain("CB: open");

    const cards = [...container.querySelectorAll("div")].filter(
      (element) =>
        (element.textContent ?? "").includes("Burgonomics Vesu") &&
        (element.textContent ?? "").includes("Retries:"),
    );
    // The innermost matching card is the store tile.
    const vesuCard = cards[cards.length - 1];
    expect(vesuCard, "Vesu store card").toBeTruthy();
    const vesuText = (vesuCard.textContent ?? "").replace(/\s+/g, " ");
    expect(vesuText).toContain("Standby");
    expect(vesuText).toContain("CB: closed");
    expect(vesuText).not.toContain("CB: open");
    expect(vesuText).not.toContain("menu-v9");
  });
});
