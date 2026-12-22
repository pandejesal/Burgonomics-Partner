import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedSegment } from "./customersData";
import type { MarketingCampaign, PushLog } from "./marketingData";

// Boot code imports only the tiny reset registry; these admin chunks register
// themselves when their module is evaluated. `clearAppCaches` imports the
// QueryClient from App, so mock that module-boundary dependency here.
vi.mock("@/App", () => ({ queryClient: { clear: vi.fn() } }));

function installLocalStorage(initial: Record<string, string> = {}) {
  const backing = new Map<string, string>(Object.entries(initial));
  const storage = {
    getItem: (key: string) => (backing.has(key) ? (backing.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      backing.set(key, String(value));
    },
    removeItem: (key: string) => {
      backing.delete(key);
    },
    clear: () => {
      backing.clear();
    },
    key: (index: number) => Array.from(backing.keys())[index] ?? null,
    get length() {
      return backing.size;
    },
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { localStorage: storage });
  return backing;
}

const OLD_SEGMENT: SavedSegment = {
  id: "seg_old",
  name: "Old Operator Segment",
  description: "",
  filters: {},
};

const OLD_LOG: PushLog = {
  id: "push_old",
  title: "Old Operator Draft",
  body: "old body",
  target: "All Registered Customers",
  sentAt: "2026-01-01 00:00",
  successCount: 0,
  status: "draft",
};

describe("admin storage singletons reset on sign-out/account switch", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("clears CRM memory + listeners and cannot re-persist the previous operator's customers", async () => {
    const oldCustomer = { id: "cust_old", fullName: "Previous Operator Customer" };
    const backing = installLocalStorage({
      burg_crm_customers: JSON.stringify([oldCustomer]),
      burg_crm_segments: JSON.stringify([OLD_SEGMENT]),
    });
    const { clearAppCaches } = await import("@/core/session/clearAppCaches");
    const { customerStorage } = await import("./customersData");

    expect(customerStorage.getCustomers()).toHaveLength(1);
    const listener = vi.fn();
    const unsubscribe = customerStorage.subscribe(listener);

    clearAppCaches();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(customerStorage.getCustomers()).toEqual([]);
    expect(customerStorage.getSegments()).toEqual([]);
    expect(backing.has("burg_crm_customers")).toBe(false);
    expect(backing.has("burg_crm_segments")).toBe(false);

    // A later admin action persists only the new record, never the old one.
    const newSegment: SavedSegment = {
      id: "seg_new",
      name: "New Operator Segment",
      description: "",
      filters: {},
    };
    customerStorage.createCustomSegment(newSegment);
    expect(JSON.parse(backing.get("burg_crm_customers") as string)).toEqual([]);
    expect(JSON.parse(backing.get("burg_crm_segments") as string)).toEqual([newSegment]);
    unsubscribe();
  });

  it("clears marketing memory + listeners and cannot re-persist the previous operator's records", async () => {
    const oldCampaign = { id: "camp_old", name: "Previous Operator Campaign" } as unknown as MarketingCampaign;
    const backing = installLocalStorage({
      burg_mkt_campaigns: JSON.stringify([oldCampaign]),
      burg_mkt_push_logs: JSON.stringify([OLD_LOG]),
    });
    const { clearAppCaches } = await import("@/core/session/clearAppCaches");
    const { marketingStorage } = await import("./marketingData");

    expect(marketingStorage.getCampaigns()).toHaveLength(1);
    expect(marketingStorage.getPushLogs()).toHaveLength(1);
    const listener = vi.fn();
    const unsubscribe = marketingStorage.subscribe(listener);

    clearAppCaches();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(marketingStorage.getCampaigns()).toEqual([]);
    expect(marketingStorage.getTemplates()).toEqual([]);
    expect(marketingStorage.getOffers()).toEqual([]);
    expect(marketingStorage.getAutomations()).toEqual([]);
    expect(marketingStorage.getHistory()).toEqual([]);
    expect(marketingStorage.getPushLogs()).toEqual([]);
    for (const key of [
      "burg_mkt_campaigns",
      "burg_mkt_templates",
      "burg_mkt_offers",
      "burg_mkt_automations",
      "burg_mkt_history",
      "burg_mkt_push_logs",
    ]) {
      expect(backing.has(key)).toBe(false);
    }

    const newLog: PushLog = { ...OLD_LOG, id: "push_new", title: "New Operator Draft" };
    marketingStorage.addPushLog(newLog);
    expect(JSON.parse(backing.get("burg_mkt_campaigns") as string)).toEqual([]);
    expect(JSON.parse(backing.get("burg_mkt_push_logs") as string)).toEqual([newLog]);
    unsubscribe();
  });

  it("resets the payment console singleton state and notifies subscribers", async () => {
    installLocalStorage();
    const { clearAppCaches } = await import("@/core/session/clearAppCaches");
    const { paymentStorage } = await import("./paymentsData");

    const listener = vi.fn();
    const unsubscribe = paymentStorage.subscribe(listener);
    const target = paymentStorage.getDuplicates()[0];
    const originalStatus = target?.status;

    if (target) {
      paymentStorage.resolveDuplicate(target.orderId, "merge");
      expect(paymentStorage.getDuplicates().find((d) => d.id === target.id)?.status).toBe(
        "MERGED",
      );
    }
    listener.mockClear();

    clearAppCaches();

    expect(listener).toHaveBeenCalledTimes(1);
    if (target && originalStatus) {
      expect(paymentStorage.getDuplicates().find((d) => d.id === target.id)?.status).toBe(
        originalStatus,
      );
    }
    unsubscribe();
  });
});
