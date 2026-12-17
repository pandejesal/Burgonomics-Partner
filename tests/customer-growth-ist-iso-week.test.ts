// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  bucketGrowthByIstIsoWeek,
  istIsoWeekKey,
} from "../src/admin/pages/AdminCustomerAnalyticsPage";

/**
 * W6-R3-F8 — the growth chart built its own week buckets from device-local
 * `new Date(joinedAt)` parts and a Jan-1-anchored week formula. The same
 * profile could therefore land in different cohorts on a UTC, IST or US
 * device, and a Sunday join could share a bucket with the following Monday.
 * Buckets are now ISO-8601 weeks resolved in IST (Monday 00:00 IST starts a
 * week), so the labels are device-independent.
 */

const originalTz = process.env.TZ;

afterEach(() => {
  process.env.TZ = originalTz;
});

describe("istIsoWeekKey", () => {
  it("uses ISO-8601 week numbering", () => {
    // 17 Dec 2026 is a Thursday in ISO week 51.
    expect(istIsoWeekKey("2026-12-17")).toBe("2026-W51");
    // 31 Dec 2026 (Thursday) belongs to the 53rd and final ISO week of 2026.
    expect(istIsoWeekKey("2026-12-31")).toBe("2026-W53");
  });

  it("splits Sunday 23:59 IST from Monday 00:00 IST", () => {
    const sundayLastMs = "2026-12-20T18:29:59.999Z"; // 23:59:59.999 IST Sun
    const mondayFirstMs = "2026-12-20T18:30:00.000Z"; // 00:00 IST Mon
    const sunday = istIsoWeekKey(sundayLastMs);
    const monday = istIsoWeekKey(mondayFirstMs);
    expect(sunday).not.toBeNull();
    expect(monday).not.toBeNull();
    expect(sunday).not.toBe(monday);
    // Monday starts the next ISO week.
    expect(monday).toBe("2026-W52");
    expect(sunday).toBe("2026-W51");
  });

  it("buckets 00:15 IST Monday as Monday's week on a US device", () => {
    process.env.TZ = "America/Los_Angeles";
    // 18:45Z on 20 Dec is 10:45 SUN in Los Angeles but 00:15 MON IST.
    expect(istIsoWeekKey("2026-12-20T18:45:00.000Z")).toBe("2026-W52");
    // Same week, later on Monday IST.
    expect(istIsoWeekKey("2026-12-21T06:00:00.000Z")).toBe("2026-W52");
  });

  it("produces identical keys under UTC, Asia/Kolkata and America/Los_Angeles", () => {
    const samples = [
      "2026-12-17T06:30:00.000Z",
      "2026-12-20T18:29:59.999Z",
      "2026-12-20T18:30:00.000Z",
      "2026-12-31T20:00:00.000Z",
      "2027-01-01T02:00:00.000Z",
    ];
    const run = (tz: string) => {
      process.env.TZ = tz;
      return samples.map((s) => istIsoWeekKey(s));
    };
    const ist = run("Asia/Kolkata");
    expect(run("UTC")).toEqual(ist);
    expect(run("America/Los_Angeles")).toEqual(ist);
  });

  it("returns null for missing or unparseable join dates", () => {
    expect(istIsoWeekKey(undefined)).toBeNull();
    expect(istIsoWeekKey("")).toBeNull();
    expect(istIsoWeekKey("not-a-date")).toBeNull();
  });
});

describe("bucketGrowthByIstIsoWeek", () => {
  it("counts per ISO week and accumulates without dropping invalid rows", () => {
    const buckets = bucketGrowthByIstIsoWeek([
      { joinedAt: "2026-12-15T06:30:00.000Z" }, // W51
      { joinedAt: "2026-12-17T06:30:00.000Z" }, // W51
      { joinedAt: "2026-12-21T06:30:00.000Z" }, // W52
      { joinedAt: null },
      { joinedAt: "not-a-date" },
    ]);
    expect(buckets).toEqual([
      { week: "2026-W51", newCustomers: 2, cumulative: 2 },
      { week: "2026-W52", newCustomers: 1, cumulative: 3 },
    ]);
  });
});
