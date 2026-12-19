import { describe, expect, it } from "vitest";
import { getThermalReceiptText, type RichOrder } from "./ordersData";

/**
 * Paid modifier + coupon: the printed item lines, modifier delta and totals
 * must add back to the server's grand total, while GST is labelled INCLUDED
 * (it is already inside the item prices and must not be added again).
 */
function paidModifierWithCoupon(): RichOrder {
  return {
    id: "ORD-TRUTH-1",
    shortCode: "BG-TRUTH-1",
    fulfillment: "delivery",
    placedAt: "2026-12-07T10:04:12.000Z",
    orderStatus: "Completed",
    paymentStatus: "Paid",
    petpoojaStatus: "Synced",
    timeline: [],
    store: {
      id: "branch_a",
      name: "Connaught Place",
      address: "G-24 Connaught Circle",
      area: "Connaught Place",
      city: "New Delhi",
      phone: "+91 11 4356 7890",
    },
    address: {
      label: "Home",
      contactName: "Test Customer",
      contactPhone: "+91 98765 43210",
      line1: "B-402",
      city: "New Delhi",
      state: "Delhi",
      pincode: "110034",
    },
    items: [
      {
        lineId: "line_1",
        productId: "prod_1",
        storeId: "branch_a",
        name: "Classic Veg Cheese Burger",
        // Legacy client-supplied amount: NOT the price the server captured.
        price: 999,
        unitPrice: 180,
        quantity: 1,
        availability: "available",
        // Server-normalised modifier: name only, no amount printed.
        modifiers: [
          {
            groupId: "extras",
            groupName: "Extras",
            optionId: "cheese",
            name: "Extra Cheese",
            priceDelta: 0,
          },
        ],
        // Priced option line that reconciles to the server subtotal.
        customizations: [{ name: "Extra Cheese", price: 25 }],
      },
    ],
    totals: {
      subtotal: 205,
      itemDiscount: 0,
      promoDiscount: 20,
      taxes: 9.26,
      tax: 9.26,
      deliveryFee: 30,
      packingFee: 10,
      currency: "INR",
      grandTotal: 225,
    },
    promo: { code: "SAVE20", discount: 20 },
    payment: {
      method: "upi",
      label: "UPI · GPay",
      status: "paid",
      transactionId: "txn_truth_1",
    },
  };
}

function stableReceipt(order: RichOrder): string {
  // toLocaleString() is machine-timezone dependent; only the DATE row varies.
  return getThermalReceiptText(order, "INVOICE", 48).replace(
    /^DATE    :.*$/m,
    "DATE    : <fixed>",
  );
}

/**
 * NEW order shape (owner decision 2026-12-16): menu prices EXCLUDE GST and 5%
 * is ADDED at checkout on the net food and the packaging fee:
 *   480 pre-GST food + 24 food GST + 40 delivery + 20 packaging + 1 packaging GST
 * = 565.
 */
function exclusiveOrder(): RichOrder {
  return {
    ...paidModifierWithCoupon(),
    id: "ORD-TRUTH-2",
    shortCode: "BG-TRUTH-2",
    promo: null,
    totals: {
      subtotal: 480,
      itemDiscount: 0,
      promoDiscount: 0,
      discount: 0,
      deliveryFee: 40,
      deliveryCharge: 40,
      packingFee: 20,
      packagingCharge: 20,
      packagingFee: 20,
      taxes: 25,
      tax: 25,
      grandTotal: 565,
      currency: "INR",
      taxModel: "exclusive",
      foodGst: 24,
      packagingGst: 1,
    },
    payment: {
      method: "upi",
      label: "UPI · GPay",
      status: "paid",
      transactionId: "txn_truth_2",
    },
  };
}

/** Amount after the first ₹ on the receipt line. */
function amountFor(text: string, prefix: RegExp): number {
  const line = text.split("\n").find((l) => prefix.test(l));
  expect(line, `missing ${prefix} line`).toBeTruthy();
  return Number(line!.split("₹")[1]);
}

