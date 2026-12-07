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
  STORE   : Connaught Place
  ADDRESS : G-24 Connaught Circle
  PHONE   : +91 11 4356 7890
  GSTIN   : [see outlet board / request tax
  invoice]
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
