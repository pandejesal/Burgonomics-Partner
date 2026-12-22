import { toast } from "sonner";
import { createLocalRecordId } from "./localRecordId";
import { registerUserDataResetter } from "@/core/session/userDataResetRegistry";

export interface MarketingCampaign {
  id: string;
  name: string;
  description: string;
  objective:
    "Brand Awareness" | "Sales Conversion" | "User Retention" | "Re-engagement" | "Feedback Survey";
  channels: Array<"Push" | "SMS" | "WhatsApp" | "Email" | "In-App">;
  status: "Draft" | "Scheduled" | "Active" | "Paused" | "Completed" | "Archived";
  audienceType:
    | "Entire Base"
    | "Store Specific"
    | "City Specific"
    | "Custom Segment"
    | "VIP"
    | "Inactive"
    | "New Profiles"
    | "High Value"
    | "Birthday"
    | "Manual Selection";
  audienceFilterValue?: string; // stores segmentId, storeName, city etc.
  messageTitle: string;
  messageBody: string;
  messageImage?: string;
  deepLink?: string;
  couponCode?: string;
  createdAt: string;
  createdBy: string;
  scheduledTime?: string;
  stats: {
    sent: number;
    delivered: number;
    clicked: number;
    failed: number;
    revenue: number;
  };
  abTesting?: {
    enabled: boolean;
    subjectA: string;
    subjectB: string;
    splitPercent: number; // e.g. 20% test, 80% winner
    winner?: "A" | "B";
    metricsA: { sent: number; opened: number; revenue: number };
    metricsB: { sent: number; opened: number; revenue: number };
  };
}

export interface MarketingTemplate {
  id: string;
  name: string;
  category:
    | "Promotions"
    | "Birthday"
    | "Order Follow-up"
    | "Festival"
    | "Offers"
    | "New Store"
    | "Coupons"
    | "Loyalty"
    | "Feedback"
    | "Referral";
  channels: Array<"Push" | "SMS" | "WhatsApp" | "Email" | "In-App">;
  title: string;
  body: string;
  imageUrl?: string;
  deepLink?: string;
  variables: string[];
}

export interface MarketingOffer {
  id: string;
  name: string;
  description: string;
  type:
    | "BOGO"
    | "Combo Offer"
    | "Flat Discount"
    | "Percentage Discount"
    | "Free Delivery"
    | "Limited Time"
    | "Festival Offer"
    | "Store Specific";
  discountValue?: number;
  minOrderValue?: number;
  stores?: string[];
  status: "Active" | "Inactive";
  validFrom: string;
  validTo: string;
}

export interface AutomationNode {
  id: string;
  type: "trigger" | "action" | "wait" | "condition";
  label: string;
  config: Record<string, any>;
}

export interface AutomationEdge {
  id: string;
  from: string;
  to: string;
}

export interface MarketingAutomation {
  id: string;
  name: string;
  triggerType:
    | "Registration"
    | "Birthday"
    | "Anniversary"
    | "Order Completed"
    | "First Order"
    | "Nth Order"
    | "No Orders"
    | "Coupon Expiring"
    | "Points Expiring"
    | "Store Opened"
    | "Festival"
    | "Manual";
  status: "Active" | "Inactive";
  description: string;
  nodes: AutomationNode[];
  edges: AutomationEdge[];
  stats: {
    triggered: number;
    completed: number;
    conversions: number;
  };
}

export interface NotificationHistoryItem {
  id: string;
  customerName: string;
  customerId: string;
  channel: "Push" | "SMS" | "WhatsApp" | "Email" | "In-App";
  title: string;
  body: string;
  status: "Delivered" | "Read" | "Clicked" | "Failed";
  sentAt: string;
  retryCount: number;
  campaignId?: string;
  errorMessage?: string;
}

