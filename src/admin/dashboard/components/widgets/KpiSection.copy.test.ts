import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * W10-R3-F2 / F3 — KPI caption honesty (source pins).
 *
 * The revenue value is `orderNetRevenue` (each order's refunded total already
 * subtracted), so the caption must say NET, not "before refunds". AOV divides
 * that same net revenue by counted orders, so its caption must say "Net
 * revenue".
 */
const source = readFileSync(
  resolve(process.cwd(), "src/admin/dashboard/components/widgets/KpiSection.tsx"),
  "utf8",
);

describe("KpiSection captions", () => {
  it("labels Today's Revenue as net of refunds, never 'before refunds'", () => {
    expect(source).toContain("net of refunds");
    expect(source).not.toContain('"Paid + completed cash, before refunds"');
  });

  it("states the AOV numerator/denominator truthfully", () => {
    expect(source).toContain("Net revenue ÷ counted orders");
    expect(source).not.toContain('caption="Revenue ÷ counted orders"');
  });
});
