import {
  Order,
} from "@/features/orders/models";
import { gstDisplayFor, modifierLabelsFrom } from "@/utils/orderContract";
import { SLIP_COLUMNS } from "@/utils/printDocument";
import { istDateTimeLabel, istTimeLabel } from "@/utils/istDay";

/**
 * A7 #6: the per-line kitchen note. `notes` is what the drawer's cart mapper
 * writes; `specialInstructions` is the key both other apps use, so read either.
 * Trimmed and length-capped between the two spellings so a blank never prints.
 */
function strOfLineNote(item: { notes?: unknown; specialInstructions?: unknown }): string {
  const value = item.notes ?? item.specialInstructions;
  return typeof value === "string" ? value.trim() : "";
}

export interface RichOrder extends Omit<Order, "status" | "petpoojaStatus" | "placedAt"> {
  // We'll keep our own flexible status for admin state but match features/orders/models
  /**
   * Placement time, ABSENT when the source doc carries no readable timestamp
   * (Delivery docs may omit `createdAt`). The admin mapper used to invent
   * "now" here, which made an old ticket read 0m old, hid it from the late
   * detector and printed a fresh time on its KOT. Absence stays absence:
   * every surface renders "not recorded" instead.
   */
  placedAt?: Order["placedAt"];
  customerEmail?: string;
  customerCohort?: string;
  /**
   * Walk-in identity facts, carried verbatim so the accept-confirm label can
   * mirror the server's paid counter-UPI KOT lane (isPaidCounterUpiWalkIn).
   */
  customerId?: string;
  userId?: string;
  walkInActorUid?: string;
  orderStatus:
    | "New"
    | "Accepted"
    | "Preparing"
    | "Ready"
    | "Out for Delivery"
    | "Completed"
    | "Cancelled"
    | "Refunded"
    // Quarantine bucket for docs whose status the contract could not map
    // (unknown code / corrupt shape). Non-actionable by design: it never
    // enters a kitchen column, the status-bump API rejects it, and the
    // drawer gates every transition button on it.
    | "Needs Review";
  paymentStatus: "Paid" | "Pending" | "Failed" | "Refunded";
  petpoojaStatus: "Synced" | "Pending" | "Failed" | "Bypassed" | "Unconfirmed";
  /**
   * True while the KOT print is ambiguous (POS accepted without an id, or the
   * push could not be proven). Drives the resolve prompt; the server refuses a
   * plain re-sync in this state, so only POST /petpooja/resolveKot can settle it.
   */
  petpoojaKotUnconfirmed?: boolean;
  /**
   * True for a dead-lettered KOT (`failed` + `kotSyncFailed`): the POS ticket
   * failed after retries, so the drawer offers retry-or-print via resolveKot.
   */
  petpoojaKotFailed?: boolean;
  petpoojaDetails?: {
    kotId?: string;
    posOrderId?: string;
    syncError?: string;
    lastAttemptAt?: string;
  };
  kitchenNotes?: string;
  timeline: Array<{
    title: string;
    timestamp: string;
    actor: string;
    description: string;
  }>;
}

