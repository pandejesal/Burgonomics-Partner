import {
  collection,
  getDocs,
  limit,
  query,
  where,
  type Firestore,
  type Timestamp,
} from 'firebase/firestore';
import type { Order, OrderItem, OrderStatus } from '@/types';
import {
  branchIdForDeliveryStore,
  deliveryStoreIdsForBranches,
} from './storeBranchRegistry';
import { FIRESTORE_IN_LIMIT } from './branchScope';

/**
 * orderContract — Partner ↔ Delivery (customer app) order interop adapter.
 *
 * Both apps share Firebase project `burgonomics-7faa8` and the `orders`
 * collection, but they were built with different doc shapes:
 *
 *   Delivery writes : { store: {id…}, status: {code:'PLACED'…},
 *                       totals: {grandTotal…}, items: CartLine[],
 *                       fulfillment, placedAt, address: {contactName…} }
 *   Partner expects : { branchId, customerName, subtotal/total,
 *                       status: 'pending'|'…', orderType, createdAt }
 *
 * This module is the single place that translates between the two.
 * Delivery shape is read-normalized to Partner `Order`; Partner status
 * writes go out in Delivery's `{code,label,kind,terminal}` object form so
 * customer-side tracking keeps working after a kitchen bump.
 * Store↔branch identity resolves via storeBranchRegistry.
 * (Menu pipeline is unified separately on the canonical `products`
 * collection — see Runbook §5/§9.)
 */

/** Delivery UPPERCASE code (or legacy lowercase) → Partner status. */
const DELIVERY_TO_PARTNER: Record<string, OrderStatus> = {
  PLACED: 'pending',
  CONFIRMED: 'accepted',
  PREPARING: 'preparing',
  READY_FOR_PICKUP: 'ready',
  OUT_FOR_DELIVERY: 'out_for_delivery',
  DELIVERED: 'delivered',
  // Partner has no takeaway-complete state; delivered is the terminal bucket.
  PICKED_UP: 'delivered',
  READY_TO_SERVE: 'ready',
  COMPLETED: 'delivered',
  CANCELLED: 'cancelled',
  // Partner has no failed state; cancelled keeps it out of active buckets.
  FAILED: 'cancelled',
  // Rider-cancelled orders still need fulfillment (rebook). They are parked,
  // not out with a rider: map to 'ready' (an actionable kitchen/dispatch state
  // where the queue's needsRebook/rider guard moves them to Unassigned), never
  // 'pending' (reads as a brand-new order) or 'out_for_delivery' (a false lie
  // that a courier is coming while the customer waits for a rebook).
  RIDER_CANCELLED: 'ready',
  // Legacy lowercase variants already seen in the wild (KDS-tolerated).
  pending: 'pending',
  placed: 'pending',
  accepted: 'accepted',
  preparing: 'preparing',
  ready: 'ready',
  ready_for_pickup: 'ready',
  out_for_delivery: 'out_for_delivery',
  delivered: 'delivered',
  cancelled: 'cancelled',
};

export interface DeliveryStatusMeta {
  code: string;
  label: string;
  kind: 'upcoming' | 'in_progress' | 'completed' | 'cancelled' | 'failed' | 'unknown';
  terminal: boolean;
}

/** Partner status → Delivery meta (mirrors delivery STATUS_CATALOG wording). */
const PARTNER_TO_DELIVERY: Record<OrderStatus, DeliveryStatusMeta> = {
  pending: { code: 'PLACED', label: 'Order placed', kind: 'upcoming', terminal: false },
  accepted: { code: 'CONFIRMED', label: 'Order confirmed', kind: 'upcoming', terminal: false },
  preparing: { code: 'PREPARING', label: 'Preparing your order', kind: 'in_progress', terminal: false },
  ready: { code: 'READY_FOR_PICKUP', label: 'Ready for pickup', kind: 'in_progress', terminal: false },
  out_for_delivery: { code: 'OUT_FOR_DELIVERY', label: 'Out for delivery', kind: 'in_progress', terminal: false },
  delivered: { code: 'DELIVERED', label: 'Delivered', kind: 'completed', terminal: true },
  cancelled: { code: 'CANCELLED', label: 'Cancelled', kind: 'cancelled', terminal: true },
  // Quarantined docs stay visible (non-terminal) but never read as fresh or
  // done work. Written only by review flows, never by the kitchen fast path.
  quarantine: { code: 'QUARANTINED', label: 'Needs review', kind: 'unknown', terminal: false },
};

/**
 * STRESS SWEEP 2026-10-24 (K) — canonical forward-transition matrix, exported
 * as a pure helper for future UI gating. NOT wired into any live call path:
 * the 60-second Recall (`recallLastOrder`) and the module's own
 * `toPartnerStatus` semantics treat BACKWARD moves as deliberate operator
 * corrections, and the server's transactional freeze (functions
 * orderStatus.ts) plus the offline-queue TTL already bound the harmful
 * replays. Enabling the matrix as a hard gate is a product decision.
 */
const ALLOWED_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ['accepted', 'preparing', 'cancelled'],
  accepted: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['out_for_delivery', 'delivered', 'cancelled'],
  out_for_delivery: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
  quarantine: ['cancelled'],
};

