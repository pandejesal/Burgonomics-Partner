/**
 * R1: the GST share contained in a GST-inclusive amount splits into CGST and
 * SGST that always add back to the tax line exactly. Odd paise used to print
 * CGST 2.38 + SGST 2.38 for a 4.77 tax, disagreeing with the tax line and the
 * server's 2.39 + 2.38.
 */
import { describe, expect, it } from 'vitest';
import {
  INITIAL_RICH_ORDERS,
  getThermalReceiptText,
  type RichOrder,
} from '../src/admin/pages/ordersData';
import { toRichOrderForTest } from '../src/admin/services/adminOrdersService';
import { gstDisplayFor } from '../src/utils/orderContract';

function lineStartingWith(text: string, prefix: string): string {
  const line = text.split('\n').find((l) => l.startsWith(prefix));
  expect(line, `missing ${prefix} line`).toBeTruthy();
  return line as string;
}

/** Amount after the first ₹ on the receipt line. */
function amountOn(line: string): number {
  return Number(line.split('₹')[1]);
}

describe('Thermal receipt coupon line (c9)', () => {
  const base = INITIAL_RICH_ORDERS[0];

  function amountFor(text: string, prefix: RegExp): number {
    const line = text.split('\n').find((l) => prefix.test(l));
    expect(line, `missing ${prefix} line`).toBeTruthy();
    return Number(line!.split('₹')[1]);
  }

  /** Sum EVERY printed totals row, including CGST/SGST, without item rows. */
  function printedTotalsSum(text: string): number {
    const lines = text.split('\n');
    const start = lines.findIndex((l) => /^SUBTOTAL/.test(l));
    const end = lines.findIndex((l) => /^GRAND TOTAL/.test(l));
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return lines
      .slice(start, end)
      .filter((l) => l.includes('₹'))
      .reduce((sum, l) => sum + Number(l.split('₹')[1]), 0);
  }

  function rawCouponOrder(overrides: Record<string, unknown> = {}) {
    return {
      id: 'ord_receipt_coupon',
      customerId: 'cust_1',
      customerName: 'Aarav',
      branchId: 'branch_surat_01',
      items: [{ id: 'p1', name: 'Burger', price: 1000, quantity: 1 }],
      totals: {
        subtotal: 1000,
        itemDiscount: 0,
        promoDiscount: 100,
        discount: 100,
        taxes: 0,
        tax: 0,
        deliveryFee: 50,
        deliveryCharge: 50,
        packingFee: 25,
        packagingCharge: 25,
        grandTotal: 975,
      },
      promo: { code: 'SAVE10', discount: 100 },
      orderType: 'delivery',
      status: 'preparing',
      paymentMethod: 'razorpay',
      paymentStatus: 'completed',
      createdAt: { seconds: 1762099000, toMillis: () => 1762099000_000 },
      ...overrides,
    } as any;
  }

  it('maps the live server promo and prints its code; every totals row reconciles', () => {
    const order = toRichOrderForTest('ord_receipt_coupon', rawCouponOrder());
    const text = getThermalReceiptText(order, 'INVOICE');
    expect(order.promo).toMatchObject({ code: 'SAVE10', discount: 100 });
    expect(text).toMatch(/COUPON DISCOUNT \(SAVE10\)/i);
    expect(amountFor(text, /COUPON DISCOUNT/i)).toBe(-100);
    expect(printedTotalsSum(text)).toBe(amountFor(text, /^GRAND TOTAL/));
  });

  it('uses the server promo.discount fallback when totals.promoDiscount is absent', () => {
    const raw = rawCouponOrder({
      totals: {
        ...rawCouponOrder().totals,
        promoDiscount: 0,
        discount: 0,
        deliveryFee: 0,
        deliveryCharge: 0,
        packingFee: 0,
        packagingCharge: 0,
        grandTotal: 900,
      },
    });
    const order = toRichOrderForTest('ord_receipt_coupon', raw);
    const text = getThermalReceiptText(order, 'INVOICE');
    expect(text).toMatch(/COUPON DISCOUNT \(SAVE10\)/i);
    expect(amountFor(text, /COUPON DISCOUNT/i)).toBe(-100);
    expect(printedTotalsSum(text)).toBe(amountFor(text, /^GRAND TOTAL/));
  });

  it('hides the coupon line when there is no coupon and still reconciles an item discount', () => {
    const order: RichOrder = {
      ...base,
      promo: null,
      totals: {
        ...base.totals,
        subtotal: 1000,
        itemDiscount: 100,
        promoDiscount: 0,
        discount: 100,
        tax: 0,
        taxes: 0,
        deliveryFee: 0,
        deliveryCharge: 0,
        packingFee: 0,
        packagingCharge: 0,
        grandTotal: 900,
      },
    };
    const text = getThermalReceiptText(order, 'INVOICE');
    expect(text).not.toMatch(/COUPON DISCOUNT/i);
    expect(amountFor(text, /^ITEM DISCOUNT/)).toBe(-100);
    expect(printedTotalsSum(text)).toBe(amountFor(text, /^GRAND TOTAL/));
  });
});