export interface PushLog {
  id: string;
  title: string;
  body: string;
  target: string;
  sentAt: string;
  successCount: number;
  // Loop 22/120 honesty: seeds are fixtures and unsent rows are local drafts.
  // Readiness-9: "sent" rows carry SERVER-MEASURED counts from POST
  // /notifications/broadcast (targeted/delivered/failed) — the only rows
  // that may claim a dispatch. A real broadcast endpoint exists, so nothing
  // here may say the page cannot send.
  status: "fixture" | "draft" | "sent";
  targeted?: number;
  failedCount?: number;
}

// Task 1.2: demo marketing seeds removed from the production bundle. The
// marketing module starts empty and loads only records persisted by admin actions.

// Initial Campaigns
// Initial Offers
// Initial Automations
// Initial Notification Logs
class MarketingDataStorage {
  private campaigns: MarketingCampaign[] = [];
  private templates: MarketingTemplate[] = [];
  private offers: MarketingOffer[] = [];
  private automations: MarketingAutomation[] = [];
  private history: NotificationHistoryItem[] = [];
  private pushLogs: PushLog[] = [];
  private listeners: Set<() => void> = new Set();

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage() {
    // No seed data ships in the bundle: the marketing module starts empty and
    // loads only records persisted by admin actions (or stays empty in
    // non-browser envs). Corrupt localStorage entries must never throw at
    // import time — we drop the bad value and continue with an empty array.
    if (typeof window !== "undefined") {
      const storedCampaigns = localStorage.getItem("burg_mkt_campaigns");
      const storedTemplates = localStorage.getItem("burg_mkt_templates");
      const storedOffers = localStorage.getItem("burg_mkt_offers");
      const storedAutomations = localStorage.getItem("burg_mkt_automations");
      const storedHistory = localStorage.getItem("burg_mkt_history");
      const storedPushLogs = localStorage.getItem("burg_mkt_push_logs");

      if (storedCampaigns) {
        try {
          this.campaigns = JSON.parse(storedCampaigns);
        } catch {
          console.warn('[marketingData] Corrupt localStorage "burg_mkt_campaigns" — discarding');
          this.campaigns = [];
        }
      } else {
        this.campaigns = [];
      }

      if (storedTemplates) {
        try {
          this.templates = JSON.parse(storedTemplates);
        } catch {
          console.warn('[marketingData] Corrupt localStorage "burg_mkt_templates" — discarding');
          this.templates = [];
        }
      } else {
        this.templates = [];
      }

      if (storedOffers) {
        try {
          this.offers = JSON.parse(storedOffers);
        } catch {
          console.warn('[marketingData] Corrupt localStorage "burg_mkt_offers" — discarding');
          this.offers = [];
        }
      } else {
        this.offers = [];
      }

      if (storedAutomations) {
        try {
          this.automations = JSON.parse(storedAutomations);
        } catch {
          console.warn('[marketingData] Corrupt localStorage "burg_mkt_automations" — discarding');
          this.automations = [];
        }
      } else {
        this.automations = [];
      }

      if (storedHistory) {
        try {
          this.history = JSON.parse(storedHistory);
        } catch {
          console.warn('[marketingData] Corrupt localStorage "burg_mkt_history" — discarding');
          this.history = [];
        }
      } else {
        this.history = [];
      }

      if (storedPushLogs) {
        try {
          this.pushLogs = JSON.parse(storedPushLogs);
        } catch {
          console.warn('[marketingData] Corrupt localStorage "burg_mkt_push_logs" — discarding');
          this.pushLogs = [];
        }
      } else {
        this.pushLogs = [];
      }
    } else {
      this.campaigns = [];
      this.templates = [];
      this.offers = [];
      this.automations = [];
      this.history = [];
      this.pushLogs = [];
    }
  }

