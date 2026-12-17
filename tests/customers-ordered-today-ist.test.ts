// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * W6-R3-F4 — the customer KPI said "online active today" but counted a
 * ROLLING 24-hour window (`Date.now() - 24h`) evaluated once inside a memo.
 * Two consequences: an order at 21:00 yesterday still read as "today" all
 * morning, and the count did not change at IST midnight unless the underlying
 * list mutated. The card now counts the IST calendar day and recomputes on a
 * timer / visibility change.
 */

import {
  countOrderedOnIstDay,
  orderedOnIstDay,
} from "../src/admin/pages/AdminCustomersPage";

const IST_0015_18DEC = "2026-12-17T18:45:00.000Z"; // 00:15 IST on 18 Dec
const IST_2359_17DEC = "2026-12-17T18:29:59.999Z";
const IST_0000_18DEC = "2026-12-17T18:30:00.000Z";

describe("orderedOnIstDay", () => {
  it("counts 00:15 IST as today on the IST day, not the previous UTC date", () => {
    const now = Date.parse("2026-12-17T20:00:00.000Z"); // 01:30 IST 18 Dec
    expect(orderedOnIstDay(IST_0015_18DEC, now)).toBe(true);
  });

  it("does not count that same order before IST midnight", () => {
    const now = Date.parse("2026-12-17T17:00:00.000Z"); // 22:30 IST 17 Dec
    expect(orderedOnIstDay(IST_0015_18DEC, now)).toBe(false);
  });

  it("splits exactly at IST midnight (a rolling 24h window could not)", () => {
    // 00:00 IST 18 Dec: only the order placed at/after midnight counts.
    const justAfterMidnight = Date.parse("2026-12-17T18:30:00.000Z");
    expect(orderedOnIstDay(IST_2359_17DEC, justAfterMidnight)).toBe(false);
    expect(orderedOnIstDay(IST_0000_18DEC, justAfterMidnight)).toBe(true);

    // 00:15 IST 19 Dec: yesterday's 00:15 order is no longer "today".
    const nextMidnight = Date.parse("2026-12-18T18:45:00.000Z");
    expect(orderedOnIstDay(IST_0015_18DEC, nextMidnight)).toBe(false);
  });

  it("skips missing and unparseable values instead of counting them", () => {
    const now = Date.parse("2026-12-18T06:30:00.000Z");
    expect(orderedOnIstDay(undefined, now)).toBe(false);
    expect(orderedOnIstDay("", now)).toBe(false);
    expect(orderedOnIstDay("not-a-date", now)).toBe(false);
  });
});

describe("countOrderedOnIstDay", () => {
  it("counts profiles independently of the device timezone", () => {
    const now = Date.parse("2026-12-17T20:00:00.000Z"); // 01:30 IST 18 Dec
    const customers = [
      { lastOrderDate: IST_0015_18DEC }, // today (00:15 IST 18 Dec)
      { lastOrderDate: IST_2359_17DEC }, // yesterday
      { lastOrderDate: "2026-12-18T19:00:00.000Z" }, // 00:30 IST 19 Dec — tomorrow
      { lastOrderDate: null },
      { lastOrderDate: "not-a-date" },
    ];
    // The future-dated row is not "today" either: it belongs to 19 Dec IST.
    expect(countOrderedOnIstDay(customers, now)).toBe(1);
  });
});

describe("AdminCustomersPage source contract", () => {
  const source = readFileSync("src/admin/pages/AdminCustomersPage.tsx", "utf8");

  it("labels the window honestly and drops the 24h claim", () => {
    expect(source).toContain("ordered today (IST)");
    expect(source).not.toContain("online active today");
    expect(source).not.toContain("dayAgo");
    expect(source).not.toContain("24 * 60 * 60 * 1000");
  });

  it("recomputes on a timer and on visibility, not a frozen Date.now()", () => {
    expect(source).toContain("setInterval(tick, 60_000)");
    expect(source).toContain('document.addEventListener("visibilitychange", onVisibility)');
    expect(source).toContain("countOrderedOnIstDay(customers, nowMs)");
    expect(source).toContain("}, [customers, nowMs]);");
  });
});