export const canTransitionStatus = (from: OrderStatus, to: OrderStatus): boolean =>
  (ALLOWED_TRANSITIONS[from] ?? []).includes(to);

/** Normalize any status shape (object, UPPER, lower) to Partner status.
 * Unknown codes fail CLOSED to 'quarantine' — never to 'pending', which would
 * surface a corrupt doc as fresh kitchen/dispatch work. */
export function toPartnerStatus(raw: unknown): OrderStatus {
  if (typeof raw === 'string') {
    return DELIVERY_TO_PARTNER[raw] ?? DELIVERY_TO_PARTNER[raw.toUpperCase()] ?? 'quarantine';
  }
  if (raw && typeof raw === 'object') {
    const code = (raw as { code?: unknown }).code;
    if (typeof code === 'string') {
      return DELIVERY_TO_PARTNER[code] ?? DELIVERY_TO_PARTNER[code.toUpperCase()] ?? 'quarantine';
    }
    return 'quarantine';
  }
  return 'quarantine';
}

/** Machine-readable reason for a quarantined status, for the review banner. */
export function quarantineReasonFor(raw: unknown): string {
  if (raw == null) return 'missing status field';
  if (typeof raw === 'string') return `unrecognized status '${raw}'`;
  if (typeof raw === 'object') {
    const code = (raw as { code?: unknown }).code;
    return typeof code === 'string'
      ? `unrecognized status code '${code}'`
      : 'malformed status object (no code)';
  }
  return 'malformed status value';
}

/** Partner status → Delivery `{code,label,kind,terminal}` object for writes. */
export function toDeliveryStatusMeta(status: OrderStatus): DeliveryStatusMeta {
  return PARTNER_TO_DELIVERY[status];
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

/**
 * Coerce a free-text note field to something JSX can safely render.
 *
 * Both apps write notes under several spellings and some docs carry structured
 * values (arrays from cart options, objects from older writers). A raw object
 * or array reached the KDS card / order detail / KOT preview and crashed React.
 * Strings pass through verbatim, arrays are joined from their printable
 * members, finite numbers are stringified (table numbers are often numeric),
 * and everything else is dropped rather than rendered as `[object Object]`.
 */
export function noteText(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) {
    const parts = v
      .map(noteText)
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0);
    return parts.length > 0 ? parts.join(', ') : undefined;
  }
  return undefined;
}

/**
 * First non-blank string among the candidates, else ''.
 *
 * `??` is wrong for contact fields: a present-but-empty string is "unknown",
 * not a value. The backend fills `customerPhone` at booking (a54c206), so
 * before a booking the key exists and is blank — with `??` that blank won and
 * the deliveryAddress.contactPhone fallback was never read, which is how the
 * rider-call card came to render `tel:` for an empty number (item 12).
 */