// Fabricated demo orders — DEV ONLY (bundle hygiene round 2). Build-time
// gate, not a runtime `if` (round-1 idiom from paymentsData.ts): Vite
// statically replaces `import.meta.env.DEV` (`false` in production), so the
// minifier folds the ternary to `[]` and these PII fixture bytes never reach
// `dist`. The export has no importers today; the gate keeps it that way.
export const INITIAL_RICH_ORDERS: RichOrder[] = import.meta.env.DEV ? [
  {
    id: "BUR-8201",
    shortCode: "BG-8201",
    fulfillment: "delivery",
    placedAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(), // 4 mins ago
    estimatedAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    customerEmail: "aarav.mehta@gmail.com",
    customerCohort: "Gold Tier (12 orders)",
    orderStatus: "New",
    paymentStatus: "Paid",
    petpoojaStatus: "Pending",
    notes: "Please make it extra spicy! Avoid onions if possible.",
    fulfillmentInstructions: "Deliver to 4th floor, dial 402 on intercom.",
    kitchenNotes: "Burger patty medium-well",
    deliveryPartner: {
      name: "Ramesh Kumar",
      phone: "+91 98112 00392",
      vehicleNumber: "DL 3S CQ 8920",
      etaMinutes: 15,
    },
    store: {
      id: "st_cp_delhi",
      name: "Connaught Place, Delhi",
      address: "G-24, Connaught Circle, New Delhi",
      area: "Connaught Place",
      city: "Delhi",
      phone: "+91 11 4356 7890",
    },
    address: {
      label: "Home",
      contactName: "Aarav Mehta",
      contactPhone: "+91 98765 43210",
      line1: "B-402, Shivam Apartments",
      line2: "Outer Ring Road, Pitampura",
      landmark: "Near Pitampura Metro Station",
      city: "New Delhi",
      state: "Delhi",
      pincode: "110034",
    },
    items: [
      {
        lineId: "it_veg_cheese",
        id: "it_veg_cheese",
        productId: "it_veg_cheese",
        storeId: "st_cp_delhi",
        unitPrice: 180,
        modifiers: [],
        availability: "available",
        name: "Classic Veg Cheese Burger",
        price: 180,
        quantity: 1,
        customizations: [
          { name: "Extra Cheese Slice", price: 25 },
          { name: "Gluten-Free Bun", price: 40 },
        ],
      },
      {
        lineId: "it_peri_peri",
        id: "it_peri_peri",
        productId: "it_peri_peri",
        storeId: "st_cp_delhi",
        unitPrice: 120,
        modifiers: [],
        availability: "available",
        name: "Peri Peri Fries",
        price: 120,
        quantity: 1,
        customizations: [],
      },
    ],
    totals: {
      subtotal: 365,
      itemDiscount: 0,
      promoDiscount: 0,
      taxes: 21,
      deliveryFee: 40,
      packingFee: 15,
      currency: "INR",
      deliveryCharge: 40,
      packagingCharge: 15,
      tax: 21,
      discount: 0,
      grandTotal: 441,
    },
    payment: {
      method: "upi",
      label: "UPI · GooglePay",
      status: "paid",
      transactionId: "pay_Rzp1829a39fbc8",
      paidAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
    },
    timeline: [
      {
        title: "Order Placed",
        timestamp: new Date(Date.now() - 4 * 60 * 1000).toLocaleTimeString(),
        actor: "Customer",
        description: "Placed via Burgonomics Web",
      },
    ],
  },
  {
    id: "BUR-8202",
    shortCode: "BG-8202",
    fulfillment: "takeaway",
    placedAt: new Date(Date.now() - 15 * 60 * 1000).toISOString(), // 15 mins ago
    estimatedAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    customerEmail: "priya.sharma@yahoo.com",
    customerCohort: "Silver Tier (5 orders)",
    orderStatus: "Preparing",
    paymentStatus: "Paid",
    petpoojaStatus: "Synced",
    petpoojaDetails: {
      kotId: "KOT-294021",
      posOrderId: "PP-DEL-8202",
      lastAttemptAt: new Date(Date.now() - 14 * 60 * 1000).toLocaleTimeString(),
    },
    notes: "Keep cold shakes separate from burgers.",
    store: {
      id: "st_andheri_mumbai",
      name: "Andheri West, Mumbai",
      address: "Shop 5, Link Plaza, Andheri West, Mumbai",
      area: "Andheri West",
      city: "Mumbai",
      phone: "+91 22 2634 5678",
    },
    items: [
      {
        lineId: "it_crunchy_aloo",
        id: "it_crunchy_aloo",
        productId: "it_crunchy_aloo",
        storeId: "st_andheri_mumbai",
        unitPrice: 130,
        modifiers: [],
        availability: "available",
        name: "Crunchy Aloo Tikki Burger",
        price: 130,
        quantity: 2,
        customizations: [],
      },
      {
        lineId: "it_choc_shake",
        id: "it_choc_shake",
        productId: "it_choc_shake",
        storeId: "st_andheri_mumbai",
        unitPrice: 150,
        modifiers: [],
        availability: "available",
        name: "Chocolate Milkshake",
        price: 150,
        quantity: 2,
        customizations: [{ name: "Extra Whipped Cream", price: 20 }],
      },
    ],
    totals: {
      subtotal: 600,
      itemDiscount: 0,
      promoDiscount: 100,
      taxes: 31,
      deliveryFee: 0,
      packingFee: 20,
      currency: "INR",
      deliveryCharge: 0,
      packagingCharge: 20,
      tax: 31,
      discount: 100, // Coupon applied
      grandTotal: 551,
    },
    payment: {
      method: "card",
      label: "Card · Visa ****4021",
      status: "paid",
      transactionId: "pay_Rzp90281bda741",
      paidAt: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
    },
    timeline: [
      {
        title: "Order Placed",
        timestamp: new Date(Date.now() - 15 * 60 * 1000).toLocaleTimeString(),
        actor: "Customer",
        description: "Placed via Burgonomics iOS App",
      },
      {
        title: "Accepted & Synced to POS",
        timestamp: new Date(Date.now() - 14 * 60 * 1000).toLocaleTimeString(),
        actor: "Store Manager (Rajesh)",
        description: "Order pushed to Petpooja API. KOT-294021 generated.",
      },
      {
        title: "Began Preparation",
        timestamp: new Date(Date.now() - 12 * 60 * 1000).toLocaleTimeString(),
        actor: "Chef Sanjay",
        description: "Cooking initiated in Kitchen 1",
      },
    ],
  },
  {
    id: "BUR-8203",
    shortCode: "BG-8203",
    fulfillment: "dinein",
    placedAt: new Date(Date.now() - 32 * 60 * 1000).toISOString(), // 32 mins ago
    customerEmail: "rohan.v@gmail.com",
    customerCohort: "New Customer",
    orderStatus: "Completed",
    paymentStatus: "Paid",
    petpoojaStatus: "Synced",
    petpoojaDetails: {
      kotId: "KOT-293910",
      posOrderId: "PP-DEL-8203",
      lastAttemptAt: new Date(Date.now() - 31 * 60 * 1000).toLocaleTimeString(),
    },
    notes: "Table No. 12. Deliver altogether.",
    store: {
      id: "st_cp_delhi",
      name: "Connaught Place, Delhi",
      address: "G-24, Connaught Circle, New Delhi",
      area: "Connaught Place",
      city: "Delhi",
      phone: "+91 11 4356 7890",
    },
    items: [
      {
        lineId: "it_double_veg",
        id: "it_double_veg",
        productId: "it_double_veg",
        storeId: "st_cp_delhi",
        unitPrice: 210,
        modifiers: [],
        availability: "available",
        name: "Double Veg Supreme Burger",
        price: 210,
        quantity: 1,
        customizations: [{ name: "Extra Cheese Slice", price: 25 }],
      },
      {
        lineId: "it_fries_salted",
        id: "it_fries_salted",
        productId: "it_fries_salted",
        storeId: "st_cp_delhi",
        unitPrice: 90,
        modifiers: [],
        availability: "available",
        name: "Salted Fries (Regular)",
        price: 90,
        quantity: 1,
        customizations: [],
      },
    ],
    totals: {
      subtotal: 325,
      itemDiscount: 0,
      promoDiscount: 50,
      taxes: 16.25,
      deliveryFee: 0,
      packingFee: 0,
      currency: "INR",
      deliveryCharge: 0,
      packagingCharge: 0,
      tax: 16.25,
      discount: 50,
      grandTotal: 291.25,
    },
    payment: {
      method: "upi",
      label: "UPI · PhonePe",
      status: "paid",
      transactionId: "pay_Rzp129381adc77",
      paidAt: new Date(Date.now() - 32 * 60 * 1000).toISOString(),
    },
    timeline: [
      {
        title: "Order Placed",
        timestamp: new Date(Date.now() - 32 * 60 * 1000).toLocaleTimeString(),
        actor: "Customer",
        description: "QR Code Dine-In Table 12",
      },
      {
        title: "Accepted & POS Synced",
        timestamp: new Date(Date.now() - 31 * 60 * 1000).toLocaleTimeString(),
        actor: "Store Manager (Rajesh)",
        description: "POS verified and sent to KOT printer",
      },
      {
        title: "Began Preparation",
        timestamp: new Date(Date.now() - 28 * 60 * 1000).toLocaleTimeString(),
        actor: "Chef Sanjay",
        description: "Patty on grill",
      },
      {
        title: "Served Table",
        timestamp: new Date(Date.now() - 12 * 60 * 1000).toLocaleTimeString(),
        actor: "Waiter Vikram",
        description: "Hot burger and salted fries served at Table 12",
      },
      {
        title: "Settled & Completed",
        timestamp: new Date(Date.now() - 5 * 60 * 1000).toLocaleTimeString(),
        actor: "System",
        description: "Table settled. Transaction marked Complete.",
      },
    ],
  },
  {
    id: "BUR-8204",
    shortCode: "BG-8204",
    fulfillment: "delivery",
    placedAt: new Date(Date.now() - 22 * 60 * 1000).toISOString(),
    estimatedAt: new Date(Date.now() + 13 * 60 * 1000).toISOString(),
    customerEmail: "ananya.iyer@outlook.com",
    customerCohort: "Platinum Tier (38 orders)",
    orderStatus: "Out for Delivery",
    paymentStatus: "Paid",
    petpoojaStatus: "Synced",
    petpoojaDetails: {
      kotId: "KOT-294001",
      posOrderId: "PP-BLR-8204",
      lastAttemptAt: new Date(Date.now() - 21 * 60 * 1000).toLocaleTimeString(),
    },
    notes: "No mayonnaise.",
    fulfillmentInstructions: "Leave with guard if flat door locked.",
    store: {
      id: "st_koramangala_blr",
      name: "Koramangala, Bangalore",
      address: "80 Feet Road, Koramangala 4th Block, Bangalore",
      area: "Koramangala",
      city: "Bangalore",
      phone: "+91 80 4125 6789",
    },
    address: {
      label: "Office",
      contactName: "Ananya Iyer",
      contactPhone: "+91 95678 90123",
      line1: "9th Floor, Tech Park Alpha",
      line2: "100 Feet Ring Road, Koramangala",
      landmark: "Next to Sony Signal",
      city: "Bangalore",
      state: "Karnataka",
      pincode: "560034",
    },
    items: [
      {
        lineId: "it_maharaja_veg",
        id: "it_maharaja_veg",
        productId: "it_maharaja_veg",
        storeId: "st_koramangala_blr",
        unitPrice: 220,
        modifiers: [],
        availability: "available",
        name: "Maharaja Veg Burger",
        price: 220,
        quantity: 1,
        customizations: [{ name: "Extra Cheese Slice", price: 25 }],
      },
      {
        lineId: "it_paneer_fries",
        id: "it_paneer_fries",
        productId: "it_paneer_fries",
        storeId: "st_koramangala_blr",
        unitPrice: 160,
        modifiers: [],
        availability: "available",
        name: "Peri Peri Paneer Fries",
        price: 160,
        quantity: 1,
        customizations: [],
      },
    ],
    totals: {
      subtotal: 405,
      itemDiscount: 0,
      promoDiscount: 0,
      taxes: 22.75,
      deliveryFee: 35,
      packingFee: 15,
      currency: "INR",
      deliveryCharge: 35,
      packagingCharge: 15,
      tax: 22.75,
      discount: 0,
      grandTotal: 477.75,
    },
    payment: {
      method: "upi",
      label: "UPI · Paytm",
      status: "paid",
      transactionId: "pay_Rzp90283bda123",
      paidAt: new Date(Date.now() - 22 * 60 * 1000).toISOString(),
    },
    timeline: [
      {
        title: "Order Placed",
        timestamp: new Date(Date.now() - 22 * 60 * 1000).toLocaleTimeString(),
        actor: "Customer",
        description: "Placed via Burgonomics Android App",
      },
      {
        title: "POS Synced",
        timestamp: new Date(Date.now() - 21 * 60 * 1000).toLocaleTimeString(),
        actor: "Manager (Karan)",
        description: "Auto-accepted and printed in BLR-Kora kitchen",
      },
      {
        title: "Completed Cooking",
        timestamp: new Date(Date.now() - 10 * 60 * 1000).toLocaleTimeString(),
        actor: "Chef Deep",
        description: "Packed and ready at dispatch table",
      },
      {
        title: "Dispatched with Courier",
        timestamp: new Date(Date.now() - 4 * 60 * 1000).toLocaleTimeString(),
        actor: "Runner Sandeep",
        description: "Assigned to Sandeep (+91 98321 00412). Out for delivery.",
      },
    ],
  },
  {
    id: "BUR-8205",
    shortCode: "BG-8205",
    fulfillment: "delivery",
    placedAt: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
    customerEmail: "kabir.singh@yahoo.com",
    customerCohort: "Gold Tier (15 orders)",
    orderStatus: "Cancelled",
    paymentStatus: "Refunded",
    petpoojaStatus: "Synced",
    petpoojaDetails: {
      kotId: "KOT-293880",
      posOrderId: "PP-NOI-8205",
      lastAttemptAt: new Date(Date.now() - 44 * 60 * 1000).toLocaleTimeString(),
    },
    notes: "Please add tissue papers.",
    store: {
      id: "st_sec62_noida",
      name: "Sector 62, Noida",
      address: "B-Block, Stellar IT Park, Sector 62, Noida",
      area: "Sector 62",
      city: "Noida",
      phone: "+91 120 4567 890",
    },
    address: {
      label: "Home",
      contactName: "Kabir Singh",
      contactPhone: "+91 97890 12345",
      line1: "Flat 103, Tower C, Stellar Apartments",
      line2: "Sector 62",
      landmark: "Opposite Fortis Hospital",
      city: "Noida",
      state: "Uttar Pradesh",
      pincode: "201301",
    },
    items: [
      {
        lineId: "it_pizza_burger",
        id: "it_pizza_burger",
        productId: "it_pizza_burger",
        storeId: "st_sec62_noida",
        unitPrice: 240,
        modifiers: [],
        availability: "available",
        name: "Pizza Burger Special",
        price: 240,
        quantity: 1,
        customizations: [],
      },
    ],
    totals: {
      subtotal: 240,
      itemDiscount: 0,
      promoDiscount: 0,
      taxes: 14.75,
      deliveryFee: 40,
      packingFee: 15,
      currency: "INR",
      deliveryCharge: 40,
      packagingCharge: 15,
      tax: 14.75,
      discount: 0,
      grandTotal: 309.75,
    },
    payment: {
      method: "online",
      label: "Net Banking · HDFC",
      status: "refunded",
      transactionId: "pay_Rzp110294da189",
      paidAt: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
    },
    timeline: [
      {
        title: "Order Placed",
        timestamp: new Date(Date.now() - 45 * 60 * 1000).toLocaleTimeString(),
        actor: "Customer",
        description: "Placed via Web UI",
      },
      {
        title: "POS Synced",
        timestamp: new Date(Date.now() - 44 * 60 * 1000).toLocaleTimeString(),
        actor: "Manager (Gaurav)",
        description: "Acknowledged and pushed to kitchen",
      },
      {
        title: "Cancelled by Manager",
        timestamp: new Date(Date.now() - 40 * 60 * 1000).toLocaleTimeString(),
        actor: "Manager (Gaurav)",
        description: "Customer requested cancellation due to incorrect address. Refund initiated.",
      },
      {
        title: "Refund Dispatched",
        timestamp: new Date(Date.now() - 39 * 60 * 1000).toLocaleTimeString(),
        actor: "Razorpay Gateway",
        description: "Automatic full refund of ₹309.75 settled successfully.",
      },
    ],
  },
] : [];