  private saveToStorage() {
    if (typeof window !== "undefined") {
      localStorage.setItem("burg_mkt_campaigns", JSON.stringify(this.campaigns));
      localStorage.setItem("burg_mkt_templates", JSON.stringify(this.templates));
      localStorage.setItem("burg_mkt_offers", JSON.stringify(this.offers));
      localStorage.setItem("burg_mkt_automations", JSON.stringify(this.automations));
      localStorage.setItem("burg_mkt_history", JSON.stringify(this.history));
      localStorage.setItem("burg_mkt_push_logs", JSON.stringify(this.pushLogs));
    }
  }

  private removeStoredData() {
    if (typeof window === "undefined") return;
    const keys = [
      "burg_mkt_campaigns",
      "burg_mkt_templates",
      "burg_mkt_offers",
      "burg_mkt_automations",
      "burg_mkt_history",
      "burg_mkt_push_logs",
    ];
    for (const key of keys) {
      try {
        localStorage.removeItem(key);
      } catch {
        /* restricted storage — in-memory arrays below are still cleared */
      }
    }
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    this.saveToStorage();
    this.listeners.forEach((listener) => listener());
  }

  // Getters
  getCampaigns(): MarketingCampaign[] {
    return this.campaigns;
  }

  getTemplates(): MarketingTemplate[] {
    return this.templates;
  }

  getOffers(): MarketingOffer[] {
    return this.offers;
  }

  getAutomations(): MarketingAutomation[] {
    return this.automations;
  }

  getHistory(): NotificationHistoryItem[] {
    return this.history;
  }

  getPushLogs(): PushLog[] {
    return this.pushLogs;
  }

  addPushLog(entry: PushLog) {
    this.pushLogs.unshift(entry);
    if (this.pushLogs.length > 50) this.pushLogs.length = 50;
    this.notify();
  }

  // Campaign Actions
  /**
   * W6-R3-F2: `createdBy` is REQUIRED in the payload and comes from the acting
   * admin (see AdminCreateCampaignPage). The store used to stamp every draft
   * with a hardcoded person's name, attributing one operator's work to another.
   * A blank value is recorded as "Unknown operator" — never a name.
   */
  createCampaign(
    campaign: Omit<MarketingCampaign, "id" | "createdAt" | "stats">,
  ) {
    const id = createLocalRecordId("CAM");
    const createdBy = campaign.createdBy?.trim() || "Unknown operator";
    const newCampaign: MarketingCampaign = {
      ...campaign,
      id,
      createdAt: new Date().toISOString().slice(0, 19).replace("T", " "),
      createdBy,
      stats: {
        sent: 0,
        delivered: 0,
        clicked: 0,
        failed: 0,
        revenue: 0,
      },
    };

    this.campaigns.unshift(newCampaign);

    toast.success(
      `Campaign "${campaign.name}" saved on this device as a draft — not scheduled and not sent.`,
    );
    this.notify();
    return newCampaign;
  }

  updateCampaignStatus(id: string, status: MarketingCampaign["status"]) {
    const campaign = this.campaigns.find((c) => c.id === id);
    if (campaign) {
      campaign.status = status;

      // W5-R3-F4: only the local list changes — no campaign is scheduled or
      // delivered by any backend, so the toast must not read as a launch.
      toast.success(
        `Campaign "${campaign.name}" marked ${status} on this device — no send channel or scheduler is wired.`,
      );
      this.notify();
      return true;
    }
    return false;
  }

  duplicateCampaign(id: string) {
    const original = this.campaigns.find((c) => c.id === id);
    if (original) {
      const copy: MarketingCampaign = {
        ...original,
        id: createLocalRecordId("CAM"),
        name: `${original.name} (Copy)`,
        status: "Draft",
        createdAt: new Date().toISOString().slice(0, 19).replace("T", " "),
        stats: { sent: 0, delivered: 0, clicked: 0, failed: 0, revenue: 0 },
      };
      this.campaigns.unshift(copy);
      toast.success(
        `Duplicated campaign as "${copy.name}" on this device — the copy is a local draft.`,
      );
      this.notify();
      return copy;
    }
    return null;
  }

