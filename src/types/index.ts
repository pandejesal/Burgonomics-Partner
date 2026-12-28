import type { Timestamp } from 'firebase/firestore';

// User types
export type UserRole =
  | 'brand_owner'
  | 'developer'
  | 'support'
  | 'regional_manager'
  | 'branch_owner'
  | 'branch_staff'
  | 'customer';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  branchIds: string[];
  cityIds: string[];
  phone: string;
  avatar?: string;
  createdAt: Timestamp;
}

// Branch & Future Store types
export type BranchStatus = 'active' | 'inactive' | 'coming_soon';
export type AcceptingOrdersStatus = 'open' | 'busy' | 'closed';

export interface Branch {
  id: string;
  name: string;
  city: string;
  address: string;
  phone: string;
  active: boolean;
  status?: BranchStatus;
  acceptingOrdersStatus?: AcceptingOrdersStatus;
  /** Staff close in force (rule C); only a staff reopen clears it. */
  storeStatusOverride?: boolean;
  /**
   * Who stamped the close: `"manual"` (staff) vs `"petpooja"` (POS-owned).
   * A petpooja-sourced close is NOT a staff close — see operatingGate.ts.
   * Absent on legacy docs (reads as staff, fail closed).
   */
  storeStatusSource?: string;
  prepTimeMinutes?: number;
  deliveryRadiusKm?: number;
  announcementBanner?: string;
  expectedLaunchDate?: string;
  bannerImage?: string;
  /**
   * @deprecated SEC-11: the POS / Route identifiers moved OUT of `branches/*`
   * into the brand-only `branch_secrets/{branchId}` document, because every
   * operator role can read the branch directory. Keep the field only so a
   * legacy document or an update PAYLOAD can be typed: never read it from a
   * branch document, and `useBranches.updateBranchSettings` strips it from the
   * branches write and routes it to `branch_secrets` (brand roles only).
   * Read it through `@/utils/branchSecrets` instead.
   */
  petpoojaStoreId?: string;
  /**
   * @deprecated SEC-11: Razorpay Route per-order transfers are RETIRED and no
   * reader exists in functions/src. It is never migrated, read or written —
   * do not reintroduce an account-id field anywhere in Partner.
   */
  razorpayAccountId?: string;
  /**
   * @deprecated Commercial terms are brand-only and live in
   * `branch_secrets/{branchId}` — they are NEVER written to `branches/*`
   * (readable by every operator role) and will be REMOVED from the branch
   * document. Do not read this from a branch document; read the fee through
   * `@/utils/branchSecrets` (brand roles only). Kept only so legacy
   * documents and in-flight payloads still typecheck.
   * RETIRED: the flat ₹2,500/month fee is gone (franchise settlement is the
   * server month-end statement). Nothing writes this and settlement ignores it.
   */
  monthlyFee?: number;
  allowComingSoonSubscribers?: boolean;
  subscribersCount?: number;
  coordinates: {
    lat: number;
    lng: number;
  };
  operatingHours?: {
    open: string;
    close: string;
  };
  createdAt: Timestamp;
  updatedAt?: Timestamp;
}

// Order types
export type OrderStatus =
  | 'pending'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled'
  // Quarantine bucket for docs with an unrecognized status or corrupt shape.
  // Fail-closed: quarantined orders never appear as fresh pending work.
  | 'quarantine';

export type OrderType = 'delivery' | 'takeaway' | 'dinein';

export interface OrderItem {
  itemId: string;
  petpoojaItemId: string;
  name: string;
  quantity: number;
  price: number;
  specialInstructions?: string;
  /**
   * Kitchen-facing add-ons (extra sauce, cheese burst, bun swaps, …),
   * already coerced to display strings by `normalizeOrderDoc`. Carried on
   * the contract so the KDS card and the KOT slip can both render them —
   * normalizing them away made every customized burger print plain.
   */
  modifiers?: string[];
}