describe("thermal invoice reconciliation", () => {
  it("prints the server unit price, paid modifier delta and inclusive GST", () => {
    const receipt = stableReceipt(paidModifierWithCoupon());

    expect(receipt).toContain("₹180.00");
    expect(receipt).toContain(">> EXTRA CHEESE");
    expect(receipt).toContain("+ Extra Cheese");
    expect(receipt).toContain("₹25.00");
    expect(receipt).toContain("COUPON DISCOUNT (SAVE20)");
    expect(receipt).toContain("of which GST included");
    expect(receipt).toContain("CGST (2.5%, incl.)");
    expect(receipt).not.toContain("999.00");
    expect(receipt).not.toContain("! COMPONENTS DO NOT RECONCILE");
    expect(receipt).toMatchInlineSnapshot(`
  "                  BURGONOMICS
               CRISP BURGERS & SIDES
        PAYMENT RECEIPT (NOT A TAX INVOICE)
  STORE   : Connaught Place
  ADDRESS : G-24 Connaught Circle
  PHONE   : +91 11 4356 7890
  ------------------------------------------------
  INVOICE : ORD-TRUTH-1
  DATE    : <fixed>
  CUST    : Test Customer
  PHONE   : +91 98765 43210
  TYPE    : DELIVERY
  ================================================
  ITEM DESCRIPTION       QTY      PRICE
  ------------------------------------------------
  Classic Veg Cheese Bur   1    ₹180.00
  >> EXTRA CHEESE
  + Extra Cheese                 ₹25.00
  ------------------------------------------------
  SUBTOTAL                : ₹      205.00
  COUPON DISCOUNT (SAVE20): ₹      -20.00
  DELIVERY CHARGE         : ₹       30.00
  PACKAGING CHARGE        : ₹       10.00
  ================================================
  GRAND TOTAL             : ₹      225.00
  of which GST included in above total
  CGST (2.5%, incl.)      : ₹        4.63
  SGST (2.5%, incl.)      : ₹        4.63
  ================================================
  PAYMENT METHOD          : UPI · GPAY
  TXN ID                  : txn_truth_1
  STATUS                  : PAID
  ------------------------------------------------
            Thank you for your business!
                BURGONOMICS DELIVERS
  "
    `);
  });

  it("prints a payment-receipt title (never a tax document) and no placeholder GSTIN when the outlet has none", () => {
    const receipt = getThermalReceiptText(paidModifierWithCoupon(), "INVOICE", 48);

    const title = receipt.split("\n").find((line) => line.includes("RECEIPT"))?.trim();
    expect(title).toBe("PAYMENT RECEIPT (NOT A TAX INVOICE)");
    // No "TAX INVOICE"/"TAX RECEIPT" title line and no bracketed instruction.
    expect(receipt).not.toMatch(/^\s*TAX (INVOICE|RECEIPT)\s*$/m);
    expect(receipt).not.toContain("[see outlet board");
    expect(receipt).not.toMatch(/^GSTIN\s*:/m);
    // The GST split stays as informational disclosure on the receipt.
    expect(receipt).toContain("CGST");
    expect(receipt).toContain("SGST");
  });

  it("prints the server-owned outlet GSTIN and a tax-invoice title when one is configured", () => {
    const order = paidModifierWithCoupon();
    const receipt = getThermalReceiptText(
      { ...order, store: { ...order.store, gstin: "24ABHFP6677N1ZG" } },
      "INVOICE",
      48,
    );

    expect(receipt).toMatch(/^GSTIN\s+: 24ABHFP6677N1ZG$/m);
    expect(receipt).toMatch(/^\s*TAX INVOICE$/m);
    expect(receipt).not.toContain("PAYMENT RECEIPT");
    expect(receipt).not.toContain("[see outlet board");
  });

  it("adds the exclusive-model GST so a NEW order's components reconcile", () => {
    const receipt = stableReceipt(exclusiveOrder());

    // The added GST is a component of the grand total, not a disclosure.
    expect(receipt).not.toContain("! COMPONENTS DO NOT RECONCILE");
    expect(receipt).toContain("GST (5%)");
    expect(amountFor(receipt, /^GST \(5%\)/)).toBe(25);
    expect(amountFor(receipt, /^CGST \(2\.5%\)/)).toBe(12.5);
    expect(amountFor(receipt, /^SGST \(2\.5%\)/)).toBe(12.5);
    // Never claim an ADDED tax was included in the menu price.
    expect(receipt).not.toContain("of which GST included");
    expect(receipt).not.toContain("incl.");
    const grandTotal = amountFor(receipt, /^GRAND TOTAL/);
    expect(grandTotal).toBe(565);
    // Every row printed ABOVE the grand total adds back to it exactly:
    // 480 food + 25 GST + 40 delivery + 20 packaging.
    const lines = receipt.split("\n");
    const start = lines.findIndex((l) => /^SUBTOTAL/.test(l));
    const end = lines.findIndex((l) => /^GRAND TOTAL/.test(l));
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const printedComponentSum = lines
      .slice(start, end)
      .filter((l) => l.includes("₹"))
      .reduce((sum, l) => sum + Number(l.split("₹")[1]), 0);
    expect(Math.round(printedComponentSum * 100)).toBe(Math.round(grandTotal * 100));
  });

  it("reconciles an exclusive order that also carries a coupon", () => {
    // 5% GST is charged on the net food AFTER the coupon: 480 - 50 = 430,
    // foodGst 21.50, packaging 20 + 1 GST, delivery 40 → 512.50.
    const order = exclusiveOrder();
    const receipt = stableReceipt({
      ...order,
      promo: { code: "SAVE50", discount: 50 },
      totals: {
        ...order.totals,
        promoDiscount: 50,
        discount: 50,
        taxes: 22.5,
        tax: 22.5,
        foodGst: 21.5,
        grandTotal: 512.5,
      },
    });

    expect(receipt).not.toContain("! COMPONENTS DO NOT RECONCILE");
    expect(receipt).toContain("COUPON DISCOUNT (SAVE50)");
    expect(amountFor(receipt, /^COUPON DISCOUNT/)).toBe(-50);
    expect(amountFor(receipt, /^GST \(5%\)/)).toBe(22.5);
    expect(amountFor(receipt, /^GRAND TOTAL/)).toBe(512.5);
  });

  it("prints a packaging charge that exists only as the server's packagingFee", () => {
    const order = exclusiveOrder();
    // A partially unified doc: neither legacy spelling is present, only the
    // server's own `packagingFee` snapshot.
    const partialTotals = { ...order.totals } as Record<string, unknown>;
    delete partialTotals.packingFee;
    delete partialTotals.packagingCharge;
    const receipt = stableReceipt({
      ...order,
      totals: partialTotals as unknown as RichOrder["totals"],
    });

    expect(receipt).toContain("PACKAGING CHARGE");
    expect(amountFor(receipt, /^PACKAGING CHARGE/)).toBe(20);
    expect(receipt).not.toContain("! COMPONENTS DO NOT RECONCILE");
  });

  it("discloses components that cannot be reconciled without changing the server total", () => {
    const order = paidModifierWithCoupon();
    const receipt = stableReceipt({
      ...order,
      totals: { ...order.totals, grandTotal: 999 },
    });

    expect(receipt).toContain("! COMPONENTS DO NOT RECONCILE");
    expect(receipt).toContain("SERVER GRAND");
    expect(receipt).toContain("₹      999.00");
  });
});

