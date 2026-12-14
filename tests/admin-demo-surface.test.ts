import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { demoFixturesAllowed } from "@/admin/demoSurface";

/**
 * E9 (session 20261129, partner-logic verification, High): fixture-backed admin
 * boards must not render in a production build.
 *
 * `/admin/payments/:id` reads an in-memory ledger of fabricated captured
 * payments, and `/admin/reconciliation` seeded its duplicate queue from the same
 * store. Both were routed in production; a "Demo fixture" label does not make
 * fabricated money safe for an operator to act on.
 */
describe("demo admin surfaces are dev-only (E9)", () => {
  it("blocks fixture data only in a production bundle", () => {
    expect(demoFixturesAllowed(false)).toBe(true);
    // No bundle flag at all (tests, tooling) is not a production build.
    expect(demoFixturesAllowed(undefined)).toBe(true);
    expect(demoFixturesAllowed(true)).toBe(false);
  });

  it("both fixture-backed boards consult the guard", () => {
    for (const rel of [
      "src/admin/pages/AdminPaymentDetailsPage.tsx",
      "src/admin/pages/AdminReconciliationPage.tsx",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src, `${rel} must gate its fixture data on the guard`).toContain(
        "demoFixturesAllowed(import.meta.env.PROD)",
      );
    }
  });

  it("the payment-details board fails closed in production before interpreting the lookup", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/admin/pages/AdminPaymentDetailsPage.tsx"),
      "utf8",
    );
    expect(src).toContain("if (!demoFixturesAllowed(import.meta.env.PROD)) {");
    expect(src).toContain('<DemoSurfaceUnavailable');
    expect(src).toContain('what="Payment detail"');
    expect(src).toContain('backTo="/admin/payments"');
    // The guard must sit AFTER the last hook and BEFORE the fixture UI.
    const guardAt = src.indexOf('what="Payment detail"');
    const lastHook = Math.max(
      src.lastIndexOf("useState("),
      src.lastIndexOf("useEffect("),
      src.lastIndexOf("useAdmin()"),
    );
    expect(guardAt).toBeGreaterThan(lastHook);
    // A real payment id must never be reported as missing just because the
    // DEV-only fixture store is empty in production.
    expect(guardAt).toBeLessThan(src.indexOf("Transaction Not Found"));
    expect(src.indexOf('className="space-y-6 font-sans"')).toBeGreaterThan(guardAt);
  });
});
