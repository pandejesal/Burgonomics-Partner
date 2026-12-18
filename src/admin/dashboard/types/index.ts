/**
 * Outcome of one bounded Firestore read. Failure and truncation are states of
 * their own: an empty `rows` list with `available: false` is NOT a measured
 * zero, and `capped: true` means the page hit its limit so any total derived
 * from it is a lower bound.
 */
export interface BoundedRead<T> {
  rows: T[];
  available: boolean;
  capped: boolean;
  /**
   * Rows that carry no usable timestamp (W11-R3-F13). They are excluded from
   * every time window instead of being stamped with the read time; the count
   * is disclosed so the exclusion is visible.
   */
  undatedCount?: number;
}

/** Same contract for a single bounded count. */
export interface BoundedCount {
  count: number;
  available: boolean;
  capped: boolean;
}

export interface DashboardCounts {
  ordersLast24h: number;
  ordersActive: number;
  paymentsCapturedLast24h: number;
  refundsPendingCount: number;
  petpoojaWebhooksPending: number;
  paymentWebhooksPending: number;
  storesActive: number;
  /** false = the source read failed (or this role cannot read it): the value is not a measured zero. */
  paymentsAvailable: boolean;
  refundsAvailable: boolean;
  paymentBacklogAvailable: boolean;
  petpoojaBacklogAvailable: boolean;
  /** false = the store directory read failed: `storesActive` is not a measured zero. */
  storesAvailable: boolean;
  /** true = the source page hit its cap: the value is a lower bound. */
  paymentsCapped: boolean;
  refundsCapped: boolean;
  paymentBacklogCapped: boolean;
  petpoojaBacklogCapped: boolean;
  ordersCapped: boolean;
  /** true = the store directory page hit its cap: `storesActive` is a lower bound. */
  storesCapped: boolean;
  /** Captured payments that carry no recorded time: excluded from the 24h count. */
  paymentsUndatedCount?: number;
  /** Refunds that carry no recorded time: excluded from time-window totals. */
  refundsUndatedCount?: number;
}

export interface RevenueSummary {
  totalRevenuePaise: number;
  netRevenuePaise: number;
  refundsPaise: number;
  orderCount: number;
  aov: number;
  /** true = the orders page hit its cap: every figure here is a lower bound. */
  ordersCapped: boolean;
  /** false = the refund ledger read failed: refundsPaise is not a measured zero. */
  refundsAvailable: boolean;
  /** true = the refund page hit its cap: refundsPaise is a lower bound. */
  refundsCapped: boolean;
}

export interface OrderStatusBreakdown {
  status: string;
  count: number;
}

export interface TopProduct {
  productId: string;
  name: string;
  units: number;
  revenuePaise: number;
}

export interface CustomerInsight {
  newCustomers: number;
  returningCustomers: number;
  totalActive: number;
  /**
   * Accounts with no recorded creation time (F5). They cannot be placed in
   * either age cohort but are still counted in `totalActive`, so the widget
   * discloses them instead of leaving the percentages silently short.
   * Absent when zero.
   */
  undatedAccounts?: number;
}

export interface QueueStats {
  name: string;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: boolean;
}

export interface MenuSyncLog {
  id: string;
  storeId: string | null;
  syncType: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
  version: string | null;
  itemsCreated: number;
  itemsUpdated: number;
  itemsDeleted: number;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SystemHealthInfo {
  status: "up" | "down";
  latency?: number;
  message?: string;
}

export interface SystemHealthResponse {
  status: "ok" | "error" | "shutting_down" | "standby";
  info?: Record<string, SystemHealthInfo>;
  error?: Record<string, any>;
  details?: Record<string, SystemHealthInfo>;
}

export interface PetpoojaSyncHealth {
  status: "standby" | "connected" | "disconnected";
  connected: boolean;
  message: string;
  api?: "up" | "down";
  webhooks?: "up" | "down";
  circuitBreaker?: "OPEN" | "CLOSED";
  lastSyncAt?: string | null;
}

export interface StoreResponse {
  id: string;
  name: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
  phone?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /**
   * Operating state derived from the real customer gate (`isOpen`) and the
   * staff-close markers. `UNKNOWN` means no store document has ever carried a
   * readable state — it is never rounded up to OPEN.
   */
  status: StoreStatus;
  turnOnAt?: string | null;
  /** null = the document never carried a prep estimate (never a fabricated 15). */
  minPrepMinutes?: number | null;
  /** null = the document never carried a distance (never a fabricated 0). */
  distanceKm?: number | null;
}

export type StoreStatus = "OPEN" | "CLOSED" | "PAUSED" | "UNKNOWN";

export interface PaymentStats {
  id: string;
  orderId: string;
  amountPaise: number;
  currency: string;
  gateway: string;
  gatewayPaymentId?: string;
  status: "PENDING" | "CAPTURED" | "FAILED" | "REFUNDED";
  /** null = no time was recorded (never the read time). */
  capturedAt?: string | null;
  /** null = no time was recorded (never the read time). */
  createdAt: string | null;
}

export interface RefundStats {
  id: string;
  /** The order this refund settles — carried so store-scoped counts can filter. */
  orderId?: string;
  paymentId: string;
  amountPaise: number;
  status: "PENDING" | "COMPLETED" | "FAILED";
  reason?: string;
  /** Request time (the row was created); null when none was recorded. */
  createdAt: string | null;
  /** Settlement time, written when the gateway finishes the refund. */
  completedAt?: string;
}

export interface DuplicatePayment {
  orderId: string;
  count: number;
}
