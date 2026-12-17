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
