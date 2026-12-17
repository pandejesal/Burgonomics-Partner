import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * W5-R3-F4 — the marketing and CRM stores persist to localStorage only, yet
 * their success toasts read like server-side outcomes ("created and saved",
 * "added to assets", "configured", "saved to filter-vault"). Every local write
 * must say it happened on this device and name the missing provider/engine, the
 * same way the offers and broadcast toasts already do.
 *
 * Source guard: the modules need a browser store and a toast host, while the
 * contract is about the copy that ships.
 */

const read = (path: string) => readFileSync(path, "utf8");

describe("marketing local-write toasts", () => {
  const marketing = read("src/admin/pages/marketingData.ts");

  it("qualifies campaign save/status/duplicate as a local draft", () => {
    expect(marketing).toContain("saved on this device as a draft — not scheduled and not sent");
    expect(marketing).toContain(
      "marked ${status} on this device — no send channel or scheduler is wired",
    );
    expect(marketing).toContain(
      'Duplicated campaign as "${copy.name}" on this device — the copy is a local draft',
    );
  });

  it("qualifies templates as device-local and not provider-pushed", () => {
    expect(marketing).toContain(
      "saved on this device — not pushed to any message provider",
    );
  });

  it("qualifies automations as device-local with no runtime", () => {
    expect(marketing).toContain("no automation runtime is deployed, so it will not fire");
  });

  it("no longer claims a durable campaign/template/automation save", () => {
    expect(marketing).not.toContain("created and saved");
    expect(marketing).not.toContain("added to assets");
    expect(marketing).not.toContain("configured.");
    expect(marketing).not.toContain("toggled to ${status}");
  });
});

describe("customer CRM local-write toasts", () => {
  const customers = read("src/admin/pages/customersData.ts");

  it("qualifies saved segments as device-local filters, not a server audience", () => {
    expect(customers).toContain(
      "saved on this device — it filters this local list only, not a server audience",
    );
    expect(customers).toContain("removed from this device");
    expect(customers).not.toContain("filter-vault");
    expect(customers).not.toContain("Reusable customer segment deleted.");
  });

  it("qualifies internal note edits as device-local", () => {
    expect(customers).toContain("Customer internal file notes saved on this device only.");
    expect(customers).not.toContain("notes updated successfully");
  });
});

describe("W6-R3-F5 — customer broadcast modal is a local draft form", () => {
  const customersPage = read("src/admin/pages/AdminCustomersPage.tsx");

  it("offers this device's profile count, not the entire customer database", () => {
    expect(customersPage).toContain("All {customers.length} profiles on this device");
    expect(customersPage).not.toContain("Entire Customer Database");
    expect(customersPage).toContain("Local Campaign Draft");
    expect(customersPage).not.toContain("Broadcast Marketing Campaign");
  });

  it("labels the write as a local draft for N profiles", () => {
    expect(customersPage).toContain("Draft Local Campaign");
    expect(customersPage).toContain("Draft for {campaignTargetCount} profile");
    expect(customersPage).not.toContain("Launch Campaign");
    // The post-write toast still states the local draft outcome.
    const store = read("src/admin/pages/customersData.ts");
    expect(store).toContain("Campaign saved as a local draft for ${draftCount} customers");
  });
});

describe("W6-R3-F5/F10 follow-up — the create wizard saves a local draft", () => {
  const create = read("src/admin/pages/AdminCreateCampaignPage.tsx");

  it("describes the write as a device-local draft, not a broadcast", () => {
    expect(create).toContain('title="Create Campaign Draft"');
    expect(create).toContain("No send provider, queue or scheduler is wired");
    expect(create).toContain("Ready to Save as Local Draft");
    expect(create).toContain("nothing is sent");
    expect(create).toContain("<span>Save Local Draft</span>");
    expect(create).toContain("Records the draft now — nothing is sent");
  });

  it("stores a Draft status and keeps the requested slot as metadata", () => {
    expect(create).toContain('status: "Draft",');
    expect(create).toContain(
      'scheduledTime: scheduleType === "later" ? scheduledDateTime : undefined',
    );
    expect(create).not.toContain('status: scheduleType === "now" ? "Active" : "Scheduled"');
  });

  it("drops every live-send claim from the wizard copy", () => {
    for (const claim of [
      "Launch Broadcast Campaign",
      "Ready to Broadcast",
      "queue dispatches on the active providers immediately",
      "Broadcasts instantly over active gateways",
      "Queue delivery for optimal time slot",
      "Immediate Delivery",
    ]) {
      expect(create).not.toContain(claim);
    }
  });
});

describe("W6-R3-F10 — campaign chrome and delete toasts stay local", () => {
  const page = read("src/admin/pages/AdminCampaignsPage.tsx");
  const marketing = read("src/admin/pages/marketingData.ts");

  it("does not claim active runs, paused checkouts or audit conversions", () => {
    expect(page).toContain("Campaign Drafts (this device)");
    expect(page).toContain("No send channel, scheduler or analytics pipeline is wired");
    expect(page).not.toContain("Review past and active marketing runs");
    expect(page).not.toContain("pause checkouts");
    expect(page).not.toContain("audit direct conversions");
  });

  it("qualifies every status badge as local", () => {
    expect(page).toContain("label={`${row.status} · local`}");
  });

  it("does not promise an analytics wipe on delete", () => {
    expect(page).not.toContain("analytics reports will be wiped");
    expect(page).toContain("no delivery/click/revenue report behind it");
    expect(page).toContain("Remove Local Draft");
  });

  it("qualifies all four delete toasts", () => {
    expect(marketing).toContain("Campaign draft removed from this device");
    expect(marketing).toContain("Offer draft removed from this device");
    expect(marketing).toContain("Message template removed from this device");
    expect(marketing).toContain("Journey flow draft removed from this device");
    expect(marketing).not.toContain("Campaign removed from repository.");
    expect(marketing).not.toContain("Offer deleted.");
    expect(marketing).not.toContain("Message template deleted.");
    expect(marketing).not.toContain("Journey flow deleted.");
  });
});
