// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  revenueAxisDayLabel,
  revenueTooltipDayLabel,
} from "../src/components/analytics/RevenueChart";

/**
 * W6-R3-F7 — `DailyRevenue.date` is an IST day key. The axis and tooltip fed
 * it to `new Date(value).toLocaleDateString('en-IN')`, which reads a date-only
 * string as UTC midnight and renders it in the DEVICE timezone: a chart for
 * 17 Dec IST showed "Dec 16" on a device west of UTC. Labels now come from
 * the Asia/Kolkata formatters.
 */

const originalTz = process.env.TZ;

afterEach(() => {
  process.env.TZ = originalTz;
});

describe("RevenueChart IST day labels", () => {
  it("renders an IST day key as that same day on a US device", () => {
    process.env.TZ = "America/Los_Angeles";
    expect(revenueAxisDayLabel("2026-12-17")).toBe("Dec 17");
    expect(revenueTooltipDayLabel("2026-12-17")).toBe("17 Dec 2026");
  });

  it("is identical under UTC, Asia/Kolkata and America/Los_Angeles", () => {
    const run = (tz: string) => {
      process.env.TZ = tz;
      return [revenueAxisDayLabel("2026-12-17"), revenueTooltipDayLabel("2026-12-17")];
    };
    expect(run("Asia/Kolkata")).toEqual(run("UTC"));
    expect(run("America/Los_Angeles")).toEqual(run("UTC"));
  });

  it("resolves an instant to the IST day containing it", () => {
    process.env.TZ = "UTC";
    // 20:00Z on 17 Dec is already 01:30 IST on 18 Dec.
    expect(revenueAxisDayLabel("2026-12-17T20:00:00.000Z")).toBe("Dec 18");
  });

  it("keeps an unparseable value visible instead of blanking it", () => {
    expect(revenueAxisDayLabel("not-a-day")).toBe("not-a-day");
    expect(revenueTooltipDayLabel("not-a-day")).toBe("not-a-day");
  });

  it("has no device-local date formatting left in the component", () => {
    const source = readFileSync("src/components/analytics/RevenueChart.tsx", "utf8");
    expect(source).not.toContain("toLocaleDateString");
    expect(source).not.toContain("new Date(value)");
    expect(source).toContain("revenueAxisDayLabel");
    expect(source).toContain("revenueTooltipDayLabel");
  });
});