export interface Order {
  id: string;
  customerId: string;
  /**
   * Auth UID of the customer (delivery orders) or the creating staff operator
   * (counter/walk-in orders). firestore.rules orders create accepts
   * `customerId == auth.uid || userId == auth.uid`; counter orders keep the
   * `cust_walkin` sentinel customerId, so they MUST stamp this instead.
   */
  userId?: string;
  customerName: string;
  customerPhone: string;
  branchId: string;
  branchName?: string;
  city?: string;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  deliveryFee: number;
  /**
   * SERVER tax-model stamp (owner decision 2026-12-16). `"exclusive"` = menu
   * prices EXCLUDE GST and 5% is ADDED at checkout on the net food and the
   * packaging fee, so `tax` is ADDITIVE to `subtotal`. Absent = legacy
   * GST-inclusive order, where `tax` is the share already inside the prices.
   * Carried verbatim from the doc: a surface that printed "included" for an
   * exclusive order told staff the tax was already billed when it was not.
   */
  taxModel?: 'exclusive' | 'inclusive';
  /** 5% GST ADDED on the food (exclusive orders), rupees. */
  foodGst?: number;
  /** 5% GST ADDED on the packaging fee (exclusive orders), rupees. */
  packagingGst?: number;
  /** SERVER-resolved pre-GST packaging fee (rupees), as charged. */
  packagingFee?: number;
  /** SERVER-resolved discount / coupon deduction (rupees), when present. */
  discount?: number;
  /**
   * Backend-written on a cash delivery order whose courier quote could not be
   * verified. Display-only: staff must confirm the fee before collecting cash.
   */
  deliveryFeeUnverified?: boolean;
  /**
   * Server-stamped top-level stream marker (F8): `"razorpay"` for a captured
   * gateway payment. Client-written `paymentMethod`/`paymentStatus` prove
   * nothing, so analytics and badges treat any other value as unpaid/cash.
   */
  paymentChannel?: string;
  total: number;
  orderType: OrderType;
  deliveryAddress?: Address;
  /** Store/branch origin snapshot — Delivery writes nested coords here. */
  store?: { id?: string; name?: string; address?: string; lat?: number; lng?: number };
  /** Explicit kitchen coords for route origin (wins over `store`). */
  branchCoordinates?: { lat: number; lng: number };
  tableNumber?: string;
  status: OrderStatus;
  paymentMethod: 'razorpay' | 'cod' | 'upi';
  paymentStatus: 'pending' | 'completed' | 'failed';
  // Refund truth as written by the payments backend (razorpay.service /
  // webhookHandler). 'refunded' is terminal (full), 'partially_refunded' keeps
  // the remainder billable; `refundedTotalPaise` is the cumulative amount.
  refundStatus?: string;
  /** Rupees refunded by the latest request; null on a full-amount intent. */
  refundAmount?: number | null;
  refundedTotalPaise?: number;
  /**
   * Gateway payment id (Razorpay `pay_…`) carried through normalization.
   * Refund release needs this id; dropping it during normalization made the
   * cancel-and-refund action unable to ever call the refund API.
   */
  razorpayPaymentId?: string;
  petpoojaOrderId?: string;
  petpoojaStatus?: 'synced' | 'failed' | 'pending' | 'pending_retry' | 'not_applicable';
  petpoojaSyncStatus?:
    | 'synced'
    | 'failed'
    | 'pending'
    | 'pending_retry'
    | 'not_applicable'
    // Ambiguous KOT: the push may be at the POS, or the POS accepted it without
    // an id. Never "pending" — staff must confirm the print (P1-K).
    | 'accepted_unconfirmed';
  /**
   * The staff answer recorded by POST /petpooja/resolveKot:
   * `printed` (the kitchen has the ticket) or `retry` (it did not print).
   */
  petpoojaResolution?: 'printed' | 'retry';
  /**
   * Server-written dead-letter flag: KOT retries exhausted (`failed` +
   * `kotSyncFailed`). Staff must retry the push or confirm it printed via
   * POST /petpooja/resolveKot; carried through normalization verbatim.
   */
  kotSyncFailed?: boolean;
  porterOrderId?: string;
  deliveryStatus?:
    | 'dispatched'
    | 'in_transit'
    | 'delivered'
    | 'rider_cancelled'
    | 'no_riders_available'
    | 'manually_assigned';
  // True when Porter driver cancelled or no driver was found (delivery_porter.md §4).
  // Server writes this alongside deliveryStatus 'rider_cancelled' — gates the
  // no-driver rebook alert card and the /porter/rebook guard.
  needsRebook?: boolean;
  riderCancellationReason?: string;
  riderName?: string;
  riderPhone?: string;
  riderVehicleNumber?: string;
  riderTrackingUrl?: string;
  // Dispatch truth written by the server. normalizeOrderDoc must carry these
  // through: stripping them left the 8-minute accept-overdue card, the
  // pending-cancel warning and Borzo/Shadowfax booking evidence dark.
  dispatchProvider?: string;
  dispatchType?: string;
  dispatchOrderId?: string;
  /**
   * Provider-cancel proof written by /dispatch/cancel, /dispatch/cancel/confirm
   * and the dashboard-cancel lane ('manual-required', 'confirmed',
   * 'confirmed-by-staff'). riderEvidence must see it to stop treating a
   * released-but-unconfirmed booking as a live rider.
   */
  dispatchProviderCancel?: string;
  /**
   * Server dispatch lifecycle: 'dispatched' | 'dispatch_failed' |
   * 'manual_pending' (and future values). riderEvidence reads it to prove a
   * settled booking or a deliberate park; normalization must carry it.
   */
  dispatchStatus?: string;
  /**
   * Carrier-webhook reason an order was parked for rebook / manual review
   * ('customer_cancelled', 'returned_to_seller', …). PorterDispatchCard's
   * manual-review containment keys on it.
   */
  rebookTrigger?: string;
  borzoOrderId?: string;
  shadowfaxOrderId?: string;
  dispatchAcceptOverdue?: boolean;
  dispatchCancelAlert?: unknown;
  dispatchPendingCancel?: unknown;
  hasLiveCourierBooking?: boolean;
  kotPrinted?: boolean;
  kotPrintedAt?: Timestamp;
  cancellationReason?: string;
  specialInstructions?: string;
  // Set when status resolved to 'quarantine' — machine-readable reason for
  // the review banner. Never shown as fresh kitchen/dispatch work.
  quarantineReason?: string;
  /**
   * DEV-only fixture marker (Runbook §8). Seed rows from `demoSeedOrders()`
   * carry this so the KDS alarm path can exclude them: a demo ticket must
   * render on the board but must never chime or arm the repeating alarm.
   * Server documents never carry it.
   */
  isDemoSeed?: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

// Customer CRM types
export interface Address {
  id: string;
  label: string;
  full: string;
  lat: number;
  lng: number;
  isDefault: boolean;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email: string;
  photoUrl?: string;
  addresses: Address[];
  loyaltyPoints: number;
  totalOrders?: number;
  totalSpend?: number;
  averageOrderValue?: number;
  favoriteBranchId?: string;
  favoriteBranchName?: string;
  favoriteCity?: string;
  segment?: 'VIP' | 'Regular' | 'New' | 'At-Risk';
  lastOrderDate?: Timestamp | string;
  createdAt: Timestamp;
}

// Chat types
export type ChatType = 'branch_channel' | 'direct_dm';

export interface ChatMessage {
  id: string;
  chatId: string;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
  senderAvatar?: string;
  text: string;
  imageUrl?: string;
  orderReference?: {
    orderId: string;
    customerName: string;
    total: number;
    status: string;
  };
  ticketReference?: {
    ticketId: string;
    title: string;
    priority: string;
  };
  createdAt: Timestamp;
  readBy?: string[];
}

export interface ChatThread {
  id: string;
  type: ChatType;
  title: string;
  branchId?: string;
  branchName?: string;
  participantIds: string[];
  participantNames: Record<string, string>;
  lastMessageText?: string;
  lastMessageSender?: string;
  lastMessageAt?: Timestamp;
  unreadCount?: number;
  createdAt: Timestamp;
}

// Ticket & Issue types
export type TicketCategory =
  | 'pos_sync'
  | 'app_bug'
  | 'hardware_printer'
  | 'inventory_stock'
  | 'customer_escalation'
  | 'payment_refund'
  | 'other';

export type TicketPriority = 'urgent' | 'high' | 'medium' | 'low';
export type TicketStatus = 'open' | 'in_progress' | 'escalated' | 'resolved' | 'closed';

export type TicketType = TicketCategory;

export interface TicketComment {
  id: string;
  authorId: string;
  authorName: string;
  authorRole: UserRole;
  text: string;
  createdAt: Timestamp;
}

export interface Ticket {
  id: string;
  ticketNumber?: string;
  title: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  escalationLevel?: string;
  assignedToTier?: string;
  branchId: string;
  branchName?: string;
  city?: string;
  raisedById: string;
  raisedByName: string;
  raisedByRole: UserRole;
  category: TicketCategory;
  priority: TicketPriority;
  message: string;
  orderId?: string;
  status: TicketStatus;
  assignedTo?: any;
  assignedToName?: string;
  resolvedById?: string;
  resolvedByName?: string;
  resolvedAt?: Timestamp;
  resolution?: string;
  resolutionNotes?: string;
  attachments?: string[];
  comments?: TicketComment[];
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

// Menu types
export interface MenuCategory {
  id: string;
  name: string;
  sortOrder: number;
  active: boolean;
}

export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: number;
  /** True when the source price was missing/non-numeric/non-finite/negative (price is NaN, item unavailable — never ₹0). */
  priceInvalid?: boolean;
  /** Outlet the product belongs to (present on aggregated All Outlets reads). */
  branchId?: string;
  categoryId: string;
  category?: string;
  image?: string;
  available?: boolean;
  isAvailable?: boolean;
  inStock?: boolean;
  /**
   * Separate from canonical `inStock` (strict `=== true`, as customer/money
   * paths read it): true only when a sibling field (`isAvailable`/`available`)
   * explicitly disables the item. Effective availability is
   * `inStock === true && !explicitlyDisabled`.
   */
  explicitlyDisabled?: boolean;
  veg?: boolean;
  isVeg?: boolean;
  /** True only when the raw product doc carried a boolean veg field; display `isVeg` defaults unknown to true. */
  vegKnown?: boolean;
  /** Server-owned stock version reflected from the product doc / POS ACK; never client-written. */
  stockVersion?: number;
  isJain?: boolean;
  isBestSeller?: boolean;
  petpoojaItemId?: string;
  eightSixDuration?: string;
  eightSixReason?: string;
  disabledUntil?: Timestamp | null;
  isCombo?: boolean;
  originalPrice?: number;
  comboComponents?: any;
  lastSyncedAt?: Timestamp;
}

// Notification types
export type NotificationType = 'order' | 'ticket' | 'chat' | 'system';

export interface Notification {
  id: string;
  userId: string;
  title: string;
  message: string;
  type: NotificationType;
  targetId?: string;
  read: boolean;
  readAt?: Timestamp;
  createdAt: Timestamp;
}

