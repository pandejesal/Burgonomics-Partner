// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TransactionDetails } from "../src/admin/pages/paymentsData";
import { computePaymentMetrics } from "../src/admin/pages/AdminPaymentsPage";

/**
 * W6-R3-F6 — the payments board bucketed `createdAt` by the DEVICE calendar
 * day (`getFullYear/getMonth/getDate`) while the backend stamps UTC instants
 * and the business day is Asia/Kolkata. On a UTC (or US) device every payment
 * between 00:00 and 05:29 IST was counted in yesterday's revenue and excluded
 * from the "today" filter. Metrics and the date filter now use `istDayKey`.
 */

const T = (createdAt: string, amountPaise = 10000): TransactionDetails =>
  ({
    status: "CAPTURED",
    amountPaise,
    createdAt,
    refunds: [],
  }) as unknown as TransactionDetails;

/** 18:45Z = 00:15 IST the NEXT calendar day. */
const LATE_NIGHT_IST_NEXT_DAY = "2026-12-17T18:45:00.000Z";
const LAST_MS_OF_17DEC_IST = "2026-12-17T18:29:59.999Z";
const FIRST_MS_OF_18DEC_IST = "2026-12-17T18:30:00.000Z";

const DAYS = { today: "2026-12-18", yesterday: "2026-12-17" };

const originalTz = process.env.TZ;

afterEach(() => {
  process.env.TZ = originalTz;
  vi.restoreAllMocks();
});

describe("computePaymentMetrics buckets IST calendar days", () => {
  it("counts 00:15 IST as today's revenue on a UTC device", () => {
    process.env.TZ = "UTC";
    const metrics = computePaymentMetrics([T(LATE_NIGHT_IST_NEXT_DAY, 26000)], DAYS);
    expect(metrics.todayRevenue).toBe(260);
    expect(metrics.yesterdayRevenue).toBe(0);
  });

  it("counts the same payment as yesterday's revenue before IST midnight", () => {
    process.env.TZ = "UTC";
    const metrics = computePaymentMetrics([T(LAST_MS_OF_17DEC_IST, 26000)], DAYS);
    expect(metrics.todayRevenue).toBe(0);
    expect(metrics.yesterdayRevenue).toBe(260);
  });

  it("splits exactly at IST midnight", () => {
    process.env.TZ = "UTC";
    const metrics = computePaymentMetrics(
      [T(LAST_MS_OF_17DEC_IST, 10000), T(FIRST_MS_OF_18DEC_IST, 5000)],
      DAYS,
    );
    expect(metrics.yesterdayRevenue).toBe(100);
    expect(metrics.todayRevenue).toBe(50);
    expect(metrics.revenueDeltaPct).toBe("-50.0");
  });

  it("produces identical revenue under UTC, Asia/Kolkata and America/Los_Angeles", () => {
    const run = (tz: string) => {
      process.env.TZ = tz;
      return computePaymentMetrics([T(LATE_NIGHT_IST_NEXT_DAY, 26000)], DAYS);
    };
    const utc = run("UTC");
    const ist = run("Asia/Kolkata");
    const la = run("America/Los_Angeles");
    expect(ist).toEqual(utc);
    expect(la).toEqual(utc);
    expect(la.todayRevenue).toBe(260);
  });
});

describe("AdminPaymentsPage IST source contract", () => {
  const source = readFileSync("src/admin/pages/AdminPaymentsPage.tsx", "utf8");

  it("has no device-local day key left in the metrics path", () => {
    expect(source).not.toContain("localDayKey");
    expect(source).toContain("paymentIstDayKey");
    expect(source).toContain("const todayStr = istDayKey(now);");
    expect(source).toContain("const yesterdayStr = istDayKey(new Date(now.getTime() - 86400000));");
  });

  it("labels the revenue card and disclosure as IST", () => {
    expect(source).toContain("TODAY'S GATEWAY REVENUE (IST)");
    expect(source).toContain("on the IST calendar day");
    expect(source).not.toContain("on the local calendar day");
  });
});