describe('Thermal receipt GST split (R1)', () => {
  it('splits an odd-paise tax exactly: 4.77 -> CGST 2.39 + SGST 2.38', () => {
    const base = INITIAL_RICH_ORDERS[0];
    const order: RichOrder = {
      ...base,
      totals: { ...base.totals, tax: 4.77, taxes: 4.77 },
    };

    const text = getThermalReceiptText(order, 'TAX_RECEIPT');
    const cgst = amountOn(lineStartingWith(text, 'CGST'));
    const sgst = amountOn(lineStartingWith(text, 'SGST'));

    expect(cgst).toBe(2.39);
    expect(sgst).toBe(2.38);
    // The halves re-add to the tax line exactly (never 2.38 + 2.38 = 4.76).
    expect(Math.round((cgst + sgst) * 100)).toBe(477);
  });
});

/**
 * Owner decision 2026-12-16: new orders are `taxModel: "exclusive"` (5% GST
 * ADDED at checkout on the net food + the packaging fee); docs without the
 * stamp are legacy GST-inclusive orders. Partner must carry that stamp through
 * its totals mapping and label/print the GST accordingly.
 */
describe('server tax-model truth through the Partner contract', () => {
  /** The doc shape createOnlineDraft/createCashOrder actually persist. */
  function rawExclusiveOrder(overrides: Record<string, unknown> = {}) {
    const pricing = {
      taxModel: 'exclusive',
      taxInclusive: false,
      foodSubtotal: 480,
      packagingFee: 20,
      deliveryFee: 40,
      gst: 25,
      foodGst: 24,
      packagingGst: 1,
      cgst: 12.5,
      sgst: 12.5,
      discount: 0,
      loyaltyDiscount: 0,
      grandTotal: 565,
      subtotal: 480,
      itemDiscount: 0,
      promoDiscount: 0,
      taxes: 25,
      packingFee: 20,
      gstRate: 0.05,
      currency: 'INR',
    };
    return {
      id: 'ord_exclusive',
      customerId: 'cust_1',
      customerName: 'Aarav',
      branchId: 'branch_surat_01',
      items: [{ id: 'p1', name: 'Burger', price: 480, quantity: 1 }],
      pricing,
      totals: { ...pricing },
      orderType: 'delivery',
      status: 'preparing',
      paymentMethod: 'razorpay',
      paymentStatus: 'completed',
      createdAt: { seconds: 1762099000, toMillis: () => 1762099000_000 },
      ...overrides,
    } as any;
  }

  it('carries taxModel, the GST split and the packaging fee into Partner totals', () => {
    const order = toRichOrderForTest('ord_exclusive', rawExclusiveOrder());

    expect(order.totals.taxModel).toBe('exclusive');
    expect(order.totals.foodGst).toBe(24);
    expect(order.totals.packagingGst).toBe(1);
    expect(order.totals.packagingFee).toBe(20);
    expect(order.totals.taxes).toBe(25);
    expect(order.totals.grandTotal).toBe(565);
  });

  it('receipts an exclusive order with an ADDED GST row that reconciles', () => {
    const order = toRichOrderForTest('ord_exclusive', rawExclusiveOrder());
    const text = getThermalReceiptText(order, 'INVOICE');

    expect(text).not.toMatch(/! COMPONENTS DO NOT RECONCILE/);
    const gst = amountOn(lineStartingWith(text, 'GST (5%)'));
    expect(gst).toBe(25);
    expect(text).toMatch(/^CGST \(2\.5%\)/m);
    expect(text).toMatch(/^SGST \(2\.5%\)/m);
    // The added tax is never described as included in the menu price.
    expect(text).not.toMatch(/of which GST included/);
    expect(text).not.toMatch(/incl\.\)/);
    // Every component above the grand total adds back to it.
    const lines = text.split('\n');
    const start = lines.findIndex((l) => /^SUBTOTAL/.test(l));
    const end = lines.findIndex((l) => /^GRAND TOTAL/.test(l));
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const sum = lines
      .slice(start, end)
      .filter((l) => l.includes('\u20b9'))
      .reduce((total, l) => total + Number(l.split('\u20b9')[1]), 0);
    expect(Math.round(sum * 100)).toBe(amountOn(lineStartingWith(text, 'GRAND TOTAL')) * 100);
  });

  it("reads the server's packagingFee when no legacy spelling is written", () => {
    const raw = rawExclusiveOrder();
    const partial = { ...raw.totals } as Record<string, unknown>;
    delete partial.packingFee;
    delete partial.packagingCharge;
    const order = toRichOrderForTest('ord_exclusive', {
      ...raw,
      totals: partial,
      pricing: partial,
    });

    expect(order.totals.packingFee).toBe(20);
    expect(order.totals.packagingCharge).toBe(20);
  });

  it('keeps a legacy doc (no stamp) inclusive and never adds its GST again', () => {
    // A pre-2026-12-16 doc: prices INCLUDE the 5% and no tax model was stamped.
    const order = toRichOrderForTest('ord_legacy', {
      id: 'ord_legacy',
      customerId: 'cust_1',
      customerName: 'Aarav',
      branchId: 'branch_surat_01',
      items: [{ id: 'p1', name: 'Burger', price: 1000, quantity: 1 }],
      totals: {
        subtotal: 1000,
        itemDiscount: 0,
        promoDiscount: 0,
        deliveryFee: 50,
        deliveryCharge: 50,
        packingFee: 25,
        packagingCharge: 25,
        taxes: 47.62,
        tax: 47.62,
        grandTotal: 1075,
      },
      orderType: 'delivery',
      status: 'preparing',
      paymentMethod: 'razorpay',
      paymentStatus: 'completed',
      createdAt: { seconds: 1762099000, toMillis: () => 1762099000_000 },
    } as any);
    const text = getThermalReceiptText(order, 'INVOICE');

    expect(order.totals.taxModel).toBeUndefined();
    expect(gstDisplayFor(order.totals)).toEqual({
      label: 'Incl. GST (5%)',
      amount: 47.62,
      added: false,
    });
    expect(text).toMatch(/of which GST included/);
    expect(text).toMatch(/^CGST \(2\.5%, incl\.\)/m);
    // The inclusive share is a disclosure BELOW the total, never a component.
    expect(text).not.toMatch(/! COMPONENTS DO NOT RECONCILE/);
    const lines = text.split('\n');
    const start = lines.findIndex((l) => /^SUBTOTAL/.test(l));
    const end = lines.findIndex((l) => /^GRAND TOTAL/.test(l));
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const sum = lines
      .slice(start, end)
      .filter((l) => l.includes('\u20b9'))
      .reduce((total, l) => total + Number(l.split('\u20b9')[1]), 0);
    expect(Math.round(sum * 100)).toBe(amountOn(lineStartingWith(text, 'GRAND TOTAL')) * 100);
  });
});

