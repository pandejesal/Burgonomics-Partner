import { db } from "@/core/config/firebase";
import {
  collection,
  doc,
  getDoc,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  Timestamp,
} from "firebase/firestore";
import type { RichOrder } from "../pages/ordersData";
import type {
  AppliedPromo,
  CartLine,
  CartTotals,
  OrderAddressSnapshot,
  OrderPaymentInfo,
  OrderStoreSnapshot,
  PaymentDisplayStatus,
} from "@/features/orders/models";
import type { PaymentMethod } from "@/features/payments/models";
import type { Fulfillment } from "@/features/stores/models/Store";
import { useAuthStore } from "@/stores/authStore";
import {
  chunkOrderBranchIds,
  resolveOrderReadScope,
  type OrderReadScope,
} from "@/utils/branchScope";
import {
  normalizeOrderDoc,
  fetchAliasedStoreOrders,
  canReadAliasedStoreOrders,
  orderDocTimeMs,
  createKdsIngestionGate,
  resolveGatewayPaymentId,
} from "@/utils/orderContract";
import { OPEN_ORDER_PAGE_SIZE, pageWasCapped } from "@/utils/orderWindow";
import { startOfIstDay } from "@/utils/analyticsMath";
import type { Order as NormalizedOrder } from "@/types";
import { outletSelectionIds, deliveryStoreIdsForBranches } from "@/utils/storeBranchRegistry";
import { PAYMENT_METHOD_LABELS } from "@/utils/paymentMethodFilter";
import { logger } from "@/core/logging/logger";
import { orderStatusWriteErrorMessage } from "@/utils/orderErrors";
import type { QueryConstraint, QuerySnapshot } from "firebase/firestore";

/** A caller identity as the store exposes it (never a token fallback). */
type SessionUser = ReturnType<typeof useAuthStore.getState>["user"];

function orderSessionKey(user: SessionUser | null | undefined): string {
  const scoped = user?.role === "branch_owner" || user?.role === "branch_staff";
  return JSON.stringify([
    user?.id ?? null,
    user?.role ?? null,
    scoped && Array.isArray(user?.branchIds) ? [...user.branchIds].sort() : [],
  ]);
}

function orderScopeKey(scope: OrderReadScope): string {
  return JSON.stringify([scope.global, [...scope.branchIds].sort()]);
}

/**
 * Resolve the Control Room ORDERS read policy from the caller's authoritative
 * assignment. Orders-only: it narrows reads and never grants a write.
 *
 * - brand_owner / developer / support: brand-wide (`support` only through the
 *   new orders read grant). A selected outlet narrows the read.
 * - regional_manager: the ONLY authority is the server-confirmed
 *   `admins/{uid}` registry (`role` + non-empty `branchIds`). Session claims,
 *   token fallbacks, the local selection and city names grant nothing.
 * - branch_owner / branch_staff: the session assignment.
 *
 * The outlet selection is INTERSECTED with the assignment — it can narrow,
 * never add. (The old live constraint unioned the selection into the branch
 * scope, so a forged localStorage outlet widened a scoped read.)
 */
function resolveAdminOrderReadScope(
  user: SessionUser | null | undefined,
  selection: string | null,
  regionalRegistry: unknown,
): OrderReadScope {
  return resolveOrderReadScope(
    user?.role,
    Array.isArray(user?.branchIds) ? user.branchIds : [],
    selection,
    regionalRegistry,
  );
}

/** A scope authorises at least one branch, or the whole brand. */
function scopeIsAuthorised(scope: OrderReadScope): boolean {
  return scope.global || scope.branchIds.length > 0;
}

/**
 * The authoritative regional registry. A cache-served snapshot cannot prove a
 * CURRENT assignment, so it resolves to `null` (a denial) exactly like a
 * missing document; a read error propagates so the board shows its error state
 * instead of a phantom-empty list.
 */
async function readRegionalRegistry(uid: string): Promise<unknown> {
  const snapshot = await getDoc(doc(db, "admins", uid));
  if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites || !snapshot.exists()) return null;
  return snapshot.data();
}

/**
 * Keep only rows this scope actually owns. A chunk listener or the alias read
 * can deliver a row outside the authorised set (a revocation racing a page);
 * a branchless Delivery row is reachable only through a brand reader's
 * store-selected alias read.
 *
 * The selection is matched through its resolved identity (`outletSelectionIds`):
 * a row keyed by the Delivery storefront and the same outlet's Partner branch
 * are one outlet, so selecting either id must keep both sides of the link.
 */
function rowBelongsToScope(
  data: Record<string, any>,
  scope: OrderReadScope,
  selection: string | null,
): boolean {
  if (scope.global && !selection) return true;
  const branchId = typeof data.branchId === "string" ? data.branchId : null;
  if (branchId && scope.branchIds.includes(branchId)) return true;
  const storeId =
    typeof data.store?.id === "string"
      ? data.store.id
      : typeof data.storeId === "string"
        ? data.storeId
        : null;
  if (selection && storeId && outletSelectionIds(selection).includes(storeId)) return true;
  return false;
}

/**
 * Branch ids to page directly for a selection. A selected Delivery storefront
 * id is not a branch, so its Partner branch must be paged too or the branch's
 * own orders disappear from the view. Only a brand-wide reader may add the
 * mapped branch; a scoped reader keeps exactly its assigned set (the selection
 * was already intersected, never widened).
 */
function directQueryBranchIds(scope: OrderReadScope, selection: string | null): string[] {
  if (!selection || !scope.global) return scope.branchIds;
  return [...new Set([...scope.branchIds, ...outletSelectionIds(selection)])];
}

/** Newest-first merge of every page read for this scope. */
function sortMergedDocs(
  merged: Map<string, Record<string, any>>,
): Array<{ id: string; data: Record<string, any> }> {
  return [...merged.entries()]
    .map(([id, data]) => ({ id, data }))
    .sort((a, b) => orderDocTimeMs(b.data) - orderDocTimeMs(a.data));
}

/**
 * Ascending placement key for the live board (oldest work first). An order
 * whose doc carries no timestamp has no placement time: it sorts LAST rather
 * than as epoch 0, which would put it ahead of every real ticket.
 */
function placedAtAscMs(order: RichOrder): number {
  const ms = orderDocTimeMs({ placedAt: order.placedAt });
  return ms > 0 ? ms : Number.POSITIVE_INFINITY;
}

/**
 * Full-refund words the settlement/analytics writers stamp on docs
 * (FULL_REFUND_STATUSES in settlementMath/analyticsMath). The board used to
 * match only the exact top-level "refunded", so a "fully_refunded" (or
 * cased/padded/nested) doc rendered Completed + Paid. Partial refunds are
 * deliberately absent — that money is still partly earned.
 */
const FULL_REFUND_STATUSES: ReadonlySet<string> = new Set([
  "refunded",
  "full_refund",
  "fully_refunded",
  "refund_completed",
]);

function isFullyRefunded(raw: Record<string, any>): boolean {
  const payment =
    raw.payment && typeof raw.payment === "object" ? (raw.payment as Record<string, any>) : null;
  return [raw.refundStatus, payment?.refundStatus].some((value) =>
    FULL_REFUND_STATUSES.has(String(value ?? "").trim().toLowerCase()),
  );
}

/** Partner status → admin board status. */
function toRichStatus(o: NormalizedOrder, raw: Record<string, any>): RichOrder["orderStatus"] {
  if (isFullyRefunded(raw)) return "Refunded";
  switch (o.status) {
    case "pending":
      return "New";
    case "accepted":
      return "Accepted";
    case "preparing":
      return "Preparing";
    case "ready":
      return "Ready";
    case "out_for_delivery":
      return "Out for Delivery";
    case "delivered":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    default:
      // Fail CLOSED. 'quarantine' (unknown code / corrupt shape — normalizeOrderDoc
      // already refused to map it) and any status a future writer invents must
      // never land in an actionable bucket: the old fall-through returned "New",
      // which lit up the kitchen board with corrupt docs as fresh work. No order
      // id in the log — the codebase treats full ids as PII; the raw status value
      // is the actionable part of this warning.
      console.warn("adminOrdersService.toRichStatus: unrecognized status quarantined", {
        rawStatus: raw.status ?? null,
        normalizedStatus: o.status,
      });
      return "Needs Review";
  }
}

/**
 * Raw payment state → the one display bucket both `payment.status` (invoice /
 * receipt) and `paymentStatus` (board chip) read, so the two can never drift.
 * Refund lives only on the raw doc — normalizeOrderDoc does not carry it.
 */
