import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * W10-R3-F2 / F3 + W11-R3-F12 — KPI caption honesty (source pins).
 *
 * The revenue value is `orderNetRevenue` (each order's refunded total already
 * subtracted), so the caption must say NET, not "before refunds". It is also
 * the invoiced value BEFORE the courier fee, which the caption must state. AOV
 * divides that same figure by counted orders, so its caption must name the
 * same basis.
 */
const source = readFileSync(
  resolve(process.cwd(), "src/admin/dashboard/components/widgets/KpiSection.tsx"),
  "utf8",
);

describe("KpiSection captions", () => {
  it("labels Today's Revenue as invoiced-before-courier-fee and net of refunds", () => {
    expect(source).toContain("Invoiced value before courier fee, net of refunds");
    expect(source).not.toContain('"Paid + completed cash, before refunds"');
    expect(source).not.toContain('"Paid + completed cash, net of refunds"');
  });

  it("states the AOV numerator/denominator truthfully", () => {
    expect(source).toContain(
      "Invoiced value before courier fee, net of refunds ÷ counted orders",
    );
    expect(source).not.toContain('caption="Revenue ÷ counted orders"');
    expect(source).not.toContain('caption="Net revenue ÷ counted orders"');
  });
});