describe('Thermal receipt TXN ID (W2-R3-F1)', () => {
  const base = INITIAL_RICH_ORDERS[0];

  function txnLine(text: string): string {
    return lineStartingWith(text, 'TXN ID');
  }

  it('prints the captured gateway reference when one exists', () => {
    const order: RichOrder = {
      ...base,
      payment: { ...base.payment, method: 'upi', transactionId: 'pay_RzpLIVE123' },
      paymentStatus: 'Paid',
    };
    expect(txnLine(getThermalReceiptText(order, 'INVOICE'))).toContain('pay_RzpLIVE123');
  });

  it('does NOT claim CASH_SETTLED for a counter-UPI order with no gateway id', () => {
    const order: RichOrder = {
      ...base,
      payment: { method: 'upi', label: 'UPI (counter)', status: 'paid' },
      paymentStatus: 'Paid',
    };
    const line = txnLine(getThermalReceiptText(order, 'INVOICE'));
    expect(line).not.toContain('CASH_SETTLED');
    expect(line).toContain('NO GATEWAY REFERENCE');
  });

  it('does NOT claim CASH_SETTLED for a paid card/wallet order with no gateway id', () => {
    const card: RichOrder = {
      ...base,
      payment: { method: 'card', label: 'Card (counter)', status: 'paid' },
      paymentStatus: 'Paid',
    };
    expect(txnLine(getThermalReceiptText(card, 'INVOICE'))).not.toContain('CASH_SETTLED');
  });

  it('prints CASH_SETTLED only for a settled COD ticket', () => {
    const cod: RichOrder = {
      ...base,
      payment: { method: 'cod', label: 'Cash on Delivery', status: 'paid' },
      paymentStatus: 'Paid',
    };
    expect(txnLine(getThermalReceiptText(cod, 'INVOICE'))).toContain('CASH_SETTLED');
  });

  it('never says CASH_SETTLED while COD is still pending', () => {
    const pending: RichOrder = {
      ...base,
      payment: { method: 'cod', label: 'Cash on Delivery', status: 'pending' },
      paymentStatus: 'Pending',
    };
    expect(txnLine(getThermalReceiptText(pending, 'INVOICE'))).not.toContain('CASH_SETTLED');
  });
});