function toPaymentDisplayStatus(o: NormalizedOrder, raw: Record<string, any>): PaymentDisplayStatus {
  if (isFullyRefunded(raw)) return "refunded";
  switch (o.paymentStatus) {
    case "completed":
      return "paid";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

/** Display bucket → board chip. Store-pending settlements are not "Paid". */
const RICH_PAYMENT_STATUS: Record<PaymentDisplayStatus, RichOrder["paymentStatus"]> = {
  paid: "Paid",
  pending: "Pending",
  failed: "Failed",
  refunded: "Refunded",
  PAY_AT_STORE: "Pending",
  CASH_PENDING: "Pending",
};

const PAYMENT_METHODS: readonly PaymentMethod[] = [
  "online",
  "cash",
  "upi",
  "card",
  "netbanking",
  "wallet",
];

/**
 * Doc payment method → board enum. `razorpay` is a gateway, not an instrument,
 * so it buckets under "online" (the board's payment filter groups it there).
 * An absent/unknown method stays "unknown" — the contract's silent "razorpay"
 * default would otherwise claim a gateway the doc never named.
 */
function toPaymentMethod(rawMethod: unknown): OrderPaymentInfo["method"] {
  const v = strOf(rawMethod).toLowerCase();
  if (v === "cod") return "cod";
  if (v === "razorpay") return "online";
  if (v && (PAYMENT_METHODS as readonly string[]).includes(v)) return v as PaymentMethod;
  return "unknown";
}

/** Normalized money state + raw doc → the full `payment` block. */
function toPaymentInfo(o: NormalizedOrder, raw: Record<string, any>): OrderPaymentInfo {
  const src = (raw.payment ?? {}) as Record<string, any>;
  const method = toPaymentMethod(strOf(src.method) || raw.paymentMethod);
  const transactionId = resolveGatewayPaymentId(raw);
  const paidAtRaw = src.paidAt ?? raw.paidAt;
  const paidAt = paidAtRaw ? isoTime(paidAtRaw, "") : "";
  return {
    method,
    // A doc-provided label (e.g. "UPI · GooglePay") wins; otherwise the method
    // name — never "" (the receipt upper-cases and prints this verbatim).
    label: strOf(src.label) || strOf(raw.paymentLabel) || PAYMENT_METHOD_LABELS[method],
    status: toPaymentDisplayStatus(o, raw),
    ...(transactionId ? { transactionId } : {}),
    ...(paidAt ? { paidAt } : {}),
  };
}

function toRichPetpooja(raw: Record<string, any>): RichOrder["petpoojaStatus"] {
  const v = raw.petpoojaSyncStatus ?? raw.petpoojaStatus;
  // Ambiguous KOT (P1-K): the push may be at the POS or the POS accepted it
  // without an id. It must not read as "Pending" — that state means "not
  // pushed yet", while this one needs a human at the printer.
  if (
    v === "accepted_unconfirmed" ||
    v === "reconciliation_required" ||
    raw.petpoojaAmbiguousProcessing === true ||
    raw.petpoojaAcceptedUnrecorded === true ||
    (raw.petpoojaAcceptedNoId === true && !raw.petpoojaOrderId)
  ) {
    return "Unconfirmed";
  }
  if (v === "synced") return "Synced";
  // Dead-lettered KOT (`failed` + `kotSyncFailed`): reads "Failed", never the
  // plain re-pushable "Pending" — only resolveKot retry/confirm can settle it.
  if (v === "failed" || (raw.kotSyncFailed === true && raw.petpoojaStatus === "failed")) {
    return "Failed";
  }
  if (v === "not_applicable") return "Bypassed";
  return "Pending";
}

function isoTime(v: unknown, fallback: string): string {
  try {
    if (v && typeof (v as any).toMillis === "function") return new Date((v as any).toMillis()).toISOString();
    if (v && typeof (v as any).toDate === "function") return (v as any).toDate().toISOString();
    if (typeof v === "string" && v) return new Date(v).toISOString();
    if (typeof v === "number" && Number.isFinite(v)) return new Date(v).toISOString();
  } catch {
    /* fall through to fallback */
  }
  return fallback;
}

function numOf(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function strOf(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

const FULFILLMENTS: readonly Fulfillment[] = ["delivery", "takeaway", "dinein"];

/**
 * `orderType` (contract) → `fulfillment` (board). A value the contract never
 * validated falls back to the contract's own default instead of leaking a raw
 * string into the fulfillment chips/filters.
 */
function toFulfillment(o: NormalizedOrder): Fulfillment {
  return (FULFILLMENTS as readonly string[]).includes(o.orderType) ? o.orderType : "delivery";
}

/**
 * Display code for the UI/receipt. Doc field when the writer provided one,
 * otherwise the id-derived fallback the rest of the app uses (OrderDetailPage).
 */
function toShortCode(raw: Record<string, any>, id: string): string {
  return strOf(raw.shortCode) || strOf(raw.orderNumber) || id.slice(-6).toUpperCase();
}

/**
 * Money totals. Delivery writes `totals.*`, Partner writes flat
 * `subtotal/tax/deliveryFee/total`; normalizeOrderDoc already unified both into
 * `o`, so the raw doc wins where it exists and `o` is the cross-shape fallback.
 * Nothing is invented: a doc that omitted a value yields 0, never a derived sum.
 *
 * The server's tax-model stamp and its GST split are carried through verbatim
 * (owner decision 2026-12-16): new orders are `taxModel: "exclusive"` with the
 * 5% GST ADDED on food + packaging, legacy docs have no stamp and stay
 * GST-inclusive. Without them the invoice drawers labelled an added tax as
 * "included" and could not reconcile a new order at all.
 */
function toTotals(o: NormalizedOrder, raw: Record<string, any>): CartTotals {
  const src = (raw.totals ?? {}) as Record<string, any>;
  // `pricing` and `totals` are the same server object, but a partial rewrite of
  // one of them must not erase the tax truth the other still carries.
  const pricing = (raw.pricing ?? {}) as Record<string, any>;
  const subtotal = numOf(src.subtotal ?? raw.subtotal, o.subtotal);
  const taxes = numOf(src.taxes ?? src.tax ?? raw.tax, o.tax);
  const deliveryFee = numOf(src.deliveryFee ?? raw.deliveryFee, o.deliveryFee);
  // A server-resolved packaging fee may be written ONLY as `packagingFee`
  // (branch pricing snapshot); reading packingFee/packagingCharge alone dropped
  // the charge the customer actually paid from the drawer and the receipt.
  const packingFee = numOf(
    src.packingFee ?? src.packagingCharge ?? src.packagingFee,
    o.packagingFee ?? 0,
  );
  const itemDiscount = numOf(src.itemDiscount, 0);
  const promoDiscount = numOf(src.promoDiscount, 0);
  const packagingFee = numOf(
    src.packagingFee ?? pricing.packagingFee,
    o.packagingFee ?? packingFee,
  );
  const taxModelRaw = src.taxModel ?? pricing.taxModel ?? o.taxModel;
  const taxModel: CartTotals["taxModel"] =
    taxModelRaw === "exclusive"
      ? "exclusive"
      : taxModelRaw === "inclusive"
        ? "inclusive"
        : undefined;
  // Only exclusive orders carry an added split. The engine writes both halves;
  // a doc missing one still has the authoritative GST total, so the food share
  // falls back to `taxes - packagingGst` rather than to a fabricated number.
  const packagingGst = numOf(
    src.packagingGst ?? pricing.packagingGst,
    o.packagingGst ?? 0,
  );
  const foodGst = numOf(
    src.foodGst ?? pricing.foodGst,
    o.foodGst ?? Math.max(0, taxes - packagingGst),
  );
  return {
    subtotal,
    itemDiscount,
    promoDiscount,
    taxes,
    deliveryFee,
    packingFee,
    grandTotal: numOf(src.grandTotal ?? raw.total, o.total),
    currency: "INR",
    deliveryCharge: numOf(src.deliveryCharge, deliveryFee),
    packagingCharge: numOf(src.packagingCharge, packingFee),
    tax: taxes,
    packagingFee,
    ...(taxModel === "exclusive"
      ? { taxModel, foodGst, packagingGst }
      : taxModel === "inclusive"
        ? { taxModel }
        : {}),
    // The drawer + receipt read `discount`; mirror the component discounts so a
    // Delivery doc (promoDiscount only) still shows its deduction.
    discount: numOf(src.discount ?? raw.discount, itemDiscount + promoDiscount),
  };
}

/**
 * Server promo snapshot for receipts. Validate each field and copy it as-is;
 * never derive a discount from totals or invent a code. A malformed/partial
 * promo is omitted rather than printed as money.
 */
function toAppliedPromo(raw: Record<string, any>): AppliedPromo | null {
  const src = raw.promo;
  if (!src || typeof src !== "object" || Array.isArray(src)) return null;
  const code = strOf(src.code).trim();
  const discount = numOf(src.discount, Number.NaN);
  if (!code || !Number.isFinite(discount) || discount <= 0) return null;
  return {
    code,
    discount,
    ...(strOf(src.offerId) ? { offerId: strOf(src.offerId) } : {}),
    ...(strOf(src.description) ? { description: strOf(src.description) } : {}),
    ...(strOf(src.savingsLabel) ? { savingsLabel: strOf(src.savingsLabel) } : {}),
    ...(strOf(src.type) ? { type: strOf(src.type) } : {}),
  };
}

/**
 * Delivery address snapshot — every required key is a string, defaulted to ""
 * (never undefined): the drawer renders this block for delivery orders and the
 * history table walks `address.contactName` as a nested path.
 * Partner docs nest the same data at `deliveryAddress.full`.
 */
function toAddressSnapshot(raw: Record<string, any>): OrderAddressSnapshot {
  const src = (raw.address && typeof raw.address === "object" ? raw.address : {}) as Record<string, any>;
  const alt = (
    raw.deliveryAddress && typeof raw.deliveryAddress === "object" ? raw.deliveryAddress : {}
  ) as Record<string, any>;
  const line2 = strOf(src.line2);
  const landmark = strOf(src.landmark);
  return {
    label: strOf(src.label) || strOf(alt.label),
    contactName: strOf(src.contactName) || strOf(src.name) || strOf(raw.customerName),
    contactPhone: strOf(src.contactPhone) || strOf(src.phone) || strOf(raw.customerPhone),
    line1: strOf(src.line1) || strOf(src.full) || strOf(alt.full) || strOf(alt.line1),
    ...(line2 ? { line2 } : {}),
    ...(landmark ? { landmark } : {}),
    city: strOf(src.city) || strOf(alt.city) || strOf(raw.city),
    state: strOf(src.state) || strOf(alt.state),
    pincode: strOf(src.pincode) || strOf(alt.pincode),
  };
}

/** Store snapshot at placement time — all required keys present as strings. */
function toStoreSnapshot(
  raw: Record<string, any>,
  o: NormalizedOrder,
  storeId: string,
): OrderStoreSnapshot {
  const src = (raw.store && typeof raw.store === "object" ? raw.store : {}) as Record<string, any>;
  const gstin = strOf(src.gstin) || strOf(raw.gstin);
  return {
    id: storeId,
    // Priority the old code had: nested store name → branch name → the id.
    name: strOf(src.name) || strOf(raw.branchName) || strOf(o.branchName) || storeId,
    address: strOf(src.address) || strOf(src.addressLine1) || strOf(raw.branchAddress),
    area: strOf(src.area),
    city: strOf(src.city) || strOf(raw.city) || strOf(o.city),
    phone: strOf(src.phone),
    // Only a value the document actually carries; the receipt prints a
    // payment-receipt title when this is absent instead of a fake GSTIN.
    ...(gstin ? { gstin } : {}),
  };
}

/**
 * Raw cart line → CartLine. Mapped from the raw doc rather than the normalized
 * OrderItem[] because normalizeItems drops lineId/productId/customizations the
 * KOT receipt prints. A non-array (quarantined) item list stays empty.
 */
function toCartLines(rawItems: unknown, storeId: string): CartLine[] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.map((it: any, idx: number) => {
    const unitPrice = numOf(it?.unitPrice ?? it?.price, 0);
    const lineId = strOf(it?.lineId) || strOf(it?.itemId) || strOf(it?.productId) || `item_${idx}`;
    const notes = strOf(it?.notes) || strOf(it?.specialInstructions);
    const customizations = Array.isArray(it?.customizations) ? it.customizations : [];
    return {
      lineId,
      id: strOf(it?.id) || lineId,
      productId: strOf(it?.productId) || strOf(it?.itemId) || lineId,
      storeId: strOf(it?.storeId) || storeId,
      name: strOf(it?.name, "Item"),
      unitPrice,
      price: unitPrice,
      quantity: numOf(it?.quantity, 1),
      modifiers: [],
      ...(customizations.length > 0 ? { customizations } : {}),
      ...(notes ? { notes } : {}),
      availability: it?.availability === "unavailable" ? "unavailable" : "available",
    };
  });
}

/** POS sync details — only carried when the doc actually has them. */
function toPetpoojaDetails(raw: Record<string, any>): RichOrder["petpoojaDetails"] {
  const src = (raw.petpoojaDetails ?? {}) as Record<string, any>;
  const kotId = strOf(src.kotId ?? raw.kotId);
  const posOrderId = strOf(src.posOrderId ?? raw.petpoojaOrderId);
  const syncError = strOf(src.syncError);
  const lastAttemptAtRaw = src.lastAttemptAt ?? src.syncedAt;
  if (!kotId && !posOrderId && !syncError && !lastAttemptAtRaw) return undefined;
  return {
    ...(kotId ? { kotId } : {}),
    ...(posOrderId ? { posOrderId } : {}),
    ...(syncError ? { syncError } : {}),
    ...(lastAttemptAtRaw ? { lastAttemptAt: isoTime(lastAttemptAtRaw, "") } : {}),
  };
}

/** Rider assignment — Porter/partner docs carry it flat, others nested. */
function toDeliveryPartner(raw: Record<string, any>): RichOrder["deliveryPartner"] {
  const src = (
    raw.deliveryPartner && typeof raw.deliveryPartner === "object" ? raw.deliveryPartner : {}
  ) as Record<string, any>;
  const name = strOf(src.name) || strOf(raw.riderName);
  const phone = strOf(src.phone) || strOf(raw.riderPhone);
  const vehicleNumber = strOf(src.vehicleNumber) || strOf(raw.riderVehicleNumber);
  if (!name && !phone && !vehicleNumber) return undefined;
  return {
    ...(name ? { name } : {}),
    ...(phone ? { phone } : {}),
    ...(vehicleNumber ? { vehicleNumber } : {}),
  };
}

/**
 * Courier/dispatch facts the OMS action guards need. `RichOrder` models the
 * board's display facts; these server-written fields decide whether a
 * cancellation would orphan a live booking, whether an out-for-delivery
 * advance actually has a rider, and whether a handover needs the OTP flow.
 * They ride on the same rows without widening the display contract.
 */
export interface OrderDispatchEvidence {
  deliveryStatus?: string;
  dispatchStatus?: string;
  dispatchProvider?: string;
  dispatchOrderId?: string;
  porterOrderId?: string;
  borzoOrderId?: string;
  shadowfaxOrderId?: string;
  needsRebook?: boolean;
  dispatchPendingCancel?: unknown;
  hasLiveCourierBooking?: boolean;
}

/** A board row as it is actually returned: the display model plus courier evidence. */
export type RichOrderWithDispatchEvidence = RichOrder & OrderDispatchEvidence;

/**
 * Normalized contract order → admin RichOrder.
 *
 * Every required field of the contract is mapped explicitly from the doc (or a
 * shape-correct empty default) — never `undefined`, never a fabricated money
 * value — and there is deliberately no cast at the end, so TypeScript rejects
 * the mapping the moment the contract grows a field. The old
 * `as unknown as RichOrder` hid a half-built object that crashed the drawer
 * on `order.totals.grandTotal.toFixed(2)`.
 */
/**
 * Exported for the KOT-state contract test: the mapping is the thing under
 * test, and going through the live service would need Firestore.
 */
export const toRichOrderForTest: (
  id: string,
  raw: Record<string, any>,
) => RichOrderWithDispatchEvidence = toRichOrder;

function toRichOrder(id: string, raw: Record<string, any>): RichOrder {
  const o = normalizeOrderDoc(id, raw);
  // Timestamps are carried only when the doc has them. Delivery docs may lack
  // createdAt; the old `new Date().toISOString()` fallback invented "now", so
  // an undated ticket read 0m old, escaped the late detector and printed a
  // fresh time on its KOT. Absence stays absence (empty -> omitted below).
  const createdAt = isoTime(raw.createdAt ?? raw.placedAt, "");
  const placedAt = isoTime(raw.placedAt ?? raw.createdAt, createdAt);
  const storeId =
    typeof raw.store?.id === "string" && raw.store.id
      ? raw.store.id
      : typeof raw.storeId === "string" && raw.storeId
        ? raw.storeId
        : o.branchId;
  const payment = toPaymentInfo(o, raw);
  const petpoojaDetails = toPetpoojaDetails(raw);
  const deliveryPartner = toDeliveryPartner(raw);
  const notes = strOf(raw.notes) || strOf(raw.specialInstructions);
  const fulfillmentInstructions = strOf(raw.fulfillmentInstructions);
  const tableNumber = strOf(raw.tableNumber) || strOf(o.tableNumber);
  const kitchenNotes = strOf(raw.kitchenNotes);
  const customerEmail = strOf(raw.customerEmail);
  // Refund truth for the board's refund action. Without it the action could
  // only send `totals.grandTotal`, which the server refuses on a partially
  // refunded order (REFUND_EXCEEDS_REMAINING). Read the same fields
  // refundValidation/razorpay.service use: the status word, the cumulative
  // refunded paise (nested or top-level) and the latest amount.
  const rawPaymentBlock = (
    raw.payment && typeof raw.payment === "object" && !Array.isArray(raw.payment) ? raw.payment : {}
  ) as Record<string, any>;
  const refundStatus =
    strOf(o.refundStatus) || strOf(raw.refundStatus) || strOf(rawPaymentBlock.refundStatus);
  const refundedTotalPaiseRaw = o.refundedTotalPaise ?? raw.refundedTotalPaise ?? rawPaymentBlock.refundedTotalPaise;
  const refundedTotalPaise =
    typeof refundedTotalPaiseRaw === "number" && Number.isFinite(refundedTotalPaiseRaw) && refundedTotalPaiseRaw > 0
      ? refundedTotalPaiseRaw
      : undefined;
  const refundAmount =
    typeof o.refundAmount === "number" && Number.isFinite(o.refundAmount) ? o.refundAmount : undefined;
  // Timestamps are carried only when the doc has them — an invalid raw value
  // must not silently become "now".
  const estimatedAtRaw = raw.estimatedAt ?? raw.eta;
  const completedAtRaw = raw.completedAt ?? raw.deliveredAt ?? raw.cancelledAt;
  const estimatedAt = estimatedAtRaw ? isoTime(estimatedAtRaw, "") : "";
  const completedAt = completedAtRaw ? isoTime(completedAtRaw, "") : "";

  const rich: RichOrder = {
    id,
    shortCode: toShortCode(raw, id),
    fulfillment: toFulfillment(o),
    store: toStoreSnapshot(raw, o, storeId),
    address: toAddressSnapshot(raw),
    items: toCartLines(raw.items, storeId),
    totals: toTotals(o, raw),
    promo: toAppliedPromo(raw),
    payment,
    ...(placedAt ? { placedAt } : {}),
    orderStatus: toRichStatus(o, raw),
    paymentStatus: RICH_PAYMENT_STATUS[payment.status],
    petpoojaStatus: toRichPetpooja(raw),
    // Ambiguous KOT marker for the drawer prompt: the raw state is the server's
    // and is not part of the display model, so carry the decision derived from
    // the same fields the server's `resolvable` predicate reads.
    petpoojaKotUnconfirmed:
      toRichPetpooja(raw) === "Unconfirmed" && !raw.petpoojaResolution && raw.kotPrinted !== true,
    // Dead-lettered KOT: drives the same resolver prompt (retry-or-print) in
    // the drawer, labelled as the failed ticket it is.
    petpoojaKotFailed:
      raw.kotSyncFailed === true &&
      (raw.petpoojaStatus === "failed" || raw.petpoojaSyncStatus === "failed") &&
      !raw.petpoojaOrderId &&
      raw.kotPrinted !== true,
    timeline: Array.isArray(raw.timeline)
      ? raw.timeline.map((t: any) => ({
          title: String(t?.title ?? ""),
          // Absence stays absence: the drawer renders "not recorded" instead
          // of borrowing the order's createdAt and presenting it as the event.
          timestamp: isoTime(t?.timestamp, ""),
          actor: String(t?.actor ?? t?.actorName ?? ""),
          description: String(t?.description ?? t?.message ?? ""),
        }))
      : [],
    ...(notes ? { notes } : {}),
    ...(fulfillmentInstructions ? { fulfillmentInstructions } : {}),
    ...(tableNumber ? { tableNumber } : {}),
    ...(kitchenNotes ? { kitchenNotes } : {}),
    ...(customerEmail ? { customerEmail } : {}),
    // Walk-in identity for the accept-confirm KOT label: the same fields the
    // server predicate reads. Absent on a normal customer order.
    ...(o.customerId ? { customerId: o.customerId } : {}),
    ...(strOf(raw.userId) ? { userId: strOf(raw.userId) } : {}),
    ...(strOf(raw.walkInActorUid) ? { walkInActorUid: strOf(raw.walkInActorUid) } : {}),
    ...(estimatedAt ? { estimatedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(refundStatus ? { refundStatus } : {}),
    ...(refundedTotalPaise ? { refundedTotalPaise } : {}),
    ...(refundAmount !== undefined ? { refundAmount } : {}),
    ...(petpoojaDetails ? { petpoojaDetails } : {}),
    ...(deliveryPartner ? { deliveryPartner } : {}),
  };
  // Courier/dispatch evidence the action guards read (see OrderDispatchEvidence).
  // Absent fields stay absent: a missing booking id must never become "".
  const dispatchEvidence: OrderDispatchEvidence = {
    ...(o.deliveryStatus ? { deliveryStatus: String(o.deliveryStatus) } : {}),
    ...(o.dispatchStatus ? { dispatchStatus: String(o.dispatchStatus) } : {}),
    ...(o.dispatchProvider ? { dispatchProvider: String(o.dispatchProvider) } : {}),
    ...(o.dispatchOrderId ? { dispatchOrderId: String(o.dispatchOrderId) } : {}),
    ...(o.porterOrderId ? { porterOrderId: String(o.porterOrderId) } : {}),
    ...(o.borzoOrderId ? { borzoOrderId: String(o.borzoOrderId) } : {}),
    ...(o.shadowfaxOrderId ? { shadowfaxOrderId: String(o.shadowfaxOrderId) } : {}),
    ...(o.needsRebook === true ? { needsRebook: true } : {}),
    ...(o.dispatchPendingCancel ? { dispatchPendingCancel: o.dispatchPendingCancel } : {}),
    ...(typeof o.hasLiveCourierBooking === 'boolean'
      ? { hasLiveCourierBooking: o.hasLiveCourierBooking }
      : {}),
  };
  return Object.assign(rich, dispatchEvidence);
}

/**
 * Bounded scoped order fetch shared by live + history: one `branchId in` page
 * per chunk of the authorised set (never a global fallback) plus the
 * Delivery-aliased store merge (same contract as the KDS makeline). No composite
 * indexes (single-field `in` + client-side sort/filter).
 *
 * A7 #2: the page is `OPEN_ORDER_PAGE_SIZE`, not 100 — the history table was
 * reading the newest 100 docs of a branch and then filtering to its status
 * bucket, so an older completed ticket vanished as soon as a branch passed 100
 * docs in a day. A page this size holds a full trading day for an outlet; the
 * live board additionally DISCLOSES its bound on screen (see
 * `listenLiveOrders` / `AdminOrdersPage`), because a board that silently drops
 * an open ticket is the failure that matters for a kitchen.
 */
async function fetchScopedOrders(
  scope: OrderReadScope,
  selection: string | null,
  readRole: string | null,
): Promise<{ docs: Array<{ id: string; data: Record<string, any> }>; truncated: boolean }> {
  const merged = new Map<string, Record<string, any>>();
  // A full page means the window may have dropped older docs. It travels with
  // the rows so a history table can disclose a partial set instead of calling
  // the slice "all orders".
  let truncated = false;

  if (scope.global && scope.branchIds.length === 0) {
    // Both order schemas need an ordered page: Delivery docs can lack createdAt.
    const pages = await Promise.all(["createdAt", "placedAt"].map((field) =>
      getDocs(query(collection(db, "orders"), orderBy(field, "desc"), limit(OPEN_ORDER_PAGE_SIZE)))
    ));
    for (const [index, snap] of pages.entries()) {
      if (pageWasCapped(snap.size)) truncated = true;
      snap.forEach((d) => {
        const data = d.data() as Record<string, any>;
        if (index === 0 || data.createdAt === undefined) merged.set(d.id, data);
      });
    }
    return { docs: sortMergedDocs(merged), truncated };
  }

  for (const chunk of chunkOrderBranchIds(directQueryBranchIds(scope, selection))) {
    const snap = await getDocs(
      query(collection(db, "orders"), where("branchId", "in", chunk), orderBy("createdAt", "desc"), limit(OPEN_ORDER_PAGE_SIZE))
    );
    if (pageWasCapped(snap.size)) truncated = true;
    snap.forEach((d) => merged.set(d.id, d.data() as Record<string, any>));
  }

  // Delivery-shaped docs carry store.id, not branchId. The helper refuses the
  // store.id-only query for any role that cannot prove brand-wide access, so a
  // regional operator issues no such read (no branchId-less regional alias).
  // The selection is resolved to its full identity (storefront, mapped branch,
  // linked delivery ids) so either side of a verified link reads the same set.
  const aliasScope = selection ? outletSelectionIds(selection) : [...scope.branchIds];
  // Bounded exactly like the direct pages above: the alias read rides the same
  // page contract, so it must not pull a store's whole Delivery history.
  const aliasedRows = await fetchAliasedStoreOrders(db, aliasScope, {
    role: readRole,
    limit: OPEN_ORDER_PAGE_SIZE,
  });
  if (pageWasCapped(aliasedRows.length)) truncated = true;
  for (const aliased of aliasedRows) {
    if (!merged.has(aliased.id)) merged.set(aliased.id, aliased.data);
  }

  return {
    docs: sortMergedDocs(merged).filter(({ data }) => rowBelongsToScope(data, scope, selection)),
    truncated,
  };
}

const LIVE_STATUSES: ReadonlySet<RichOrder["orderStatus"]> = new Set([
  "New",
  "Accepted",
  "Preparing",
  "Ready",
  "Out for Delivery",
]);

const HISTORY_STATUSES: ReadonlySet<RichOrder["orderStatus"]> = new Set([
  "Completed",
  "Cancelled",
  "Refunded",
  // Quarantined docs stay OUT of the live kitchen board but remain visible in
  // the history/audit table — hiding corrupt docs entirely would be a silent
  // data-loss fail-open of its own.
  "Needs Review",
]);

/**
 * The caller's authoritative read scope resolved to NO readable outlet (a
 * regional registry that is missing/revoked, or an empty assignment). This is
 * an unreadable/denied state, never an empty board: callers must render it as a
 * notice with Retry, not as a quiet shift with zero rows and ₹0.
 */
export const ORDER_SCOPE_DENIED_MESSAGE =
  "Order access could not be verified for this account — no outlet is assigned (or the regional assignment was revoked). Retry, or ask an administrator to restore an outlet assignment.";

/**
 * One bounded history page. `rows` is the newest slice; `truncated` means an
 * older terminal order exists outside it (the status filter filled the
 * caller's limit, or an outlet's feed page hit `OPEN_ORDER_PAGE_SIZE`). The
 * table and its CSV export must disclose a truncated window instead of
 * presenting the slice as every order. `scopeDenied` says the read never had
 * an authorised outlet to ask about: render a denied notice, not an empty table.
 */
export interface OrderHistoryWindow {
  rows: RichOrder[];
  truncated: boolean;
  scopeDenied?: boolean;
}

/**
 * Today's completed work, as the OMS KPI cards must report it.
 *
 * "Today" is the PLACED day (`createdAt >= 00:00 IST`, plus the ordered
 * `placedAt` schema for Delivery docs that carry no `createdAt`): a ticket
 * placed before midnight and completed after it is not in this window, so the
 * cards say "Placed Today" rather than claiming every completion of the day.
 */
export interface TodayCompletedStats {
  /** Orders placed today (IST) that are COMPLETED. */
  completedCount: number;
  /** Sum of `grandTotal` over those completions whose payment is Paid. */
  paidRevenue: number;
  /** True when the day window filled its page: older today rows may be missing. */
  truncated: boolean;
  /**
   * True when this role cannot issue the Delivery alias read and the RESOLVED
   * scope holds a verified Delivery link, so Delivery tickets are missing from
   * these figures. Absent means false: the caption must never infer it from
   * session claims, which lag the registry after a revocation/grant.
   */
  deliveryAliasExcluded?: boolean;
  /**
   * True when the resolved scope is DENIED/unreadable (see
   * ORDER_SCOPE_DENIED_MESSAGE). The zeroes above are then "no figure", not a
   * quiet day: the cards must not present them as a confident 0/₹0.
   */
  scopeDenied?: boolean;
}

type StatsOrderShape = {
  orderStatus: RichOrder["orderStatus"];
  paymentStatus: RichOrder["paymentStatus"];
  totals: { grandTotal: number };
};

/**
 * W4-R3-F2: the KPI cards' arithmetic, kept pure so it can be proven without
 * Firestore.
 *
 * The defect: both cards were computed from the LIVE board rows, which the
 * service filters to `LIVE_STATUSES` — so a "Completed today" count of a live
 * feed is structurally zero, and the revenue card always read ₹0. A completed
 * ticket also leaves the live board, so the number could not recover.
 *
 * Completed = canonical Completed (a refunded/cancelled row is not completed
 * work). Revenue = the same money the old card claimed: Completed AND Paid.
 */
export function summarizeTodayCompleted(
  rows: ReadonlyArray<StatsOrderShape>,
): { completedCount: number; paidRevenue: number } {
  let completedCount = 0;
  let paidRevenue = 0;
  for (const order of rows) {
    if (!order || order.orderStatus !== "Completed") continue;
    completedCount += 1;
    if (order.paymentStatus !== "Paid") continue;
    const total = Number(order.totals?.grandTotal);
    if (Number.isFinite(total)) paidRevenue += total;
  }
  return { completedCount, paidRevenue };
}

export const adminOrdersService = {
  /**
   * Listen for live incoming orders (normalized contract — the old
   * collectionGroup query on phantom `store.id`/`orderStatus` fields could
   * never match real docs, so this board was permanently empty).
   * An outlet selection only narrows the caller's orders-only read scope.
   *
   * A7 #2: every feed is bounded (see `@/utils/orderWindow`). `onUpdate`'s
   * second argument says whether ANY feed returned a full page, so the board
   * can disclose a truncation instead of looking complete. It is part of the
   * callback (not a new parameter) so existing callers keep their signature.
   */
  listenLiveOrders(
    storeId: string | null,
    onUpdate: (
      orders: RichOrder[],
      window: { truncated: boolean; aliasDegraded?: boolean; scopeDenied?: boolean },
    ) => void,
    onError: (err: Error) => void,
  ) {
    const user = useAuthStore.getState().user;
    const selection = storeId && storeId !== "all" ? storeId : null;
    const sessionKey = orderSessionKey(user);
    let cancelled = false;
    let revision = 0;
    let scopeKey: string | null = null;
    let orderUnsubscribers: Array<() => void> = [];
    let unsubscribeRegistry = () => {};
    let unsubscribeAuth = () => {};
    // A7 #2: subscriber keys whose last snapshot filled its page. A key leaves
    // the set as soon as its page is short again, so the disclosure follows
    // reality instead of sticking on after a quiet minute.
    const cappedKeys = new Set<string>();
    const current = () => !cancelled && orderSessionKey(useAuthStore.getState().user) === sessionKey;
    const clearListeners = () => {
      revision++;
      orderUnsubscribers.forEach((unsubscribe) => unsubscribe());
      orderUnsubscribers = [];
      cappedKeys.clear();
    };
    const retire = () => {
      cancelled = true;
      clearListeners();
      unsubscribeRegistry();
      unsubscribeAuth();
    };
    unsubscribeAuth = useAuthStore.subscribe((state) => {
      if (orderSessionKey(state.user) !== sessionKey) {
        retire();
        onUpdate([], { truncated: false });
      }
    });

    const startScope = (registry: unknown) => {
      if (!current()) return;
      const scope = resolveAdminOrderReadScope(user, selection, registry);
      const nextKey = orderScopeKey(scope);
      if (nextKey === scopeKey) return;
      const replacing = scopeKey !== null;
      scopeKey = nextKey;
      clearListeners();
      // An unauthorised scope (missing/revoked regional registry, empty
      // assignment) is published as DENIED, not as an empty board: the page
      // must say it cannot read rather than show a quiet shift.
      if (!scopeIsAuthorised(scope)) {
        onUpdate([], { truncated: false, scopeDenied: true });
      } else if (replacing) {
        onUpdate([], { truncated: false });
      }
      if (!scopeIsAuthorised(scope)) return;
      const generation = revision;
      const pages = new Map<string, Map<string, Record<string, any>>>();
      const ingestionGate = createKdsIngestionGate();
      const active = () => current() && generation === revision;
      const fail = (error: unknown) => {
        if (!active()) return;
        scopeKey = null;
        clearListeners();
        onUpdate([], { truncated: false });
        onError(error instanceof Error ? error : new Error(String(error)));
      };
      const receivePage = (key: string, field: string) => (snapshot: QuerySnapshot) => {
        if (!active()) return;
        const token = ingestionGate.next();
        // A7 #2: decide from THIS feed's own page size, before the merge below
        // (the alias read only adds rows; it cannot un-truncate a capped page).
        if (pageWasCapped(snapshot.size)) cappedKeys.add(key);
        else cappedKeys.delete(key);
        const page = new Map<string, Record<string, any>>();
        snapshot.forEach((d) => {
          const data = d.data() as Record<string, any>;
          if ((field === "createdAt" || data.createdAt === undefined) && rowBelongsToScope(data, scope, selection)) page.set(d.id, data);
        });
        pages.set(key, page);
        void (async () => {
          let aliasDegraded = false;
          let aliased: Array<{ id: string; data: Record<string, any> }> = [];
          try {
            const aliasScope = selection ? outletSelectionIds(selection) : scope.branchIds;
            aliased = await fetchAliasedStoreOrders(db, aliasScope, {
              role: user?.role ?? null,
              // Same page contract as the direct feeds: this store-id read
              // rides every snapshot, so it must be bounded too.
              limit: OPEN_ORDER_PAGE_SIZE,
            });
            if (!active() || !ingestionGate.isCurrent(token)) return;
            // A full alias page is a disclosed bound, not a complete set. The
            // key is re-evaluated on every resolved page (never latched), so a
            // later short page turns the disclosure back off.
            if (pageWasCapped(aliased.length)) cappedKeys.add("alias");
            else cappedKeys.delete("alias");
          } catch {
            // The alias read is an ADDITIONAL feed, not the board: a refusal
            // (scoped roles are refused by design; rules are not filters) must
            // not tear down the direct listeners or publish an empty board.
            // Keep the direct rows and disclose the gap; only a primary
            // listener failure is fatal.
            if (!active() || !ingestionGate.isCurrent(token)) return;
            aliasDegraded = true;
          }
          const merged = new Map([...pages.values()].flatMap((p) => [...p.entries()]));
          for (const row of aliased) {
            if (!merged.has(row.id) && rowBelongsToScope(row.data, scope, selection)) merged.set(row.id, row.data);
          }
          const live = sortMergedDocs(merged).map(({ id, data }) => toRichOrder(id, data))
            .filter((order) => LIVE_STATUSES.has(order.orderStatus))
            .sort((a, b) => placedAtAscMs(a) - placedAtAscMs(b));
          // A7 #2: the window flag travels WITH the rows, so a truncated board
          // can never be rendered as a complete one.
          onUpdate(
            live,
            aliasDegraded
              ? { truncated: cappedKeys.size > 0, aliasDegraded: true }
              : { truncated: cappedKeys.size > 0 },
          );
        })();
      };
      const subscribe = (key: string, field: string, predicates: QueryConstraint[]) => {
        if (!active()) return;
        const unsubscribe = onSnapshot(
          query(collection(db, "orders"), ...predicates, orderBy(field, "desc"), limit(OPEN_ORDER_PAGE_SIZE)),
          receivePage(key, field),
          fail,
        );
        if (active()) orderUnsubscribers.push(unsubscribe);
        else unsubscribe();
      };
      if (scope.global && scope.branchIds.length === 0) {
        subscribe("createdAt", "createdAt", []);
        subscribe("placedAt", "placedAt", []);
      } else {
        chunkOrderBranchIds(directQueryBranchIds(scope, selection)).forEach((chunk, index) => {
          subscribe(`branch:${index}`, "createdAt", [where("branchId", "in", chunk)]);
        });
      }
    };

    if (user?.role === "regional_manager" && user.id) {
      onUpdate([], { truncated: false });
      unsubscribeRegistry = onSnapshot(doc(db, "admins", user.id), { includeMetadataChanges: true }, (snapshot) => {
        startScope(snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites || !snapshot.exists() ? null : snapshot.data());
      }, (error) => {
        if (!current()) return;
        clearListeners();
        scopeKey = null;
        onUpdate([], { truncated: false });
        onError(error);
      });
    } else {
      startScope(null);
    }
    return retire;
  },

  /**
   * Notify whenever the caller's authoritative order-read scope changes, so a
   * one-shot reader (history) can clear and reload.
   *
   * A regional scope is the server registry (`admins/{uid}`), which can be
   * revoked or reassigned with no UI event. Cached or pending registry
   * snapshots prove nothing and resolve as denied. Other roles' scope changes
   * only with the session, which retires this watcher.
   */
  watchOrderReadScope(
    storeId: string | null,
    onScopeChange: () => void,
    onError: (err: Error) => void,
  ): () => void {
    const user = useAuthStore.getState().user;
    const selection = storeId && storeId !== "all" ? storeId : null;
    const sessionKey = orderSessionKey(user);
    let cancelled = false;
    let scopeKey: string | null = null;
    let unsubscribeRegistry = () => {};
    let unsubscribeAuth = () => {};
    const retire = () => {
      cancelled = true;
      unsubscribeRegistry();
      unsubscribeAuth();
    };
    unsubscribeAuth = useAuthStore.subscribe((state) => {
      if (orderSessionKey(state.user) !== sessionKey) retire();
    });
    const notify = (registry: unknown) => {
      if (cancelled || orderSessionKey(useAuthStore.getState().user) !== sessionKey) return;
      const nextKey = orderScopeKey(resolveAdminOrderReadScope(user, selection, registry));
      if (nextKey === scopeKey) return;
      scopeKey = nextKey;
      onScopeChange();
    };
    if (user?.role === "regional_manager" && user.id) {
      unsubscribeRegistry = onSnapshot(
        doc(db, "admins", user.id),
        { includeMetadataChanges: true },
        (snapshot) => {
          notify(snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites || !snapshot.exists() ? null : snapshot.data());
        },
        (error) => {
          if (cancelled) return;
          scopeKey = null;
          onError(error instanceof Error ? error : new Error(String(error)));
        },
      );
    } else {
      notify(null);
    }
    return retire;
  },

  /**
   * W4-R3-F2: today's completed count + paid revenue, read from a DEDICATED
   * date-bounded query instead of the live board.
   *
   * Why not the board rows: `listenLiveOrders` filters to LIVE_STATUSES, so a
   * completed ticket both never appears and leaves the feed the moment it is
   * bumped — the KPI cards were structurally 0/₹0 no matter how much work the
   * kitchen finished. The history read is a 50-row page of finished tickets and
   * cannot answer "how many today" either.
   *
   * The window is an IST calendar day (`startOfIstDay`, the same anchor the
   * analytics fetch uses), so an operator on a UTC device does not see the
   * business day start 5h30m early. It is a live listener, so finishing an
   * order updates the cards without a reload, and it re-subscribes at the next
   * IST midnight so a wall-mounted board does not keep showing yesterday.
   *
   * The anchor is `createdAt` (when the order was PLACED), because that is the
   * only ordered field with an index alongside `branchId`. A ticket placed
   * before midnight and completed after it is therefore NOT counted: the
   * figures are "placed today and completed", and the cards are titled that
   * way. Counting every completion of the day needs a `completedAt`-ordered
   * read and a new composite index - an owner decision, not a silent relabel.
   *
   * `where(createdAt >= …) + orderBy(createdAt)` on `branchId in` chunks is the
   * exact shape `fetchOrdersForBranchChunks` (analytics) already reads, so it
   * needs no new composite index. Delivery docs can lack `createdAt`, so a
   * brand-wide read (no branch predicate) also follows the ordered `placedAt`
   * schema, exactly like the live board and `fetchScopedOrders`: a doc carrying
   * both fields is read by the createdAt feed and skipped in the placedAt one,
   * so it still counts once. A Delivery doc with neither field is outside any
   * ordered window - the same limitation analytics accepts.
   */
  listenTodayCompletedOrders(
    storeId: string | null,
    onUpdate: (stats: TodayCompletedStats) => void,
    onError: (err: Error) => void,
  ): () => void {
    const user = useAuthStore.getState().user;
    const selection = storeId && storeId !== "all" ? storeId : null;
    const sessionKey = orderSessionKey(user);
    let cancelled = false;
    let revision = 0;
    let unsubscribers: Array<() => void> = [];
    let unsubscribeRegistry = () => {};
    let unsubscribeAuth = () => {};
    let midnightTimer: ReturnType<typeof setTimeout> | null = null;
    // The scope the current chunk listeners were built for. A registry change
    // that resolves to the same scope keeps them; anything else tears them down.
    let scopeKey: string | null = null;
    // Latest authoritative registry answer, reused when the IST day rolls over.
    let registrySnapshot: unknown = null;
    // A registry listener error is terminal: without a live registry there is
    // no authority left to rebuild the day read from at midnight.
    let registryFailed = false;

    const current = () =>
      !cancelled && orderSessionKey(useAuthStore.getState().user) === sessionKey;
    const clearListeners = () => {
      revision += 1;
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      unsubscribers = [];
    };
    const publishZero = () =>
      onUpdate({ completedCount: 0, paidRevenue: 0, truncated: false });
    // Denied scope: the zeroes are "no figure", not a quiet day.
    const publishDenied = () =>
      onUpdate({ completedCount: 0, paidRevenue: 0, truncated: false, scopeDenied: true });
    const retire = () => {
      cancelled = true;
      clearListeners();
      unsubscribeRegistry();
      unsubscribeAuth();
      if (midnightTimer) {
        clearTimeout(midnightTimer);
        midnightTimer = null;
      }
    };
    unsubscribeAuth = useAuthStore.subscribe((state) => {
      if (orderSessionKey(state.user) !== sessionKey) {
        retire();
        publishZero();
      }
    });

    const startScope = (registry: unknown) => {
      if (!current()) return;
      registrySnapshot = registry;
      const scope = resolveAdminOrderReadScope(user, selection, registry);
      const nextKey = orderScopeKey(scope);
      if (nextKey === scopeKey) return;
      const replacing = scopeKey !== null;
      scopeKey = nextKey;
      clearListeners();
      // A scope change invalidates every figure already on screen: revocation
      // says zero (no orders remain readable), a grant starts from zero until
      // its own snapshots land. The old read-once registry kept counting
      // Completed orders and Paid revenue after a revocation until midnight.
      if (!scopeIsAuthorised(scope)) {
        publishDenied();
        return;
      }
      if (replacing) publishZero();
      const generation = revision;
      const active = () => current() && generation === revision;
      const pages = new Map<string, Map<string, Record<string, any>>>();
      const capped = new Set<string>();
      const dayStartMs = startOfIstDay(new Date()).getTime();
      const dayStart = Timestamp.fromDate(new Date(dayStartMs));
      // The RESOLVED scope (registry for a regional, session otherwise) decides
      // which store ids this role could read. Session claims lag the registry
      // after a revocation/grant, so the caption's exclusion fact comes from
      // here, never from the login-time branch list.
      const aliasScope = selection ? outletSelectionIds(selection) : [...scope.branchIds];
      const deliveryAliasExcluded =
        !canReadAliasedStoreOrders(user?.role) &&
        deliveryStoreIdsForBranches(aliasScope).length > 0;

      const publish = () => {
        if (!active()) return;
        const rows: RichOrder[] = [];
        // The alias page can overlap a branch chunk (a doc carrying both
        // branchId and store.id): count each order once.
        const seen = new Set<string>();
        for (const page of pages.values()) {
          for (const [id, data] of page) {
            if (seen.has(id)) continue;
            seen.add(id);
            if (rowBelongsToScope(data, scope, selection)) rows.push(toRichOrder(id, data));
          }
        }
        const summary = summarizeTodayCompleted(rows);
        onUpdate({
          ...summary,
          truncated: capped.size > 0,
          ...(deliveryAliasExcluded ? { deliveryAliasExcluded: true } : {}),
        });
      };

      const receive = (key: string, field: "createdAt" | "placedAt") => (snapshot: QuerySnapshot) => {
        if (!active()) return;
        if (pageWasCapped(snapshot.size)) capped.add(key);
        else capped.delete(key);
        const page = new Map<string, Record<string, any>>();
        snapshot.forEach((d) => {
          const data = d.data() as Record<string, any>;
          // The placedAt feed exists for Delivery docs that carry no
          // Timestamp createdAt. Only a Firestore Timestamp is served by the
          // createdAt feed's range filter: a null/number/ISO-string createdAt
          // is silently dropped there, so such a doc is NOT already read and
          // skipping it here would lose it from both feeds. The IST-day bound
          // is applied explicitly to placedAt - orderDocTimeMs(data) prefers
          // createdAt, which would judge the wrong field - because the
          // mock/alias shape may deliver rows the feed's own `where` did not
          // order.
          const createdAt = data.createdAt;
          const createdAtIsTimestamp =
            !!createdAt &&
            typeof (createdAt as { toMillis?: unknown }).toMillis === "function" &&
            Number.isFinite(orderDocTimeMs({ createdAt }));
          if (
            field === "placedAt" &&
            (createdAtIsTimestamp || orderDocTimeMs({ placedAt: data.placedAt }) < dayStartMs)
          )
            return;
          page.set(d.id, data);
        });
        pages.set(key, page);
        publish();
      };

      const subscribe = (key: string, field: "createdAt" | "placedAt", predicates: QueryConstraint[]) => {
        if (!active()) return;
        const unsubscribe = onSnapshot(
          query(
            collection(db, "orders"),
            ...predicates,
            where(field, ">=", dayStart),
            orderBy(field, "desc"),
            limit(OPEN_ORDER_PAGE_SIZE),
          ),
          receive(key, field),
          (error) => {
            if (!active()) return;
            // Drop the scope key with the listeners: keeping it made the next
            // identical registry emission hit `nextKey === scopeKey` and never
            // resubscribe, so the KPI stayed on the error until unrelated data
            // changed or the page reloaded. The generation fence still stops a
            // late snapshot from the failed listener from republishing.
            scopeKey = null;
            clearListeners();
            publishZero();
            onError(error instanceof Error ? error : new Error(String(error)));
          },
        );
        if (active()) unsubscribers.push(unsubscribe);
        else unsubscribe();
      };

      if (scope.global && scope.branchIds.length === 0) {
        // Delivery docs can lack createdAt: follow both ordered schemas, like
        // the live board and fetchScopedOrders. With only the createdAt feed a
        // placedAt-only Delivery ticket never reached today's figures while the
        // caption (deliveryAliasExcluded is false for a brand reader) implied
        // the alias read had covered it - and for a global scope that read has
        // no store ids to select, so it returns nothing.
        subscribe("createdAt", "createdAt", []);
        subscribe("placedAt", "placedAt", []);
      } else {
        chunkOrderBranchIds(directQueryBranchIds(scope, selection)).forEach((chunk, index) => {
          subscribe(`branch:${index}`, "createdAt", [where("branchId", "in", chunk)]);
        });
      }

      // Delivery-shaped docs carry store.id, not branchId, so the chunk
      // listeners above can never see them. A brand-wide reader may issue the
      // store-selected alias read (the rules only authorise it for that
      // capability); merge its bounded page into the same figures, keeping
      // only rows this scope and this IST day actually own. Scoped roles
      // cannot prove brand-wide access, and the page discloses their
      // exclusion instead of presenting the figure as brand-complete.
      if (canReadAliasedStoreOrders(user?.role)) {
        void fetchAliasedStoreOrders(db, aliasScope, {
          role: user?.role ?? null,
          limit: OPEN_ORDER_PAGE_SIZE,
        })
          .then((rows) => {
            if (!active()) return;
            if (pageWasCapped(rows.length)) capped.add("alias");
            else capped.delete("alias");
            const page = new Map<string, Record<string, any>>();
            for (const row of rows) {
              // No createdAt-bearing Delivery doc can be inside the day
              // window the chunk queries enforce, so filter here rather than
              // widening the KPI to all time.
              if (orderDocTimeMs(row.data) >= dayStartMs) page.set(row.id, row.data);
            }
            pages.set("alias", page);
            publish();
          })
          .catch((error) => {
            if (!active()) return;
            // A refused/failed alias read must not masquerade as a smaller
            // total: fail the KPI (with Retry on the page) exactly like a
            // failed chunk listener.
            scopeKey = null;
            clearListeners();
            publishZero();
            onError(error instanceof Error ? error : new Error(String(error)));
          });
      }
      // No placeholder publish: until a snapshot lands there is no figure, and
      // the page renders "—" rather than a confident zero.
    };

    if (user?.role === "regional_manager" && user.id) {
      // The registry is the only authority for a regional scope and it can be
      // revoked or reassigned with no UI event: follow it, exactly like the
      // live board. A cache-served or pending snapshot proves nothing and
      // resolves as denied (same rule as readRegionalRegistry).
      unsubscribeRegistry = onSnapshot(
        doc(db, "admins", user.id),
        { includeMetadataChanges: true },
        (snapshot) => {
          registryFailed = false;
          startScope(
            snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites || !snapshot.exists()
              ? null
              : snapshot.data(),
          );
        },
        (error) => {
          if (!current()) return;
          // The listener is dead and its last answer may already be stale:
          // forget it, or the midnight rollover would rebuild chunk listeners
          // for a scope no live registry still vouches for.
          registryFailed = true;
          registrySnapshot = null;
          clearListeners();
          scopeKey = null;
          publishZero();
          onError(error);
        },
      );
    } else {
      startScope(null);
    }

    // A board left open across midnight must move its window forward, otherwise
    // "today" silently means the day the page was first opened.
    const scheduleMidnight = () => {
      if (midnightTimer) clearTimeout(midnightTimer);
      const now = Date.now();
      const elapsed = now - startOfIstDay(new Date(now)).getTime();
      const wait = Math.max(1_000, 86_400_000 - elapsed + 1_000);
      midnightTimer = setTimeout(() => {
        midnightTimer = null;
        if (!current()) return;
        // Nothing can be read without a live registry: keep the timer chain
        // alive but never resurrect a dead scope from its last answer.
        if (registryFailed) {
          scheduleMidnight();
          return;
        }
        clearListeners();
        // Force a fresh window even when the branch scope is unchanged: the
        // day bound moved, so the old chunk listeners are for yesterday.
        scopeKey = null;
        // The page has no pending state: without this the yesterday figure
        // keeps rendering under "since 12:00 am IST" until the first new
        // snapshot (indefinitely while offline). Zero until the new day answers
        // is the honest choice over a stale number under a new caption.
        publishZero();
        startScope(registrySnapshot);
        scheduleMidnight();
      }, wait);
    };

    scheduleMidnight();
    return retire;
  },

  /**
   * Fetch historical orders (completed/cancelled) for the given store.
   *
   * Returns a WINDOW, not a promise of completeness: the read is the newest
   * `OPEN_ORDER_PAGE_SIZE` docs per outlet, filtered to terminal statuses, so
   * `truncated` is true when the caller's limit cut matching rows or an outlet
   * page filled. Callers must disclose it (see historyWindowTruncationNotice).
   */
  async getHistory(storeId: string | null, limitCount = 50): Promise<OrderHistoryWindow> {
    const user = useAuthStore.getState().user;
    const selection = storeId && storeId !== "all" ? storeId : null;
    const sessionKey = orderSessionKey(user);
    let retired = false;
    const unsubscribeAuth = useAuthStore.subscribe((state) => {
      if (orderSessionKey(state.user) !== sessionKey) retired = true;
    });
    try {
      const registry = user?.role === "regional_manager" && user.id ? await readRegionalRegistry(user.id) : null;
      const scope = resolveAdminOrderReadScope(user, selection, registry);
      if (retired) return { rows: [], truncated: false };
      if (!scopeIsAuthorised(scope)) {
        // A denied/unreadable scope is NOT an empty history: the caller must
        // render a notice with retry instead of "No matching records found".
        return { rows: [], truncated: false, scopeDenied: true };
      }
      const { docs, truncated: feedTruncated } = await fetchScopedOrders(scope, selection, user?.role ?? null);
      if (retired || orderSessionKey(useAuthStore.getState().user) !== sessionKey) {
        return { rows: [], truncated: false };
      }
      if (user?.role === "regional_manager") {
        const latest = await readRegionalRegistry(user.id);
        if (retired || orderScopeKey(resolveAdminOrderReadScope(user, selection, latest)) !== orderScopeKey(scope)) {
          return { rows: [], truncated: false };
        }
      }
      const limit = Number.isFinite(limitCount)
        ? Math.max(0, Math.min(100, Math.trunc(limitCount)))
        : 50;
      const matching = docs.map(({ id, data }) => toRichOrder(id, data))
        .filter((order) => HISTORY_STATUSES.has(order.orderStatus));
      return {
        rows: matching.slice(0, limit),
        // A capped feed can hide an older terminal order even when the status
        // filter itself fits under the limit.
        truncated: feedTruncated || matching.length > limit,
      };
    } catch (e) {
      // Rethrow (never phantom-empty): the caller renders the error state
      // with retry. A rules denial/offline used to look like "No orders".
      logger.warn("adminOrdersService.getHistory_failed", {
        message: e instanceof Error ? e.message : String(e),
      });
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      unsubscribeAuth();
    }
  },

  /**
   * Update the status of an order via the server bump route
   * (POST /orders/bumpStatus): branch-checked write in the
   * Delivery-compatible object form, with the audit timeline entry
   * appended server-side. Direct Firestore flips are gone — they skipped
   * scope enforcement and wrote phantom `orderStatus` strings no reader
   * understands.
   *
   * A7 #8: `expectedStatus` is the board status the pressed button was
   * rendered from. The server FREEZES terminal states but accepts any
   * non-terminal move, so without it a second terminal (or a stale open
   * drawer) could push "Ready" back to "Preparing" — moving the customer's
   * ETA and the makeline backwards — or void an order another cashier had
   * already dispatched. The KDS and the order-detail page already send it.
   */
  async updateOrderStatus(
    orderId: string,
    status: RichOrder["orderStatus"],
    timelineUpdate?: { title: string; actor: string; description: string },
    expectedStatus?: RichOrder["orderStatus"],
  ): Promise<void> {
    const toPartner: Record<Exclude<RichOrder["orderStatus"], "Refunded" | "Needs Review">, string> = {
      New: "pending",
      Accepted: "accepted",
      Preparing: "preparing",
      Ready: "ready",
      "Out for Delivery": "out_for_delivery",
      Completed: "delivered",
      Cancelled: "cancelled",
    };
    try {
      // Refunded is a terminal money state owned by the refund flow — a
      // status bump must never rewrite it into 'delivered'.
      if (status === "Refunded") {
        throw new Error("Refunded orders cannot be status-bumped — use the refund flow.");
      }
      // Quarantined docs have an unmappable status; bumping one would write a
      // fresh status over the evidence the review flow needs.
      if (status === "Needs Review") {
        throw new Error("Quarantined orders cannot be status-bumped — review the raw document first.");
      }
      const { partnerFunctionsApi } = await import("@/services/partnerFunctionsApi");
      // A7 #8: the precondition is the board status the caller acted from,
      // translated through the SAME table as the target — the server compares
      // Delivery codes, not board labels. Refunded/Needs Review are unmappable
      // (and unbumpable) so they contribute no precondition.
      const expectedPartnerStatus =
        expectedStatus && expectedStatus in toPartner
          ? toPartner[expectedStatus as keyof typeof toPartner]
          : undefined;
      await partnerFunctionsApi.bumpOrderStatus({
        orderId,
        status: toPartner[status],
        ...(expectedPartnerStatus ? { expectedStatus: expectedPartnerStatus } : {}),
        ...(timelineUpdate
          ? {
              timelineEvent: {
                title: timelineUpdate.title,
                actor: timelineUpdate.actor,
                description: timelineUpdate.description,
              },
            }
          : {}),
      });
    } catch (e) {
      logger.warn("adminOrdersService.updateOrderStatus_failed", {
        orderIdSuffix: orderId.slice(-6),
        message: e instanceof Error ? e.message : String(e),
      });
      // Rethrow: returning false made the caller show no error (and even mark
      // the order completed locally) while the server had refused the bump.
      // The mapped message tells staff to use the delivery OTP / courier flow.
      // Preserve the HTTP status/code alongside the mapped message: the page
      // detects a stale 409 via isStaleOrderConflict (status/code, not the
      // human text, which carries no stale/conflict keyword) to refresh
      // instead of falsely claiming "order unchanged". Dropping them here
      // silently disabled that refresh path.
      const wrapped = new Error(orderStatusWriteErrorMessage(e)) as Error & {
        status?: unknown;
        statusCode?: unknown;
        code?: unknown;
        cause?: unknown;
      };
      const src = e as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
      if (src && typeof src === "object") {
        if (src.status !== undefined) wrapped.status = src.status;
        if (src.statusCode !== undefined) wrapped.statusCode = src.statusCode;
        if (typeof src.code === "string" && src.code) wrapped.code = src.code;
      }
      wrapped.cause = e;
      throw wrapped;
    }
  },
};