function firstNonBlank(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

/**
 * Copy for the ambiguous-KOT states. Deliberately distinct from "Pending": the
 * push MAY have reached the POS (or the POS accepted it without an id), so the
 * kitchen ticket may or may not exist. Only a human looking at the outlet can
 * say — see POST /petpooja/resolveKot.
 */
export const PETPOOJA_KOT_UNCONFIRMED_LABEL = 'POS unconfirmed: check the printer';

/** Dead-lettered KOT: retries exhausted, no confirmed ticket at the POS. */
export const PETPOOJA_KOT_FAILED_LABEL = 'POS ticket failed: retry or print';

/** True for a dead-lettered KOT (`failed` + server `kotSyncFailed` flag). */
export function petpoojaKotFailed(
  order: Order | Record<string, any> | null | undefined
): boolean {
  const o = order as Record<string, any> | null | undefined;
  if (!o || o.kotSyncFailed !== true) return false;
  return o.petpoojaStatus === 'failed' || o.petpoojaSyncStatus === 'failed';
}

const AMBIGUOUS_KOT_STATUSES = new Set(['accepted_unconfirmed', 'reconciliation_required']);

export interface PetpoojaSyncOutcome {
  tone: 'success' | 'info' | 'warning' | 'error';
  title: string;
  description: string;
}

/**
 * What to tell staff after POST /petpooja/pushOrder.
 *
 * `{ success: true }` is NOT proof the ticket printed: the server returns true
 * for an already-deduped push and for an id-less acceptance that it parks as
 * `accepted_unconfirmed` (orderPush.ts:1500-1506, 1872-1900). Reporting
 * "Successfully synchronized" there hid the fact that the kitchen may have no
 * ticket at all — the ambiguous state can only be settled by a human looking at
 * the printer, through POST /petpooja/resolveKot.
 */
export function describePetpoojaSyncOutcome(
  order: Order | Record<string, any> | null | undefined,
  result: { success?: boolean } | null | undefined
): PetpoojaSyncOutcome {
  if (!result?.success) {
    return {
      tone: 'error',
      title: 'Petpooja push NOT confirmed by the server',
      description:
        'Nothing is proven about this ticket — check the Petpooja printer, and use the print prompt if it is missing.',
    };
  }
  if (petpoojaKotNeedsResolution(order)) {
    return {
      tone: 'warning',
      title: 'POS accepted, print unconfirmed',
      description:
        'The POS took the payload but did not confirm a printed ticket. Check the Petpooja printer and record what you see — a plain re-sync is deduped and cannot fix this.',
    };
  }
  const o = order as Record<string, any> | null | undefined;
  if (typeof o?.petpoojaOrderId === 'string' && o.petpoojaOrderId.trim()) {
    return {
      tone: 'info',
      title: 'Already pushed — no duplicate ticket sent',
      description: `This order already carries POS order ${o.petpoojaOrderId}; the server deduped the push on purpose.`,
    };
  }
  return {
    tone: 'success',
    title: 'KOT pushed to Petpooja (server confirmed)',
    description: 'The POS registered this order. Check the printer for the ticket.',
  };
}


/**
 * Is this order in an ambiguous KOT state a staff member may resolve?
 *
 * Mirrors the server's `resolvable` predicate
 * (functions/src/modules/petpooja/orderPush.ts:1256-1264) so the UI offers the
 * prompt exactly when POST /petpooja/resolveKot would accept it.
 */
export function petpoojaKotNeedsResolution(
  order: Order | Record<string, any> | null | undefined
): boolean {
  const o = order as Record<string, any> | null | undefined;
  if (!o) return false;
  // A registered POS order id means the ticket IS at the outlet — the server
  // refuses `retry` for it, so there is nothing to reconcile.
  if (typeof o.petpoojaOrderId === 'string' && o.petpoojaOrderId.trim()) return false;
  // Real print evidence: the ticket printed (any source), nothing to ask.
  if (o.kotPrinted === true) return false;
  // Dead-lettered KOT is resolvable even after an earlier staff decision
  // (a retry that exhausted again is a NEW decision): the server admits
  // `failed` + `kotSyncFailed` to POST /petpooja/resolveKot for retry/confirm.
  if (petpoojaKotFailed(o)) return true;
  // A human already answered.
  if (o.petpoojaResolution === 'printed' || o.petpoojaResolution === 'retry') return false;

  return (
    AMBIGUOUS_KOT_STATUSES.has(o.petpoojaStatus) ||
    AMBIGUOUS_KOT_STATUSES.has(o.petpoojaSyncStatus) ||
    o.petpoojaAmbiguousProcessing === true ||
    o.petpoojaAcceptedUnrecorded === true ||
    (o.petpoojaAcceptedNoId === true && !o.petpoojaOrderId)
  );
}

/**
 * The gateway capture id for an order doc. Both screens that can refund
 * (order detail and the Control Room board) resolve it here, so the same
 * document can never send one id from one screen and a different (or empty)
 * id from the other. Ranked by the board's documented order, and blank or
 * whitespace-only fields fall through instead of stopping the chain.
 */
export function resolveGatewayPaymentId(data: Record<string, any>): string | undefined {
  const payment = (data.payment ?? {}) as Record<string, any>;
  for (const candidate of [
    payment.transactionId,
    payment.razorpayPaymentId,
    data.razorpayPaymentId,
    payment.paymentId,
    data.paymentId,
  ]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

/**
 * Coerce one raw modifier/add-on/customization entry to a printable label.
 * Source docs disagree on shape (plain string, `{ name }`, `{ label }`,
 * Petpooja `{ addon_name }`, `{ name, price }`), and a non-string is what
 * used to reach JSX and white-screen the KDS card — so objects collapse to
 * their label and anything unlabelled is dropped, never rendered raw.
 */
export function modifierLabel(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t.length > 0 ? t : null;
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  for (const key of [
    'name',
    'label',
    'title',
    'displayName',
    // Customer-app cart lines carry the option under `optionName` when the
    // group is the only other field — dropping it would hide the add-on.
    'optionName',
    'option_name',
    'modifierName',
    'addonName',
    'addon_name',
  ]) {
    const candidate = o[key];
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim();
  }
  return null;
}

/** Keys both apps store add-on lines under, in merge order. */
const MODIFIER_KEYS = [
  'modifiers',
  'addons',
  'addonItems',
  'addonitem',
  'selectedModifiers',
  'customizations',
] as const;

/**
 * Modifier labels for one order line, merged (and de-duplicated) across
 * every key spelling either app writes. Empty when the line has none.
 */
export function modifierLabelsFrom(item: unknown): string[] {
  if (!item || typeof item !== 'object') return [];
  const src = item as Record<string, unknown>;
  const seen = new Set<string>();
  for (const key of MODIFIER_KEYS) {
    const raw = src[key];
    if (!Array.isArray(raw)) continue;
    for (const entry of raw) {
      const label = modifierLabel(entry);
      if (label) seen.add(label);
    }
  }
  return [...seen];
}

function normalizeModifiers(it: Record<string, any>): string[] | undefined {
  const labels = modifierLabelsFrom(it);
  return labels.length > 0 ? labels : undefined;
}

function normalizeItems(raw: unknown): OrderItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((it: any, idx: number) => {
    const modifiers = normalizeModifiers(it);
    return {
      itemId: str(it?.itemId ?? it?.productId, `item_${idx}`),
      petpoojaItemId: str(it?.petpoojaItemId ?? it?.meta?.petpoojaItemId),
      name: str(it?.name, 'Item'),
      quantity: num(it?.quantity, 1),
      price: num(it?.price ?? it?.unitPrice, 0),
      specialInstructions: noteText(it?.specialInstructions ?? it?.notes),
      ...(modifiers ? { modifiers } : {}),
    };
  });
}

/**
 * Normalize one Firestore `orders` doc (either app's shape) to Partner `Order`.
 * Idempotent for already-Partner-shaped docs (incl. seed data).
 */
export function normalizeOrderType(raw: unknown): Order['orderType'] {
  // Channel filters, the delivery-OTP routing and the dispatch card compare an
  // exact lowercase value. An uppercase/aliased doc used to pass through
  // verbatim ("DELIVERY"/"dine-in"), so those affordances silently skipped.
  const value = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_-]/g, '');
  if (value === 'takeaway' || value === 'takeout' || value === 'pickup') return 'takeaway';
  if (value === 'dinein' || value === 'dineinrestaurant' || value === 'inhouse') return 'dinein';
  return 'delivery';
}