  deleteCampaign(id: string) {
    this.campaigns = this.campaigns.filter((c) => c.id !== id);
    // W6-R3-F10: local drafts only — nothing server-side is deleted.
    toast.info("Campaign draft removed from this device — no server record existed.");
    this.notify();
    return true;
  }

  // Offer Actions
  createOffer(offer: Omit<MarketingOffer, "id">) {
    const newOffer: MarketingOffer = {
      ...offer,
      // M6: this only mutates local storage — no coupon/checkout writer runs,
      // so the row must never claim to be live. Force the non-active label and
      // say so in the toast; the caller's requested status is not honoured.
      status: "Inactive",
      id: createLocalRecordId("OFF"),
    };
    this.offers.unshift(newOffer);
    toast.info(`Offer draft "${offer.name}" saved on this device — not active at checkout.`);
    this.notify();
    return newOffer;
  }

  updateOfferStatus(id: string, status: MarketingOffer["status"]) {
    const offer = this.offers.find((o) => o.id === id);
    if (offer) {
      offer.status = status;
      // M6: same local-only truth for later state changes — no checkout writer
      // exists, so "Active" here means active in this device's list only.
      toast.info(
        status === "Active"
          ? `Offer "${offer.name}" marked active in the local list — not active at checkout.`
          : `Offer "${offer.name}" marked inactive in the local list.`,
      );
      this.notify();
      return true;
    }
    return false;
  }

  deleteOffer(id: string) {
    this.offers = this.offers.filter((o) => o.id !== id);
    toast.info("Offer draft removed from this device — not active at checkout.");
    this.notify();
    return true;
  }

  // Template Actions
  createTemplate(template: Omit<MarketingTemplate, "id">) {
    const newTemplate: MarketingTemplate = {
      ...template,
      id: createLocalRecordId("TMP"),
    };
    this.templates.unshift(newTemplate);
    toast.success(
      `Template "${template.name}" saved on this device — not pushed to any message provider.`,
    );
    this.notify();
    return newTemplate;
  }

  deleteTemplate(id: string) {
    this.templates = this.templates.filter((t) => t.id !== id);
    toast.info("Message template removed from this device — not provider-connected.");
    this.notify();
    return true;
  }

  // Automation Actions
  createAutomation(automation: Omit<MarketingAutomation, "id" | "stats">) {
    const newAutomation: MarketingAutomation = {
      ...automation,
      id: createLocalRecordId("AUT"),
      stats: { triggered: 0, completed: 0, conversions: 0 },
    };
    this.automations.unshift(newAutomation);
    toast.success(
      `Journey Automation "${automation.name}" saved on this device — no automation runtime is deployed, so it will not fire.`,
    );
    this.notify();
    return newAutomation;
  }

  updateAutomationStatus(id: string, status: MarketingAutomation["status"]) {
    const aut = this.automations.find((a) => a.id === id);
    if (aut) {
      aut.status = status;
      toast.success(
        `Journey flow "${aut.name}" marked ${status} on this device — no automation runtime is deployed, so it will not fire.`,
      );
      this.notify();
      return true;
    }
    return false;
  }

  deleteAutomation(id: string) {
    this.automations = this.automations.filter((a) => a.id !== id);
    toast.info("Journey flow draft removed from this device — no runtime existed.");
    this.notify();
    return true;
  }

  /**
   * Drop every in-memory marketing record on sign-out/account switch so the
   * next operator can neither view nor re-persist the previous operator's
   * campaigns/offers/templates. Notifies subscribers without calling
   * saveToStorage (which would recreate storage keys the purge just removed).
   */
  reset() {
    this.campaigns = [];
    this.templates = [];
    this.offers = [];
    this.automations = [];
    this.history = [];
    this.pushLogs = [];
    this.removeStoredData();
    this.listeners.forEach((listener) => listener());
  }
}

export const marketingStorage = new MarketingDataStorage();
registerUserDataResetter(() => marketingStorage.reset());
