import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { endOfIstDayMs, istDateLabel } from "../src/utils/istDay";

/**
 * W5-R3-F5 — AdminCouponsPage rendered `validToMs` with
 * `new Date(ms).toLocaleDateString()`. That value is the LAST millisecond of
 * the IST end day (18:29:59.999Z), so any device east of IST displayed the
 * NEXT calendar day, and the coupon looked valid a day longer (or shorter,
 * west of IST) than the server enforces.
 *
 * The label is now formatted in Asia/Kolkata, matching settlementDateLabel.
 * The Tokyo assertion below is the proof the instant is timezone-sensitive:
 * the same instant is 18 Dec in Tokyo and must still read 17 Dec here.
 */

describe("coupon valid-until label is an IST calendar date", () => {
  const endOf17Dec = Date.UTC(2026, 11, 17, 18, 29, 59, 999);

  it("renders the stored IST end day, not the next day east of IST", () => {
    const tokyo = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Tokyo",
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(endOf17Dec));
    // Device-local formatting east of IST is exactly the bug: 18 Dec.
    expect(tokyo).toBe("18 Dec 2026");

    expect(istDateLabel(endOf17Dec)).toBe("17 Dec 2026");
  });

  it("agrees with the stored end-of-IST-day instant", () => {
    expect(endOfIstDayMs("2026-12-17")).toBe(endOf17Dec);
    expect(istDateLabel(endOfIstDayMs("2026-12-17")!)).toBe("17 Dec 2026");
  });

  it("returns null for missing or unparseable values", () => {
    expect(istDateLabel(null)).toBeNull();
    expect(istDateLabel(undefined)).toBeNull();
    expect(istDateLabel("not-a-date")).toBeNull();
    expect(istDateLabel(Number.NaN)).toBeNull();
  });

  it("keeps the coupons table off device-local date formatting", () => {
    const source = readFileSync("src/admin/pages/AdminCouponsPage.tsx", "utf8");
    expect(source).toContain("istDateLabel(row.validToMs)");
    expect(source).not.toContain("toLocaleDateString()");
  });
});
