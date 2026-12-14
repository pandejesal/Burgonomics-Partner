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
  realtimeSessionsActive: number;
  storesActive: number;
  /** false = the source read failed (or this role cannot read it): the value is not a measured zero. */
  paymentsAvailable: boolean;
  refundsAvailable: boolean;
  paymentBacklogAvailable: boolean;
  petpoojaBacklogAvailable: boolean;
  /** true = the source page hit its cap: the value is a lower bound. */
  paymentsCapped: boolean;
  refundsCapped: boolean;
  paymentBacklogCapped: boolean;
  petpoojaBacklogCapped: boolean;
  ordersCapped: boolean;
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

export interface AuditLogEntry {
  id: string;
  actorId?: string;
  actorEmail?: string;
  actorName?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: any;
  ipAddress?: string;
  createdAt: string;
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
  status: "OPEN" | "CLOSED" | "PAUSED";
  turnOnAt?: string | null;
  minPrepMinutes?: number | null;
  distanceKm?: number;
}

export interface PaymentStats {
  id: string;
  orderId: string;
  amountPaise: number;
  currency: string;
  gateway: string;
  gatewayPaymentId?: string;
  status: "PENDING" | "CAPTURED" | "FAILED" | "REFUNDED";
  capturedAt?: string;
  createdAt: string;
}

export interface RefundStats {
  id: string;
  paymentId: string;
  amountPaise: number;
  status: "PENDING" | "COMPLETED" | "FAILED";
  reason?: string;
  /** Request time (the row was created). */
  createdAt: string;
  /** Settlement time, written when the gateway finishes the refund. */
  completedAt?: string;
}

export interface DuplicatePayment {
  orderId: string;
  count: number;
}