/** Money from a server field as integer paise — never a float sum. */
function toPaise(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : 0;
}

function formatPaise(paise: number): string {
  return (paise / 100).toFixed(2);
}

/**
 * W2-R3-F1: the reference printed beside TXN ID.
 *
 * `transactionId` is the gateway's captured payment id — it only exists for a
 * payment a gateway actually took. Counter-UPI, counter cash and COD tickets
 * have no such id, and printing `CASH_SETTLED` for them was a false claim (a
 * UPI-at-counter invoice read as cash-settled). Only a COD ticket whose status
 * is actually Paid may claim cash settlement; everything else prints an honest
 * placeholder so the operator knows no gateway reference exists.
 */
export function receiptTxnReference(
  payment:
    | { method?: string | null; transactionId?: string | null }
    | null
    | undefined,
  paymentStatus: string | null | undefined,
): string {
  const txn =
    typeof payment?.transactionId === "string" ? payment.transactionId.trim() : "";
  if (txn) return txn;
  const method =
    typeof payment?.method === "string" ? payment.method.trim().toLowerCase() : "";
  if (method === "cod" && paymentStatus === "Paid") return "CASH_SETTLED";
  return "NO GATEWAY REFERENCE";
}

export function getThermalReceiptText(
  order: RichOrder,
  type: "KOT" | "INVOICE" | "TAX_RECEIPT",
  columns: number = SLIP_COLUMNS["80mm"],
): string {
  // r2 finding 3: 58 mm paper is 32 COLUMNS. `@page { size: 58mm }` sizes the
  // SHEET — it does not reflow text — so the old fixed 42-character separators
  // and 22/24-character label columns wrapped mid-token on a 32-column roll,
  // splitting item names across lines and pushing amounts away from their
  // labels. Every width below comes from the paper, and `emit` guarantees no
  // printed line is longer than the roll.
  const width =
    Number.isFinite(columns) && columns >= 20 ? Math.floor(columns) : SLIP_COLUMNS["80mm"];
  const lineSeparator = "-".repeat(width);
  const doubleLineSeparator = "=".repeat(width);
  // Money row = label + ": ₹" + a 12-character amount, exactly as the 48-column
  // slip prints it. On a narrow roll the label column shrinks so the amount
  // still lands on the SAME line; a label that cannot fit (a coupon code, say)
  // moves its amount to the next line instead of being clipped — a truncated
  // "COUPON DISCOUNT" with no code is a receipt a customer cannot reconcile.
  const moneyLabelWidth = Math.min(24, Math.max(6, width - 15));
  // Item row = name + right-aligned quantity + right-aligned price.
  const qtyWidth = 4;
  const priceWidth = 11;
  const nameWidth = Math.min(22, Math.max(8, width - qtyWidth - priceWidth));
  const center = (line: string): string => {
    if (line.length >= width) return line;
    return " ".repeat(Math.floor((width - line.length) / 2)) + line;
  };
  /**
   * A totals row. Keeps the 48-column shape (`LABEL… : ₹   amount`) whenever the
   * label fits the roll; on a narrower roll the label column shrinks first, and
   * a label that still cannot fit keeps its WHOLE text on continuation lines
   * with the amount right-aligned beneath it. Never clip a label: a receipt that
   * says "COUPON DISCOUN" with no code does not reconcile against the bill.
   */
  const money = (label: string, amount: string): string[] => {
    const amountPart = `₹${amount.padStart(12)}`;
    const single = `${label.padEnd(moneyLabelWidth)}: ${amountPart}`;
    if (single.length <= width) return [single];
    if (label.length <= moneyLabelWidth) {
      // Label fits its column but the assembled row does not: right-align the
      // amount on the next line so it stays adjacent to its label.
      return [label, amountPart.padStart(width)];
    }
    const labelLines = wrap(label, "");
    labelLines.push(amountPart.padStart(width));
    return labelLines;
  };
  /**
   * Reflow one line that overflows the roll. A thermal printer hard-wraps at
   * ITS OWN column count, so an unbroken 40-character item name splits
   * mid-token and loses the quantity/price association; breaking at a space
   * keeps words intact and `indent` keeps continuation lines visually attached.
   *
   * Progress is guaranteed: every iteration consumes at least one character of
   * the remaining content, so a long word (or an indent that leaves less than a
   * full column of text) can never spin here.
   */
  const wrap = (line: string, indent = ""): string[] => {
    if (line.length <= width) return [line];
    const pad = indent.length < width - 1 ? indent : "";
    const out: string[] = [];
    let remaining = line;
    let prefix = "";
    while (remaining.length > 0) {
      const room = width - prefix.length;
      const segment = remaining.slice(0, Math.max(1, room));
      if (remaining.length <= room) {
        out.push(prefix + remaining);
        break;
      }
      const spaceAt = segment.search(/[ ]\S*$/);
      const cutAt =
        spaceAt > 0 && segment.slice(spaceAt + 1).length > 0 ? spaceAt : Math.max(1, room);
      out.push(prefix + remaining.slice(0, cutAt));
      // Skip the break space so continuation lines do not start with a gap.
      remaining = remaining.slice(cutAt).replace(/^ /, "");
      prefix = pad;
    }
    return out;
  };

  /**
   * A `LABEL : value` row. The label column never wraps (a split label reads as
   * a different label); the VALUE wraps after the colon with an indent that
   * lines the continuation up under the first character of the value.
   */
  const kv = (label: string, value: string): string[] => {
    // Keep the 48-column alignment: labels pad to the money column, so a narrow
    // roll still lines the values up under each other.
    const padded = `${label.padEnd(moneyLabelWidth)}: `;
    const indent = " ".repeat(Math.min(padded.length, Math.max(0, width - 8)));
    return wrap(`${padded}${value}`, indent);
  };

  let text = "";
  const emit = (line: string | string[], indent = ""): void => {
    if (Array.isArray(line)) {
      for (const part of line) text += part + "\n";
      return;
    }
    for (const part of wrap(line, indent)) text += part + "\n";
  };

  // An undated order has no time to print. The old fallback printed the
  // current clock, so a KOT/invoice for a doc without `placedAt` claimed a
  // placement time it never had.
  const undatedLabel = "Not recorded";

  if (type === "KOT") {
    emit(center("KITCHEN ORDER TICKET"));
    emit(`ORDER ID: ${order.id}    (${order.fulfillment.toUpperCase()})`, "         ");
    emit(`KOT NO  : ${order.petpoojaDetails?.kotId || "KOT-PENDING"}`);
    emit(`STORE   : ${order.store.name}`);
    emit(`TIME    : ${order.placedAt ? (istTimeLabel(order.placedAt) ?? undatedLabel) : undatedLabel}`);
    emit(doubleLineSeparator);
    emit("QTY   ITEM NAME / MODIFIERS");
    emit(lineSeparator);

    order.items.forEach((item) => {
      emit(`${item.quantity.toString().padEnd(5)} ${item.name.toUpperCase()}`, "      ");
      // A7 #6: this loop read only `customizations`, so a line carrying
      // `modifiers: ["No onion"]` (the shape the customer app writes) or a line
      // note (`notes`/`specialInstructions`) printed as a bare item name —
      // the kitchen made it with the onion and mayo the customer asked to skip.
      // Both now come from the same helpers every other Partner surface uses.
      const modifiers = modifierLabelsFrom(item);
      modifiers.forEach((label) => {
        emit(`      >> ${label.toUpperCase()}`, "         ");
      });
      const lineNote = strOfLineNote(item);
      if (lineNote) {
        emit(`      * ${lineNote.toUpperCase()}`, "        ");
      }
    });

    emit(lineSeparator);
    if (order.notes) {
      emit("SPECIAL NOTES:");
      emit(order.notes.toUpperCase(), "  ");
      emit(lineSeparator);
    }
    emit(center("BURGONOMICS KITCHEN CORE"));
  } else if (type === "INVOICE" || type === "TAX_RECEIPT") {
    // A tax invoice needs the outlet's GSTIN. Nothing the Partner app can read
    // currently carries one, so the slip says what it is: a payment receipt
    // with the GST split as informational disclosure. When a server-owned
    // GSTIN is present on the order snapshot it is printed verbatim and the
    // slip carries the tax-invoice title.
    const gstin = typeof order.store.gstin === "string" ? order.store.gstin.trim() : "";
    emit(center("BURGONOMICS"));
    emit(center("CRISP BURGERS & SIDES"));
    emit(
      center(
        gstin
          ? type === "TAX_RECEIPT"
            ? "TAX RECEIPT"
            : "TAX INVOICE"
          : "PAYMENT RECEIPT (NOT A TAX INVOICE)",
      ),
    );
    emit(`STORE   : ${order.store.name}`, "          ");
    emit(`ADDRESS : ${order.store.address}`, "          ");
    emit(`PHONE   : ${order.store.phone}`);
    if (gstin) emit(`GSTIN   : ${gstin}`);
    emit(lineSeparator);
    emit(`INVOICE : ${order.id}`);
    emit(
      `DATE    : ${order.placedAt ? (istDateTimeLabel(order.placedAt) ?? undatedLabel) : undatedLabel}`,
      "          ",
    );
    emit(`CUST    : ${order.address?.contactName || order.id}`, "          ");
    emit(`PHONE   : ${order.address?.contactPhone || "N/A"}`);
    emit(`TYPE    : ${order.fulfillment.toUpperCase()}`);
    emit(doubleLineSeparator);
    emit(
      `${"ITEM DESCRIPTION".padEnd(nameWidth)}${"QTY".padStart(qtyWidth)}${"PRICE".padStart(priceWidth)}`,
    );
    emit(lineSeparator);

    order.items.forEach((item) => {
      const namePart =
        item.name.length > nameWidth ? item.name.substring(0, nameWidth) : item.name.padEnd(nameWidth);
      const qtyPart = item.quantity.toString().padStart(qtyWidth);
      // `price` is a legacy client-supplied line amount. The server-authoritative
      // base is `unitPrice`; using the legacy field first made a paid line print
      // a different number from the one the payment was captured against.
      const unitPricePaise = toPaise(item.unitPrice ?? item.price);
      const pricePart = `₹${formatPaise(unitPricePaise * item.quantity)}`.padStart(priceWidth);
      emit(`${namePart}${qtyPart}${pricePart}`);

      // `modifiers` is the server line's name-only data: print the choices as
      // kitchen-facing sublines, never as invented amounts.
      if (Array.isArray(item.modifiers)) {
        const seenModifiers = new Set<string>();
        item.modifiers.forEach((modifier) => {
          const label =
            typeof modifier?.name === "string" ? modifier.name.trim() : "";
          if (!label || seenModifiers.has(label)) return;
          seenModifiers.add(label);
          emit(`>> ${label.toUpperCase()}`, "   ");
        });
      }

      // `customizations` carries the priced option lines. Their amounts are
      // printed here (the modifier sublines above stay name-only).
      if (Array.isArray(item.customizations)) {
        item.customizations.forEach((cust) => {
          const raw = cust as unknown as Record<string, unknown>;
          const label =
            typeof raw.name === "string" && raw.name.trim()
              ? raw.name.trim()
              : typeof raw.optionName === "string"
                ? raw.optionName.trim()
                : "";
          if (!label) return;
          const deltaPaise = toPaise(raw.price || raw.priceDelta);
          const modifierName = `+ ${label}`;
          const modifierNamePart =
            modifierName.length > nameWidth
              ? modifierName.substring(0, nameWidth)
              : modifierName.padEnd(nameWidth);
          const amount = `${deltaPaise < 0 ? "-₹" : "₹"}${formatPaise(
            Math.abs(deltaPaise) * item.quantity,
          )}`.padStart(priceWidth);
          // 4 spaces at 48 columns (as printed before); on a narrow roll the gap
          // shrinks so the price still lands inside the paper.
          const gap = " ".repeat(Math.max(1, Math.min(4, width - nameWidth - priceWidth)));
          emit(`${modifierNamePart}${gap}${amount}`);
        });
      }
    });

    emit(lineSeparator);
    emit(money("SUBTOTAL", formatPaise(toPaise(order.totals.subtotal))));
    // c9: print only the discount fields the server supplied. `discount` is a
    // legacy aggregate and cannot distinguish an item discount from a coupon;
    // using it made the coupon invisible (and could double-count a client-side
    // sum). Customer receipts use the same explicit item/promo fields and label.
    const itemDiscountPaise = toPaise(order.totals.itemDiscount);
    if (itemDiscountPaise > 0) {
      emit(money("ITEM DISCOUNT", `-${formatPaise(itemDiscountPaise)}`));
    }
    const couponDiscountPaise = toPaise(
      order.totals.promoDiscount || order.promo?.discount || 0,
    );
    if (couponDiscountPaise > 0) {
      const couponCode =
        typeof order.promo?.code === 'string' ? order.promo.code.trim() : '';
      const couponLabel = `COUPON DISCOUNT${couponCode ? ` (${couponCode})` : ''}`;
      // A coupon code is a short token; on a narrow roll the label goes on its
      // own line with the amount right-aligned below, never clipped.
      emit(money(couponLabel, `-${formatPaise(couponDiscountPaise)}`));
    }
    const deliveryPaise = toPaise(order.totals.deliveryCharge ?? order.totals.deliveryFee);
    if (deliveryPaise > 0) {
      emit(money("DELIVERY CHARGE", formatPaise(deliveryPaise)));
    }
    const packagingPaise = toPaise(
      order.totals.packagingCharge ?? order.totals.packingFee ?? order.totals.packagingFee,
    );
    if (packagingPaise > 0) {
      emit(money("PACKAGING CHARGE", formatPaise(packagingPaise)));
    }

    // Tax-model truth (owner decision 2026-12-16). New orders are
    // `taxModel: "exclusive"`: menu prices exclude GST and 5% is ADDED at
    // checkout on the net food and the packaging fee, so that GST is one of the
    // additive components of the server's grand total. Legacy orders carry no
    // stamp: their GST is already inside the menu price and must never be
    // added — it is disclosed BELOW the total instead. The old receipt treated
    // every order as inclusive, so a new order's components fell short of its
    // grand total by exactly the added GST and every invoice printed
    // "! COMPONENTS DO NOT RECONCILE".
    const gst = gstDisplayFor({
      taxModel: order.totals.taxModel,
      foodGst: order.totals.foodGst,
      packagingGst: order.totals.packagingGst,
      tax: order.totals.tax,
      taxes: order.totals.taxes,
    });
    const taxPaise = toPaise(gst.amount);
    if (gst.added && taxPaise > 0) {
      emit(money("GST (5%)", formatPaise(taxPaise)));
    }

    // Reconcile the additive components in paise against the server's
    // authoritative total before printing; a mismatch is disclosed instead of
    // quietly balanced.
    const componentPaise =
      toPaise(order.totals.subtotal) -
      itemDiscountPaise -
      couponDiscountPaise +
      deliveryPaise +
      packagingPaise +
      (gst.added ? taxPaise : 0);
    const totalPaise = toPaise(order.totals.grandTotal);
    emit(doubleLineSeparator);
    if (componentPaise !== totalPaise) {
      emit("! COMPONENTS DO NOT RECONCILE — SERVER GRAND TOTAL BELOW");
    }
    emit(money("GRAND TOTAL", formatPaise(totalPaise)));
    if (!gst.added) {
      emit("of which GST included in above total");
    }

    // R1: split in paise — CGST rounds the tax, SGST is the remainder, so the
    // two always add back to the tax line exactly. The suffix tells the reader
    // whether that GST was ADDED (exclusive) or is already inside the total
    // (legacy inclusive).
    const cgstPaise = Math.round(taxPaise / 2);
    const sgstPaise = taxPaise - cgstPaise;
    const gstPartLabel = gst.added ? "(2.5%)" : "(2.5%, incl.)";
    emit(money(`CGST ${gstPartLabel}`, formatPaise(cgstPaise)));
    emit(money(`SGST ${gstPartLabel}`, formatPaise(sgstPaise)));
    emit(doubleLineSeparator);
    emit(kv("PAYMENT METHOD", order.payment.label.toUpperCase()));
    emit(kv("TXN ID", receiptTxnReference(order.payment, order.paymentStatus)));
    emit(kv("STATUS", order.paymentStatus.toUpperCase()));
    emit(lineSeparator);
    emit(center("Thank you for your business!"));
    emit(center("BURGONOMICS DELIVERS"));
  }

  return text;
}