describe("undated order printing", () => {
  it("prints 'Not recorded' on KOT and invoice instead of the current clock", () => {
    const undated: RichOrder = { ...paidModifierWithCoupon(), placedAt: undefined };

    const kot = getThermalReceiptText(undated, "KOT", 48);
    expect(kot).toMatch(/^TIME\s+: Not recorded$/m);

    const invoice = getThermalReceiptText(undated, "INVOICE", 48);
    expect(invoice).toMatch(/^DATE\s+: Not recorded$/m);
  });

  it("keeps printing the real placement time when the order has one", () => {
    const kot = getThermalReceiptText(paidModifierWithCoupon(), "KOT", 48);
    expect(kot).not.toContain("TIME    : Not recorded");
  });

  it("prints placement time and date in IST on any device timezone", () => {
    const originalTz = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      // 22:00 IST is 16:30 UTC: a device-clock formatter would print 16:30.
      const order: RichOrder = {
        ...paidModifierWithCoupon(),
        placedAt: "2026-12-19T16:30:00.000Z",
      };
      expect(getThermalReceiptText(order, "KOT", 48)).toMatch(/^TIME\s+: 22:00$/m);
      expect(getThermalReceiptText(order, "INVOICE", 48)).toMatch(
        /^DATE\s+: 19 Dec 2026, 22:00$/m,
      );
    } finally {
      process.env.TZ = originalTz;
    }
  });
});