export function normalizeOrderDoc(id: string, data: Record<string, any>): Order {
  const store = (data.store ?? {}) as Record<string, any>;
  const address = (data.address ?? {}) as Record<string, any>;
  const totals = (data.totals ?? {}) as Record<string, any>;
  // The server writes the SAME pricing object to `pricing` and `totals`
  // (createOnlineDraft / createCashOrder spread the engine's breakdown into
  // both). Reading `pricing` first keeps the tax-model stamp and its GST split
  // resolvable even on a doc whose `totals` was partially rewritten.
  const pricing = (data.pricing ?? totals) as Record<string, any>;
  const payment = (data.payment ?? {}) as Record<string, any>;
  const petpoojaDetails = (data.petpoojaDetails ?? {}) as Record<string, any>;

  const methodRaw = str(data.paymentMethod ?? payment.method, 'razorpay');
  const paymentMethod =
    methodRaw === 'cod' ? 'cod' : methodRaw === 'upi' ? 'upi' : 'razorpay';

  const payStatusRaw = str(data.paymentStatus ?? payment.status, 'pending')
    .trim()
    .toLowerCase();
  const paymentStatus =
    payStatusRaw === 'completed' || payStatusRaw === 'paid' || payStatusRaw === 'captured'
      ? 'completed'
      : payStatusRaw === 'failed'
        ? 'failed'
        : 'pending';

  const petpoojaRaw = str(
    data.petpoojaSyncStatus ?? data.petpoojaStatus,
    ''
  ).toLowerCase();
  // An ambiguous KOT is NOT "pending": the push may already be at the POS. It
  // must be distinguishable so staff can resolve the print (P1-K).
  const petpoojaSyncStatus =
    AMBIGUOUS_KOT_STATUSES.has(petpoojaRaw) ||
    data.petpoojaAmbiguousProcessing === true ||
    data.petpoojaAcceptedUnrecorded === true ||
    (data.petpoojaAcceptedNoId === true && !data.petpoojaOrderId)
      ? 'accepted_unconfirmed'
      : petpoojaRaw === 'synced'
        ? 'synced'
        : petpoojaRaw === 'failed'
          ? 'failed'
          : petpoojaRaw === 'not_applicable'
            ? 'not_applicable'
            : petpoojaRaw === 'pending_retry'
              ? 'pending_retry'
              : 'pending';

  // Undated docs keep their ABSENCE. Stamping `new Date().toISOString()` here
  // fabricated "now" for every row without a timestamp: the board sorted it as
  // the newest ticket, dated windows included it, and the KDS SLA painted it
  // fresh. Consumers render the absence ("Time not recorded") or exclude it
  // from a dated window (orderDocTimeMs → 0, below any range start).
  const createdAt = (data.createdAt ?? data.placedAt) as Timestamp;
  const updatedAt = (data.updatedAt ?? data.createdAt ?? data.placedAt) as Timestamp;

  // Branch identity: explicit field wins; Delivery nested store id resolves
  // via the registry; unmapped stores keep their raw id (truthful display,
  // matches no branch filter — they surface under "All Outlets" only).
  const rawStoreId = str(store.id);
  const branchId =
    str(data.branchId) || branchIdForDeliveryStore(rawStoreId) || rawStoreId;

  // Fail-closed normalization: unknown statuses land in 'quarantine' with a
  // reason (never fail-open to 'pending'); malformed items are quarantined
  // too instead of surfacing as fresh work with invented lines.
  const status = (
    !Array.isArray(data.items) ? 'quarantine' : toPartnerStatus(data.status)
  ) as Order['status'];
  const reasons: string[] = [];
  if (status === 'quarantine' && Array.isArray(data.items)) {
    reasons.push(quarantineReasonFor(data.status));
  }
  const items = normalizeItems(data.items);
  if (!Array.isArray(data.items)) reasons.push('malformed items (not a list)');

  // MT-31: address normalization. Delivery saves it at `data.address`, the
  // Partner shape at `data.deliveryAddress`; partial snapshots may carry only
  // `line1/city/pincode` with no `full` string. Build `full` from parts so
  // every directions affordance gets a readable destination, and coerce
  // lat/lng from either key spelling.
  const rawDelivery = (data.deliveryAddress || data.address || null) as Record<string, any> | null;
  const formattedFull =
    str(rawDelivery?.full) ||
    [
      rawDelivery?.line1,
      rawDelivery?.line2,
      rawDelivery?.landmark,
      rawDelivery?.city,
      rawDelivery?.pincode,
    ]
      .filter(Boolean)
      .join(', ') ||
    str(rawDelivery?.street) ||
    str(rawDelivery?.address) ||
    str(rawDelivery?.label) ||
    '';
  const deliveryAddress = rawDelivery
    ? {
        ...rawDelivery,
        full: formattedFull,
        lat: num(rawDelivery.lat ?? rawDelivery.latitude),
        lng: num(rawDelivery.lng ?? rawDelivery.longitude),
      }
    : null;

  return {
    id,
    customerId: str(data.customerId ?? data.userId),
    customerName: str(data.customerName ?? address.contactName, 'Customer'),
    customerPhone: firstNonBlank(
      data.customerPhone,
      address.contactPhone,
      rawDelivery?.contactPhone,
      rawDelivery?.phone
    ),
    branchId,
    branchName: data.branchName ?? store.name,
    city: data.city ?? store.city ?? address.city,
    items,
    subtotal: num(data.subtotal ?? totals.subtotal),
    tax: num(data.tax ?? totals.taxes ?? totals.tax),
    deliveryFee: num(data.deliveryFee ?? totals.deliveryFee),
    // Tax-model truth (owner decision 2026-12-16). The stamp lives on the
    // server's pricing object; without it every GST surface printed "included"
    // for a 5% GST that was actually ADDED at checkout and already in the
    // grand total. Carried verbatim, never inferred from the numbers.
    ...(pricing.taxModel === 'exclusive' || totals.taxModel === 'exclusive'
      ? { taxModel: 'exclusive' as const }
      : pricing.taxModel === 'inclusive' || totals.taxModel === 'inclusive'
        ? { taxModel: 'inclusive' as const }
        : {}),
    ...(pricing.foodGst === undefined && totals.foodGst === undefined
      ? {}
      : { foodGst: num(pricing.foodGst ?? totals.foodGst) }),
    ...(pricing.packagingGst === undefined && totals.packagingGst === undefined
      ? {}
      : { packagingGst: num(pricing.packagingGst ?? totals.packagingGst) }),
    ...(pricing.packagingFee === undefined && totals.packagingFee === undefined
      ? {}
      : { packagingFee: num(pricing.packagingFee ?? totals.packagingFee) }),
    ...(data.discount === undefined &&
    pricing.discount === undefined &&
    totals.discount === undefined &&
    totals.promoDiscount === undefined
      ? {}
      : { discount: num(data.discount ?? pricing.discount ?? totals.discount ?? totals.promoDiscount) }),
    // Backend sets this on a cash delivery order whose courier quote could not
    // be verified; the KDS card and order detail must warn staff before they
    // collect cash. Passed through verbatim, never inferred.
    ...(data.deliveryFeeUnverified === true ? { deliveryFeeUnverified: true } : {}),
    // Server-stamped payment stream marker. Only "razorpay" proves a gateway
    // capture; every other value (or absence) is handled by analyticsMath.
    ...(typeof data.paymentChannel === 'string' ? { paymentChannel: data.paymentChannel } : {}),
    total: num(data.total ?? totals.grandTotal),
    orderType: normalizeOrderType(data.orderType ?? data.fulfillment),
    // Delivery (customer app) saves the address at `data.address`, never at
    // `data.deliveryAddress` — without this fallback order.deliveryAddress is
    // undefined and every directions affordance (OrderDetailPage,
    // PorterDispatchCard, dispatch quotes) silently drops out. MT-31 then
    // normalizes `full` from parts and coerces lat/lng key spellings.
    deliveryAddress: deliveryAddress as any,
    store: data.store ? { ...data.store } : undefined,
    branchCoordinates:
      data.branchCoordinates ??
      (typeof store.lat === 'number' && typeof store.lng === 'number'
        ? { lat: store.lat, lng: store.lng }
        : undefined),
    tableNumber: noteText(data.tableNumber),
    status,
    ...(reasons.length > 0 ? { quarantineReason: reasons.join('; ') } : {}),
    paymentMethod: paymentMethod as Order['paymentMethod'],
    paymentStatus: paymentStatus as Order['paymentStatus'],
    // Refund state is written by the payments backend, never derived here.
    // Analytics must be able to exclude refunded money without re-reading the
    // raw doc, so the real field names are carried through verbatim.
    ...(typeof data.refundStatus === 'string'
      ? { refundStatus: data.refundStatus }
      : {}),
    ...(typeof data.refundAmount === 'number' && Number.isFinite(data.refundAmount)
      ? { refundAmount: data.refundAmount }
      : {}),
    ...(typeof data.refundedTotalPaise === 'number' &&
    Number.isFinite(data.refundedTotalPaise) &&
    data.refundedTotalPaise > 0
      ? { refundedTotalPaise: data.refundedTotalPaise }
      : {}),
    // Gateway payment id for the refund API (normalized from payment.*).
    razorpayPaymentId: resolveGatewayPaymentId(data),
    petpoojaOrderId: data.petpoojaOrderId ?? petpoojaDetails.posOrderId,
    petpoojaSyncStatus: petpoojaSyncStatus as Order['petpoojaSyncStatus'],
    ...(data.petpoojaResolution === 'printed' || data.petpoojaResolution === 'retry'
      ? { petpoojaResolution: data.petpoojaResolution as Order['petpoojaResolution'] }
      : {}),
    // Dead-letter flag survives normalization so the resolver prompt and the
    // failed label can key on it (server writes `failed` + `kotSyncFailed`).
    ...(data.kotSyncFailed === true ? { kotSyncFailed: true } : {}),
    porterOrderId: data.porterOrderId,
    deliveryStatus: data.deliveryStatus,
    // Server-written rebook flag must survive normalization or rider-cancelled
    // tickets lose their dispatch-bucket signal on the partner board.
    ...(data.needsRebook === true ? { needsRebook: true } : {}),
    // Dispatch fields are server-written and must survive normalization.
    ...(typeof data.dispatchProvider === 'string'
      ? { dispatchProvider: data.dispatchProvider }
      : {}),
    ...(typeof data.dispatchType === 'string' ? { dispatchType: data.dispatchType } : {}),
    ...(typeof data.dispatchOrderId === 'string'
      ? { dispatchOrderId: data.dispatchOrderId }
      : {}),
    ...(typeof data.dispatchProviderCancel === 'string'
      ? { dispatchProviderCancel: data.dispatchProviderCancel }
      : {}),
    // Dispatch lifecycle truth read by riderEvidence / PorterDispatchCard
    // (manual_pending and dispatch_failed park the order for a staff decision;
    // 'dispatched' is the booking-settled half of live-courier evidence).
    // Dropping it during normalization made a reloaded order look un-dispatched.
    ...(typeof data.dispatchStatus === 'string'
      ? { dispatchStatus: data.dispatchStatus }
      : {}),
    // Carrier-webhook reason the order was parked for rebook/manual review.
    ...(typeof data.rebookTrigger === 'string'
      ? { rebookTrigger: data.rebookTrigger }
      : {}),
    ...(typeof data.riderCancellationReason === 'string'
      ? { riderCancellationReason: data.riderCancellationReason }
      : {}),
    ...(typeof data.borzoOrderId === 'string' ? { borzoOrderId: data.borzoOrderId } : {}),
    ...(typeof data.shadowfaxOrderId === 'string'
      ? { shadowfaxOrderId: data.shadowfaxOrderId }
      : {}),
    ...(data.dispatchAcceptOverdue === true ? { dispatchAcceptOverdue: true } : {}),
    ...(data.dispatchCancelAlert && typeof data.dispatchCancelAlert === 'object'
      ? { dispatchCancelAlert: data.dispatchCancelAlert }
      : {}),
    ...(data.dispatchPendingCancel && typeof data.dispatchPendingCancel === 'object'
      ? { dispatchPendingCancel: data.dispatchPendingCancel }
      : {}),
    ...(typeof data.hasLiveCourierBooking === 'boolean'
      ? { hasLiveCourierBooking: data.hasLiveCourierBooking }
      : {}),
    riderName: data.riderName,
    riderPhone: data.riderPhone,
    riderVehicleNumber: data.riderVehicleNumber,
    // Tracking truth from either writer: the server stamps the top-level
    // riderTrackingUrl AND the nested delivery.trackingUrl. Keeping only the
    // top-level field left "Live GPS Tracking" dark whenever the nested one
    // was the one set. The nested value is normalized into the same field.
    riderTrackingUrl:
      firstNonBlank(
        data.riderTrackingUrl,
        (data.delivery as Record<string, any> | undefined)?.trackingUrl
      ) || undefined,
    kotPrinted: data.kotPrinted,
    kotPrintedAt: data.kotPrintedAt,
    cancellationReason: data.cancellationReason,
    specialInstructions: noteText(data.specialInstructions ?? data.notes),
    // DEV fixture marker (Runbook §8). Passed through verbatim, never
    // inferred: the server never writes it, and the KDS alarm path excludes
    // flagged rows while still rendering them. A forged flag requires a
    // Firestore orders write, which is already a larger compromise.
    ...(data.isDemoSeed === true ? { isDemoSeed: true } : {}),
    createdAt,
    updatedAt,
  };
}