describe('gstDisplayFor labelling (R-GST)', () => {
  it('labels an exclusive order "GST (5%)" and marks the amount as ADDED', () => {
    expect(
      gstDisplayFor({ taxModel: 'exclusive', foodGst: 24, packagingGst: 1, taxes: 25 }),
    ).toEqual({ label: 'GST (5%)', amount: 25, added: true });
  });

  it('falls back to the authoritative GST total when the split was lost', () => {
    expect(gstDisplayFor({ taxModel: 'exclusive', taxes: 25 })).toEqual({
      label: 'GST (5%)',
      amount: 25,
      added: true,
    });
  });

  it('uses the exact split when BOTH halves are present', () => {
    expect(gstDisplayFor({ taxModel: 'exclusive', foodGst: 24, packagingGst: 1 })).toEqual({
      label: 'GST (5%)',
      amount: 25,
      added: true,
    });
  });

  it('does not treat a packaging-only half as the whole GST: declared 25 wins over 1', () => {
    expect(gstDisplayFor({ taxModel: 'exclusive', packagingGst: 1, taxes: 25 })).toEqual({
      label: 'GST (5%)',
      amount: 25,
      added: true,
    });
  });

  it('does not treat a food-only half as the whole GST: declared 25 wins over 24', () => {
    expect(gstDisplayFor({ taxModel: 'exclusive', foodGst: 24, tax: 25 })).toEqual({
      label: 'GST (5%)',
      amount: 25,
      added: true,
    });
  });

  it('labels a legacy order "Incl. GST (5%)" and never marks it ADDED', () => {
    expect(gstDisplayFor({ tax: 4.77, taxes: 4.77 })).toEqual({
      label: 'Incl. GST (5%)',
      amount: 4.77,
      added: false,
    });
  });

  it('reports no GST for a doc that carries none', () => {
    expect(gstDisplayFor(undefined)).toEqual({
      label: 'Incl. GST (5%)',
      amount: 0,
      added: false,
    });
  });
});
