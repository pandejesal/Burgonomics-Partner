import type { Store } from "@/features/stores/models/Store";

export interface RichStoreHours {
  open: string;
  close: string;
  secondShiftOpen?: string;
  secondShiftClose?: string;
  closed?: boolean;
}

export interface WeeklySchedule {
  monday: RichStoreHours;
  tuesday: RichStoreHours;
  wednesday: RichStoreHours;
  thursday: RichStoreHours;
  friday: RichStoreHours;
  saturday: RichStoreHours;
  sunday: RichStoreHours;
}

export interface StaffMember {
  id: string;
  name: string;
  role: "Manager" | "Assistant Manager" | "Chef" | "Cashier" | "Delivery";
  phone: string;
  email: string;
  isOnline: boolean;
}

export interface StoreDocument {
  id: string;
  name: string;
  type: "GST" | "FSSAI" | "License" | "Agreement" | "Insurance" | "PDF";
  expiryDate: string;
  status: "active" | "expiring" | "expired";
}

// P0-3 honesty: server-owned Petpooja link state. A store that was never
// linked/synced is "unknown" — never "active", never "failed".
export type WebhookStatus = "active" | "failed" | "disabled" | "unknown";
export type CircuitBreakerState = "closed" | "open";

/**
 * Admin store directory record.
 *
 * Deliberately NOT `extends Store`: the customer `Store` model requires numeric
 * `lat`/`lng` for real geo math, while this admin view must be able to say
 * "not pinned yet". Intersecting with `Omit` keeps every other Store field
 * enforced while widening ONLY the two coordinates. The alternative was
 * persisting `NaN` (parseFloat of a blank input), which renders as the literal
 * string "NaN" and makes the customer directory silently drop the outlet.
 */
export interface RichStore
  extends Omit<
    Store,
    | "lat"
    | "lng"
    | "etaMinutes"
    | "pickupEtaMinutes"
    | "deliveryFee"
    | "deliveryRadiusKm"
  > {
  lat: number | null;
  lng: number | null;
  /**
   * null = no operator-configured value exists. A newly registered outlet must
   * not persist an invented operational default (30 min ETA, ₹29 fee, 5 km
   * radius …) that later reads as if an operator had set it.
   */
  etaMinutes: number | null;
  /** Absent/null = no operator-configured value (never an invented default). */
  pickupEtaMinutes?: number | null;
  deliveryFee?: number | null;
  richHours: WeeklySchedule;
  // null until the operator actually provides contact details — the create
  // path must not invent @burgonomics.com addresses or manager names.
  email: string | null;
  managerName: string | null;
  managerPhone: string | null;

  // Staff-close provenance (server-owned): `"petpooja"` means POS-owned, not
  // a staff close — see operatingGate.ts. Absent = legacy staff (fail closed).
  storeStatusOverride?: boolean;
  storeStatusSource?: string;

  // Petpooja parameters — server-owned. null/"unknown" until a real link
  // exists and a real sync has run.
  webhookUrl: string | null;
  webhookStatus: WebhookStatus;
  circuitBreaker: CircuitBreakerState | null;
  lastSyncTime: string | null;
  menuVersion: string | null;
  webhookFailures: number;
  retryCount: number;

  // Queue parameters — "unknown" until a queue worker has reported for this
  // outlet; a brand-new store must not claim a healthy worker.
  queueOrdersWaiting: number;
  queueOrdersActive: number;
  queueFailedJobs: number;
  queueDeadLetters: number;
  queueWorkerStatus: "healthy" | "paused" | "down" | "unknown";

  // Analytics — computed from real orders. popularItem / peakHour /
  // repeatCustomerPercentage are OPTIONAL: absent means "not measured yet"
  // and render sites must omit the row rather than print a guess (P0-3).
  todayRevenue: number;
  todayOrders: number;
  avgOrderValue: number;
  popularItem?: string;
  peakHour?: string;
  customerCount: number;
  repeatCustomerPercentage?: number;
  weeklyRevenueTrend: number[];
  monthlyRevenueTrend: number[];

  // Settings Toggles
  autoAcceptOrders: boolean;
  kitchenDisplayEnabled: boolean;
  onlinePaymentEnabled: boolean;
  cashOnDeliveryEnabled: boolean;

  // Staff
  staff: StaffMember[];

  // Delivery
  /** null = not configured by an operator (never a fabricated default). */
  deliveryRadiusKm: number | null;
  deliveryMinOrder: number | null;
  deliveryMaxDistance: number | null;
  deliveryPolygonCoords?: { lat: number; lng: number }[];

  // Media Gallery — null URLs = no image uploaded yet; render the existing
  // placeholder, never stock photography as an outlet's logo/banner.
  media: {
    heroBanner: string | null;
    logo: string | null;
    gallery: string[];
  };

  // Documents
  documents: StoreDocument[];

  /**
   * F17: true when the signed-in console role is not granted the brand-only
   * private store document (e.g. `regional_manager`). Private fields are then
   * empty/unknown BY ABSENCE of permission — render sites must say "unavailable
   * for your role" instead of presenting a zero as a measured value.
   */
  privateDataUnavailable?: boolean;
}