/**
 * The courier tracking link an order can prove, from the normalized
 * `riderTrackingUrl` or a raw nested `delivery.trackingUrl` (docs read before
 * normalization, seed data). Callers must still gate the result through
 * isSafeTrackingUrl before rendering it as a link.
 */
export function resolveOrderTrackingUrl(
  order: Order | Record<string, any> | null | undefined,
): string | null {
  const o = order as Record<string, any> | null | undefined;
  if (!o) return null;
  for (const candidate of [o.riderTrackingUrl, o.delivery?.trackingUrl]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

/** The server's tax-model stamp as Partner reads it. */
export type OrderTaxModel = 'exclusive' | 'inclusive';

/** The GST row a Partner money surface must print for these totals. */
export interface GstDisplay {
  /** Row label: "GST (5%)" (ADDED at checkout) or "Incl. GST (5%)" (inside the price). */
  label: string;
  /** The GST money to print, in rupees. */
  amount: number;
  /** True when `amount` must be ADDED to the components to reach the total. */
  added: boolean;
}

function finiteNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * GST display truth for ANY Partner totals shape (contract `Order`,
 * `CartTotals`, a raw doc's totals).
 *
 * New orders (`taxModel: "exclusive"`, owner decision 2026-12-16) exclude GST
 * from the menu price and ADD 5% at checkout on the net food plus the packaging
 * fee. That GST is part of the grand total, so a row inside the total math must
 * say "GST (5%)" and must be part of the component sum — printing "included"
 * (or leaving the row out) is what made every new invoice fail Partner's own
 * reconciliation and understate the tax actually charged.
 *
 * Legacy orders carry no stamp: their GST is already inside the prices, so the
 * row keeps the inclusive wording and must never be added again.
 */
export function gstDisplayFor(
  input:
    | {
        taxModel?: unknown;
        foodGst?: unknown;
        packagingGst?: unknown;
        tax?: unknown;
        taxes?: unknown;
      }
    | null
    | undefined,
): GstDisplay {
  const exclusive = input?.taxModel === 'exclusive';
  const declared = finiteNum(input?.tax) ?? finiteNum(input?.taxes) ?? 0;
  if (!exclusive) {
    return { label: 'Incl. GST (5%)', amount: declared, added: false };
  }
  const foodGst = finiteNum(input?.foodGst);
  const packagingGst = finiteNum(input?.packagingGst);
  // The pricing engine writes both halves. A doc that stamped the model but
  // lost the split still carries the authoritative GST total, so fall back to
  // it instead of printing a 0 tax row. A HALF split is not a split: summing
  // {packagingGst: 1} alone would print ₹1 against a ₹25 tax line, so exactly
  // one half present also falls back to the declared total.
  const split =
    foodGst !== null && packagingGst !== null
      ? Math.round((foodGst + packagingGst) * 100) / 100
      : null;
  return { label: 'GST (5%)', amount: split ?? declared, added: true };
}

/** True only for a server-attested completed/captured/paid payment status. */
export function isCompletedPaymentStatus(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const v = value.trim().toLowerCase();
  return v === 'completed' || v === 'paid' || v === 'captured';
}

/**
 * Honest walk-in receipt copy. Counter-UPI returns `paymentStatus:
 * 'completed'` at runtime even though older receipt types typed it as the
 * literal `'pending'` — never toast "Payment pending" for collected money.
 */
export function walkInPaymentNotice(
  receipt: { paymentStatus?: unknown } | null | undefined,
): string {
  return isCompletedPaymentStatus(receipt?.paymentStatus)
    ? 'Payment completed.'
    : 'Payment pending.';
}

export interface RawOrderDoc {
  id: string;
  data: Record<string, any>;
}

export interface KdsIngestionGate {
  /** Issue the next generation token for a started read/fetch. */
  next: () => number;
  /** Whether a generation token is still the newest one (stale merges drop). */
  isCurrent: (token: number) => boolean;
}

/**
 * STRESS SWEEP 2026-10-24 (H1): order views that merge an async alias fetch
 * into a live snapshot ran unsequenced — a SLOWER earlier fetch could resolve
 * AFTER a newer snapshot and clobber the view with stale order states (a
 * bumped ticket reappearing in 'pending' during a rush). The gate is the
 * latest-wins seam shared by the KDS makeline and the Control Room board:
 * every merge checks in before touching state.
 */
export const createKdsIngestionGate = (): KdsIngestionGate => {
  let latest = 0;
  return {
    next: () => ++latest,
    isCurrent: (token: number) => token === latest,
  };
};

/**
 * Capability required to issue the legacy store-only order read.
 *
 * `orders` rules (root `firestore.rules:390-395`) grant a read only to the
 * order's own customer/user or to `ownsBranch(resource.data.branchId)`. The
 * alias query below has NO `branchId` predicate — it selects by `store.id` — so
 * only a brand-wide reader (`isAdmin()` = brand_owner | developer) can ever
 * satisfy the rules with it. For everyone else the request is refused outright:
 * rules are not filters, so issuing it is a guaranteed `permission-denied` on
 * every snapshot, not a silently narrow result.
 *
 * `support` / `regional_manager` are NOT included. They appear in
 * `branchScope.GLOBAL_ROLES` for SELECTION visibility only; that list is not a
 * licence for a brand-wide order read, and treating it as one is precisely the
 * bug this capability removes.
 *
 * This is a client hint that decides whether to ASK. The server rules remain the
 * only authority — `fetchAliasedStoreOrders` still surfaces a denial it
 * receives, so a wrong hint can never be mistaken for "no linked orders".
 */
const ALIAS_STORE_READ_ROLES: readonly string[] = ['brand_owner', 'developer'];

/** May this captured role issue the store.id-only legacy read? Fails closed. */
export function canReadAliasedStoreOrders(role: string | null | undefined): boolean {
  if (!role) return false;
  return ALIAS_STORE_READ_ROLES.includes(role);
}

/** The captured authorisation of the caller that is about to read. */
export interface AliasStoreReadCapability {
  /** Role captured by the caller FOR THIS READ (never a global-role test). */
  role: string | null | undefined;
  /**
   * Optional server-side page bound (Firestore `limit()`), in documents.
   *
   * Absent/invalid = legacy UNBOUNDED read (kept for callers whose contract
   * really is "every linked doc", e.g. analytics over a fixed period).
   * Polling callers MUST pass a bound — `useOrders` passes the same
   * OPEN_ORDER_PAGE_SIZE as its direct read — and must treat a returned page
   * of exactly `limit` docs as possibly capped (see `pageWasCapped`), never
   * as a complete set. A failed bounded read still rejects: bounding the
   * read must not turn a denial back into a silent empty result.
   */
  limit?: number;
}

/**
 * The effective page bound for an alias read, or null for unbounded.
 * Only a finite positive number binds (floored); 0/negative/NaN/Infinity is
 * a caller bug and fails OPEN to the legacy unbounded shape rather than
 * silently asking Firestore for `limit(0)` and reporting "no orders".
 */
export function resolveAliasStorePageLimit(
  capability: AliasStoreReadCapability | null | undefined,
): number | null {
  const raw = capability?.limit;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return Math.floor(raw);
}

/**
 * Fetch Delivery-shaped docs for branch-scoped views.
 *
 * `where('branchId', 'in', …)` never matches Delivery docs (they carry the
 * store id nested at `store.id`), so scoped views run this second query and
 * merge the results. Zero Firestore reads when no linked stores exist — and
 * zero reads for a caller whose captured role cannot prove brand-wide access,
 * which is why `capability` is REQUIRED rather than an optional grant.
 * Deliberately no `orderBy` (avoids a composite index and the missing
 * `createdAt` field on Delivery docs) — callers sort client-side.
 * A caller that polls (useOrders every 30s) passes `capability.limit` so the
 * read is bounded server-side by the same page size as the direct read; a
 * full bounded page is a DISCLOSURE (`pageWasCapped`), not completeness.
 * Any read failure rejects to the caller — this helper never swallows it.
 */
export async function fetchAliasedStoreOrders(
  db: Firestore,
  branchIds: string[],
  capability: AliasStoreReadCapability
): Promise<RawOrderDoc[]> {
  // Refuse BEFORE mapping: a caller without the capability must not even build
  // the predicate, so there is nothing to accidentally send later.
  if (!canReadAliasedStoreOrders(capability?.role)) return [];
  const storeIds = deliveryStoreIdsForBranches(branchIds);
  if (storeIds.length === 0) return [];
  const pageLimit = resolveAliasStorePageLimit(capability);
  // Firestore's `in` accepts at most 10 values. The old `.slice(0, 10)` silently
  // dropped every linked store past the tenth, so a brand scope with 11 links
  // lost a whole outlet's Delivery docs with no signal. Query in chunks and
  // merge instead.
  const rows: RawOrderDoc[] = [];
  // A caller-supplied page bound is GLOBAL across the chunks, not per chunk:
  // multiplying it by the chunk count would both over-read and break the
  // callers' `pageWasCapped(rows.length)` disclosure (a full page must come
  // back exactly `limit` long). Spend the budget chunk by chunk and stop once
  // it is exhausted; the truncated result is then disclosed by the caller.
  let remaining = pageLimit;
  for (let index = 0; index < storeIds.length; index += FIRESTORE_IN_LIMIT) {
    const chunk = storeIds.slice(index, index + FIRESTORE_IN_LIMIT);
    const base = query(collection(db, 'orders'), where('store.id', 'in', chunk));
    const bounded = remaining === null ? base : query(base, limit(Math.max(1, remaining)));
    const snap = await getDocs(bounded);
    snap.docs.forEach((d) => rows.push({ id: d.id, data: d.data() as Record<string, any> }));
    if (remaining !== null) {
      remaining -= snap.docs.length;
      if (remaining <= 0) break;
    }
  }
  return rows;
}

/** Sort key both apps' timestamps satisfy (ISO string, Timestamp, or number). */
export function orderDocTimeMs(data: Record<string, any>): number {
  const v = data.createdAt ?? data.placedAt ?? data.updatedAt ?? 0;
  try {
    if (v && typeof (v as any).toMillis === 'function') return (v as any).toMillis();
    if (v && typeof (v as any).toDate === 'function') return +(v as any).toDate();
    const t = new Date(v as any).getTime();
    return Number.isFinite(t) ? t : 0;
  } catch {
    return 0;
  }
}
