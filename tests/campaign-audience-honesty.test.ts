import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * W8-R3-F11 — the campaign audience step still offered "Loyalty VIP Tier",
 * which mapped to an EMPTY audienceFilterValue, and hardcoded a city/outlet
 * list. Retired loyalty claims are gone, city/outlet options come from the
 * `admin_stores` directory, and an empty selection cannot be saved.
 */
const CREATE = readFileSync("src/admin/pages/AdminCreateCampaignPage.tsx", "utf8");
const PROFILE = readFileSync("src/admin/pages/AdminCustomerProfilePage.tsx", "utf8");

describe("campaign audience options are real and non-empty", () => {
  it("offers no retired loyalty/VIP audience", () => {
    expect(CREATE).not.toContain('id: "VIP"');
    expect(CREATE).not.toContain("Loyalty VIP Tier");
    expect(CREATE).not.toMatch(/VIP, Platinum/);
  });

  it("sources city and outlet options from the store directory", () => {
    expect(CREATE).toContain("useStores()");
    expect(CREATE).toContain("cityOptions");
    expect(CREATE).toContain("storeOptions");
    expect(CREATE).not.toContain('useState("Ahmedabad")');
    expect(CREATE).not.toContain('useState("Burgonomics Navrangpura")');
    expect(CREATE).not.toContain('value="Connaught Place, Delhi"');
  });

  it("blocks a city/outlet audience with no selection", () => {
    expect(CREATE).toMatch(
      /audienceType === "City Specific"\) return selectedCity\.trim\(\)\.length > 0/,
    );
    expect(CREATE).toMatch(
      /audienceType === "Store Specific"\) return selectedStore\.trim\(\)\.length > 0/,
    );
  });
});

describe("customer profile carries no retired loyalty promises", () => {
  it("does not claim cashback tiers or kitchen priority", () => {
    expect(PROFILE).not.toContain("cashback tier and kitchen priority");
    expect(PROFILE).toContain("no server loyalty");
  });
});
