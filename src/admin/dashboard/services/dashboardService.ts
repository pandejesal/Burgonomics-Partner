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
  Timestamp,
} from "firebase/firestore";
import { useAuthStore } from "@/stores/authStore";
import { isBrandRole } from "@/core/auth/routePolicy";
import { chunkOrderBranchIds, getStoreLink, resolveStoreBranchId } from "@/utils/branchScope";
import { readOrderReadScope } from "@/utils/liveRegistryScope";
import {
  isCountedSaleOrder,
  istDayKey,
  istHourKey,
  istMonthKey,
  orderNetRevenue,
  summarizeCountedSales,
  type OrderRevenueShape,
} from "@/utils/analyticsMath";
import { logger } from "@/core/logging/logger";
import {
  BoundedCount,
  BoundedRead,
  DashboardCounts,
  RevenueSummary,
  OrderStatusBreakdown,
  TopProduct,
  CustomerInsight,
  MenuSyncLog,
  PetpoojaSyncHealth,
  StoreResponse,
  PaymentStats,
  RefundStats,
  DuplicatePayment,
  StoreStatus,
} from "../types";

/**
 * The operating state a store document actually proves (W9-R3-F1).
 *
 * The dashboard used to read `d.status || "OPEN"`: no partner writer stores a
 * `status` field, so every outlet — including a kitchen staff closed and a
 * brand-new store created with `isOpen: false` — rendered as a green "Open"
 * and inflated the Active Stores KPI.
 *
 * Precedence, all from real fields:
 *  1. a staff close marker wins over a stale open flag (`storeStatusOverride`
 *     unless the POS owns the state — `storeStatusSource === "petpooja"`,
 *     mirroring `operatingGate.ts` and the server resolver);
 *  2. the customer gate `isOpen` (boolean) — the field every operating-status
 *     writer maintains;
 *  3. a legacy `status` string, only when it is one of the known states;
 *  4. otherwise UNKNOWN — no readable state has ever been stored.
 */
export function deriveStoreStatus(raw: Record<string, unknown>): StoreStatus {
  const source = typeof raw.storeStatusSource === "string" ? raw.storeStatusSource : null;
  if (raw.storeStatusOverride === true && source !== "petpooja") return "CLOSED";
  if (typeof raw.isOpen === "boolean") return raw.isOpen ? "OPEN" : "CLOSED";
  const legacy = typeof raw.status === "string" ? raw.status.trim().toUpperCase() : "";
  if (legacy === "OPEN" || legacy === "CLOSED" || legacy === "PAUSED") return legacy;
  return "UNKNOWN";
}

/** Rolling window for the "new account" cohort: the last seven days. */
export const NEW_CUSTOMER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Bounded page size for the `users` directory read. */
export const USER_DIRECTORY_LIMIT = 500;

/**
 * True for a customer account. The `users` collection holds both customers and
 * staff, and staff documents carry a console role; only an absent/empty role or
 * an explicit "customer" is a customer. Every staff role (brand_owner,
 * developer, support, regional_manager, branch_owner, branch_staff) and every
 * unknown role is excluded, so KPIs, cohorts and CSV exports can never count an
 * operator as a customer.
 */
export function isCustomerAccount(user: { role?: unknown }): boolean {
  const role = user?.role;
  if (role === undefined || role === null) return true;
  // Normalized so a legacy "Customer" / padded value is still a customer,
  // while every staff role (in any casing) stays excluded.
  const normalized = String(role).trim().toLowerCase();
  return normalized === "" || normalized === "customer";
}

/** Customer accounts only, preserving order. See `isCustomerAccount`. */
export function filterCustomerAccounts<T extends { role?: unknown }>(
  users: readonly T[],
): T[] {
  return users.filter((user) => isCustomerAccount(user));
}

/**
 * Account-age summary for the customer insights widget.
 *
 * W11-R3-F9: `returningCustomers` is NOT a repeat-purchase metric. The only
 * fact this data supports is account age: accounts created inside the rolling
 * 7-day window versus older accounts. An account with no recorded creation
 * time is neither (it cannot be placed), so it stays out of both cohorts while
 * still counting towards `totalActive`; `undatedAccounts` reports how many were
 * excluded from both cohorts so the UI can explain the gap. The UI must label
 * these cohorts by age, never as "Repeat Rate" or "Returning customers".
 *
 * W12-R3-F1: staff documents share the `users` collection, so only customer
 * accounts are counted here (see `isCustomerAccount`). `totalActive` is the
 * number of customer accounts, not a measured "active" count.
 */
export function summarizeCustomerRecency(
  users: ReadonlyArray<{ createdAt?: unknown; role?: unknown }>,
  now: number = Date.now(),
): CustomerInsight {
  const cutoff = now - NEW_CUSTOMER_WINDOW_MS;
  const accounts = filterCustomerAccounts(users);
  let newCustomers = 0;
  let olderCustomers = 0;
  let undatedAccounts = 0;
  for (const user of accounts) {
    const created = toMillis(user.createdAt);
    // F5: an account with no creation time is in neither cohort, but it IS in
    // `totalActive` (the percentage denominator). Count it so the widget can
    // disclose why the shares do not add up to 100%.
    if (!created) {
      undatedAccounts++;
      continue;
    }
    // The boundary is inclusive: exactly seven days old is still inside the
    // rolling window; one millisecond older is not.
    if (created >= cutoff) newCustomers++;
    else olderCustomers++;
  }
  return {
    newCustomers,
    returningCustomers: olderCustomers,
    totalActive: accounts.length,
    // Zero stays absent so an all-dated summary keeps its exact shape.
    ...(undatedAccounts > 0 ? { undatedAccounts } : {}),
  };
}

/** Map one `admin_stores` document onto the dashboard directory row. */
export function mapStoreDoc(id: string, raw: Record<string, unknown>): StoreResponse {
  const text = (value: unknown, fallback = ""): string =>
    typeof value === "string" ? value : fallback;
  const numberOrNull = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    id,
    name: text(raw.name) || "Store",
    address: text(raw.address),
    city: text(raw.city),
    state: text(raw.state),
    pincode: text(raw.pincode),
    country: text(raw.country, "India"),
    phone: text(raw.phone) || null,
    latitude: numberOrNull(raw.latitude),
    longitude: numberOrNull(raw.longitude),
    status: deriveStoreStatus(raw),
    turnOnAt: text(raw.turnOnAt) || null,
    // No fabricated defaults: an absent prep estimate / distance stays null so
    // render sites omit it instead of printing "15 min" / "0 km" as measured.
    minPrepMinutes: numberOrNull(raw.minPrepMinutes),
    distanceKm: numberOrNull(raw.distanceKm),
  };
}

/**
 * Normalizes any timestamp representation (Firestore Timestamp, ISO string, or number)
 * into milliseconds since epoch.
 */
/**
 * Strict bound parser for dashboard money reads. A malformed/missing from was
 * silently treated as epoch (every order ever read is "in range") and to as
 * now, so a bad caller range produced a confident full-history total labelled
 * as the requested period. A caller error must surface.
 */
function requireRangeMillis(value: any, label: "from" | "to"): number {
  const ms = toMillis(value);
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new Error(`Invalid ${label} timestamp for the dashboard range`);
  }
  return ms;
}

function toMillis(value: any): number {
  if (!value) return 0;
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = new Date(value).getTime();
    return isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

/**
 * Normalizes an order status: real orders store a nested status object
 * ({ code, label, kind }), legacy shapes used a flat string.
 */
function normalizeOrderStatus(order: any): string {
  if (typeof order?.status?.code === "string") return order.status.code;
  if (typeof order?.status === "string") return order.status;
  if (typeof order?.orderStatus === "string") return order.orderStatus;
  // M1: an order carrying no supported status field is NOT evidence of a
  // completed order. Label it "Unknown" so the breakdown surfaces the count
  // for review instead of fabricating a "Completed" that never happened.
  // (Recognised strings are returned unchanged — only absent shapes fall here.)
  return "Unknown";
}

/**
 * Minimal order shape the shared counted-sale rule needs (analyticsMath).
 * Admin orders keep the raw Firestore doc shape, so channel/payment fields are
 * resolved here from the same nested locations the backend writes.
 *
 * Docs written before the payment gate carry NO payment evidence at all. Those
 * are not treated as "unpaid": nothing on them contradicts a completed sale,
 * and the admin board has always counted them. Only a doc that states a
 * payment state is judged by the shared rule (an explicit pending/failed
 * online order is not an order yet, a captured Razorpay marker is, and cash
 * counts once completed).
 */
function toRevenueShape(order: any): OrderRevenueShape {
  const payment = (order?.payment ?? {}) as Record<string, unknown>;
  const channel =
    typeof order?.paymentChannel === "string" ? order.paymentChannel : undefined;
  const methodRaw = String(order?.paymentMethod ?? payment.method ?? "").toLowerCase();
  const method =
    methodRaw === "cod" || methodRaw === "cash"
      ? "cod"
      : methodRaw === "upi"
        ? "upi"
        : methodRaw
          ? "razorpay"
          : undefined;
  const hasPaymentEvidence =
    !!channel || !!method || order?.paymentStatus !== undefined || payment.status !== undefined;
  const refunded = Number(order?.refundedTotalPaise);
  const refundAmount = Number(order?.refundAmount);
  // Courier fee the brand paid, from the same fields orderContract normalizes
  // (`deliveryFee` or `totals.deliveryFee`). Carried so the post-fee earnings
  // figure is real, never silently treated as zero.
  const deliveryFeeRaw = Number(
    order?.deliveryFee ?? order?.totals?.deliveryFee ?? order?.pricing?.deliveryFee,
  );
  return {
    status: normalizeOrderStatus(order),
    total: orderPaise(order) / 100,
    deliveryFee: Number.isFinite(deliveryFeeRaw) ? deliveryFeeRaw : undefined,
    // Legacy doc without payment evidence: completed counter sales of unknown
    // tender — the branch did collect, so it stays a counted sale.
    paymentChannel: hasPaymentEvidence ? channel : undefined,
    customerId:
      typeof order?.customerId === "string"
        ? order.customerId
        : hasPaymentEvidence
          ? undefined
          : "cust_walkin",
    paymentMethod: method ?? null,
    refundStatus: typeof order?.refundStatus === "string" ? order.refundStatus : null,
    refundAmount: Number.isFinite(refundAmount) ? refundAmount : null,
    refundedTotalPaise: Number.isFinite(refunded) ? refunded : null,
  };
}

/** Amount in paise (Order model stores totals.grandTotal; legacy shapes used totalAmount/total). */
function orderPaise(order: any): number {
  return order?.pricing?.finalTotal
    ? Math.round(order.pricing.finalTotal * 100)
    : order?.totals?.grandTotal
      ? Math.round(order.totals.grandTotal * 100)
      : order?.totalAmount
        ? Math.round(order.totalAmount * 100)
        : order?.total
          ? Math.round(order.total * 100)
          : 0;
}

/**
 * The scoped order-id set is not provably complete: a chunk page came back
 * full, so more in-scope orders may sit behind the 1000-doc cap. Callers must
 * fail closed (render empty/unavailable), never treat the partial set as the
 * scope — a capped allow-list silently drops real orders.
 */
export class BranchScopeIncompleteError extends Error {
  constructor() {
    super("Branch order scope is incomplete");
    this.name = "BranchScopeIncompleteError";
  }
}

/** Per-chunk page cap for the scoped order-id allow-list. */
const SCOPE_ORDER_PAGE_LIMIT = 1000;

export class DashboardService {
  /**
   * True only for the roles firestore.rules admits through `isBrandOwner()`
   * (brand_owner / developer). The brand-only ledgers — refunds,
   * payment_discrepancies, unmatched_* parking, admin_audit_logs — deny every
   * other role, and rules are not filters: issuing the query can only paint a
   * permission-denied error state. The service therefore returns the honest
   * empty shape without a query, exactly like the scoped-orders fail-closed
   * path. The same predicate gates the Control Room nav (`admin.developer`).
   */
  protected canReadBrandOnly(): boolean {
    return isBrandRole(useAuthStore.getState().user?.role);
  }

  /**
   * Branch scope for money dashboards (product decision 2026-09-23).
   * Returns null for global roles (brand-wide view) or the set of order
   * ids belonging to the caller's assigned branches otherwise. An empty
   * set means no access — callers filter to nothing, never to everything.
   *
   * Every assigned branch is read: Firestore's `in` operator accepts at most
   * ten values, so the assignment is chunked (`chunkOrderBranchIds`) and each
   * chunk issues its own bounded query. Merging only the first chunk is the
   * defect this replaces — a scoped admin with 11+ outlets used to see ids for
   * ten of them.
   *
   * Honesty contract: each chunk query is capped at 1000 docs, so a chunk that
   * returns exactly its full page is NOT proof of completeness. Any saturated
   * chunk throws `BranchScopeIncompleteError`, in strict AND non-strict mode:
   * the alternative — returning the partial set — would let a caller publish a
   * truncated scope as if it were the whole one. The in-file callers already
   * wrap this read, so they degrade to their empty/unavailable shapes instead
   * of over-reporting, and never include an order outside the true scope.
   * `strict` additionally propagates every other failure; non-strict still
   * fails closed to an empty set for those (rules/permission errors).
   */
  protected async scopedOrderIds(strict = false): Promise<Set<string> | null> {
    try {
      const user = useAuthStore.getState().user;
      // Live registry, not the login-time session claim: a regional
      // manager is a "global" role for outlet SELECTION (isGlobalRole) but
      // its data scope is the server-confirmed `admins/{uid}` assignment,
      // and a demotion/relink must take effect on the very next read —
      // the same rule fetchOrders/fetchPayments already follow. Returning
      // null (brand-wide) or the stale session branches here would let
      // the money ledgers intersect against the wrong scope.
      const scope = await readOrderReadScope(user);
      if (scope.global) return null;
      const assigned = scope.branchIds;
      if (assigned.length === 0) return new Set<string>();
      const snapshots = await Promise.all(
        chunkOrderBranchIds(assigned).map((chunk) =>
          getDocs(
            query(
              collection(db, "orders"),
              where("branchId", "in", chunk),
              limit(SCOPE_ORDER_PAGE_LIMIT)
            )
          )
        )
      );
      const ids = new Set<string>();
      let capped = false;
      for (const snap of snapshots) {
        snap.forEach((d) => ids.add(d.id));
        if (snap.size >= SCOPE_ORDER_PAGE_LIMIT) capped = true;
      }
      if (capped) throw new BranchScopeIncompleteError();
      return ids;
    } catch (err) {
      logger.warn("dashboardService.scope_resolve_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
      if (strict || err instanceof BranchScopeIncompleteError) throw err;
      return new Set<string>();
    }
  }

  /**
   * Memoised store -> linked branch map, keyed by storeId.
   *
   * One dashboard load calls fetchOrders 3-5 times for the same outlet, so the
   * link is read once per service instance instead of per panel. A branch
   * relink therefore takes effect on reload (react-query refetch / page
   * reload), not mid-session — an accepted staleness bound, since relinking an
   * outlet is an administrative action, not order traffic. A FAILED read is
   * evicted so one transient error does not freeze every later panel; the
   * rejection still propagates to the first caller.
   */
  private readonly storeBranchLinks = new Map<string, Promise<string | null>>();

  /** The branch an outlet's orders are booked against, or null when unlinked. */
  protected storeBranchLink(storeId: string): Promise<string | null> {
    const cached = this.storeBranchLinks.get(storeId);
    if (cached) return cached;
    // Resolve via staff-auth GET /stores/:storeId/link (cached), falling back
    // to the legacy `branchId` on `stores/{storeId}` while it exists.
    const pending = (async (): Promise<string | null> => {
      const link = await getStoreLink(storeId);
      if (link?.branchId) return link.branchId;
      const snap = await getDoc(doc(db, "stores", storeId));
      return snap.exists() ? await resolveStoreBranchId(storeId, snap.data()) : null;
    })();
    this.storeBranchLinks.set(storeId, pending);
    pending.catch(() => {
      if (this.storeBranchLinks.get(storeId) === pending) this.storeBranchLinks.delete(storeId);
    });
    return pending;
  }

  /**
   * Helper: Retrieve all orders from Firestore (with optional storeId filter)
   *
   * An outlet's orders live under TWO keys in the root collection: Delivery
   * (customer) docs carry the nested `store.id` map and no branch field, while
   * branch/KOT docs carry `branchId`. Historically 145/173 staging orders
   * carried `store.id` and 119 carried `branchId`, with branch-only docs
   * invisible to a `store.id` scope. `orderContract.fetchAliasedStoreOrders`
   * documents the same split ("where('branchId','in',…) never matches Delivery
   * docs"). So a linked outlet reads BOTH single-field equalities and merges by
   * doc id: nothing currently counted is dropped, and branch-only history is
   * picked up. Both are clamped to the outlet's own link.
   *
   * Every read is bounded AND ordered newest-first where an index exists, so a
   * capped page keeps the newest orders (the ones period totals are about)
   * instead of an arbitrary slice. `capped` travels with the page: a saturated
   * read is a lower bound, never an exact total.
   */
  protected async fetchOrdersRead(
    storeId?: string,
  ): Promise<{ orders: any[]; capped: boolean }> {
    // Loop 15/120: orders is the highest-volume collection — never pull it
    // unbounded (same class as the Loop 3/11 fixes). 1000 keeps live
    // counts exact at real scale while capping catastrophe.
    const ORDER_LIMIT = 1000;
    // A regional manager's assignment lives in `admins/{uid}`, not in the
    // login-time session. Resolve it on EVERY call so a relink or demotion
    // between two dashboard reads changes the scope immediately.
    const scope = await readOrderReadScope(useAuthStore.getState().user);

    // Scoped readers (regional_manager, branch_owner, branch_staff, unknown
    // roles, signed-out sessions) satisfy the `orders` rules ONLY through a
    // `branchId` predicate (`regionalOrderRead` / `ownsBranch`); an unfiltered
    // query is denied outright, rules are not filters. The outlet filter is
    // intentionally NOT combined with it: `branchId in` + `store.id ==`
    // needs a composite index that does not exist (see
    // firestore.indexes.json), and a `store.id`-only read is denied for
    // scoped roles anyway (orderContract.canReadAliasedStoreOrders). The
    // branch assignment is the unit of a scoped dashboard read.
    if (!scope.global) {
      // Fail closed: no branches, no query — never an unfiltered read.
      if (scope.branchIds.length === 0) return { orders: [], capped: false };
      const snapshots = await Promise.all(
        chunkOrderBranchIds(scope.branchIds).map((chunk) =>
          getDocs(
            query(
              collection(db, "orders"),
              where("branchId", "in", chunk),
              // (branchId ASC, createdAt DESC) is a deployed composite index.
              orderBy("createdAt", "desc"),
              limit(ORDER_LIMIT),
            ),
          ),
        ),
      );
      const merged = new Map<string, any>();
      let capped = false;
      for (const snap of snapshots) {
        if (snap.size >= ORDER_LIMIT) capped = true;
        snap.forEach((doc) => {
          merged.set(doc.id, { id: doc.id, ...doc.data() });
        });
      }
      // Merge order is chunk order, not global recency: sort before the cap so
      // the newest orders survive across chunks.
      const orders = Array.from(merged.values())
        .sort(
          (a, b) =>
            toMillis(b.createdAt ?? b.placedAt) - toMillis(a.createdAt ?? a.placedAt),
        )
        .slice(0, ORDER_LIMIT);
      // The selected OUTLET is a real filter for a scoped reader too: narrow
      // the assigned scope to the linked branch (client-side, so no new
      // composite index is needed). Without this a two-outlet owner selecting
      // outlet A still saw B's revenue under A's label.
      if (storeId && storeId !== "all") {
        // Local store record only (no staff-auth link round-trip in a READ):
        // the legacy `branchId` on the store doc is enough to narrow an
        // assigned scope. Without it the read stays whole-scope (the caller's
        // outlet label must then not claim otherwise).
        const storeSnap = await getDoc(doc(db, "stores", storeId));
        const storeData = storeSnap.exists() ? (storeSnap.data() as Record<string, any>) : null;
        const linkedBranch =
          typeof storeData?.branchId === "string" ? storeData.branchId.trim() : "";
        if (linkedBranch && scope.branchIds.includes(linkedBranch)) {
          return {
            orders: orders.filter((order) => order.branchId === linkedBranch),
            capped,
          };
        }
      }
      return { orders, capped: capped || merged.size > ORDER_LIMIT };
    }

    const filterStoreId = storeId && storeId !== "all" ? storeId : null;
    const branchId = filterStoreId ? await this.storeBranchLink(filterStoreId) : null;

    // Outlet scope is (linked branch) ∪ (this storefront's own store.id), read
    // as two single-field equality queries and merged by doc id. "all"/absent
    // keeps the unfiltered path. A failed store or orders read rejects to the
    // caller's error path instead of being masked as an empty dashboard.
    //
    // Ordering per read, following the deployed indexes: the unfiltered read
    // and the branchId equality both have a createdAt index; `store.id` has no
    // (store.id, createdAt) composite, so that leg stays equality-only and its
    // cap is disclosed rather than hidden.
    const reads: Array<
      Promise<{ size: number; forEach: (callback: (doc: any) => void) => void }>
    > = [];
    if (!filterStoreId) {
      reads.push(
        getDocs(
          query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(ORDER_LIMIT)),
        ),
      );
    } else {
      if (branchId) {
        reads.push(
          getDocs(
            query(
              collection(db, "orders"),
              where("branchId", "==", branchId),
              orderBy("createdAt", "desc"),
              limit(ORDER_LIMIT),
            ),
          ),
        );
      }
      reads.push(
        getDocs(
          query(
            collection(db, "orders"),
            where("store.id", "==", filterStoreId),
            limit(ORDER_LIMIT),
          ),
        ),
      );
    }

    const snapshots = await Promise.all(reads);

    const merged = new Map<string, any>();
    let capped = false;
    for (const snap of snapshots) {
      if (snap.size >= ORDER_LIMIT) capped = true;
      snap.forEach((doc) => {
        merged.set(doc.id, { id: doc.id, ...doc.data() });
      });
    }
    return { orders: Array.from(merged.values()), capped };
  }

  /** Array-only view kept for callers that do not render a bounded-read label. */
  protected async fetchOrders(storeId?: string): Promise<any[]> {
    return (await this.fetchOrdersRead(storeId)).orders;
  }

  /**
   * Helper: Retrieve payments from Firestore (branch-scoped for non-global
   * roles via the linked order id).
   *
   * Returns a bounded-read result: a failed read is `available: false` (never
   * an empty list that renders as ₹0.00) and a saturated page is `capped: true`
   * (the newest 200 captures are a lower bound on the period total).
   */
  protected async fetchPayments(): Promise<BoundedRead<PaymentStats>> {
    try {
      const scope = await readOrderReadScope(useAuthStore.getState().user);
      // Fail closed: a scoped session with no branches issues no query.
      // An unfiltered `orders` read is denied for these roles, so issuing
      // it would only surface permission-denied where an empty board belongs.
      if (!scope.global && scope.branchIds.length === 0) {
        return { rows: [], available: true, capped: false };
      }
      // Reads CAPTURES from `orders` - the server's capture source of truth.
      // There is no production `payments` collection (the backend never writes
      // one), so the old read made every payment KPI a permanent zero.
      //
      // Scoped readers cannot issue the brand-wide newest-first page (no
      // `branchId` predicate, so the rules deny it). No
      // (branchId, createdAt) composite index exists, so each branch chunk is
      // read unordered and newest-first is restored client-side; the page
      // stays bounded at the same 200 the brand-wide read uses.
      const PAGE_LIMIT = 200;
      let capped = false;
      const orderedDocs: Array<{ id: string; data: Record<string, any> }> = [];
      if (scope.global) {
        const snap = await getDocs(
          query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(PAGE_LIMIT)),
        );
        capped = snap.size >= PAGE_LIMIT;
        snap.forEach((doc) => {
          orderedDocs.push({ id: doc.id, data: doc.data() as Record<string, any> });
        });
      } else {
        const snaps = await Promise.all(
          chunkOrderBranchIds(scope.branchIds).map((chunk) =>
            getDocs(
              query(collection(db, "orders"), where("branchId", "in", chunk), limit(PAGE_LIMIT)),
            ),
          ),
        );
        const merged = new Map<string, Record<string, any>>();
        for (const snap of snaps) {
          if (snap.size >= PAGE_LIMIT) capped = true;
          snap.forEach((doc) => {
            if (!merged.has(doc.id)) merged.set(doc.id, doc.data() as Record<string, any>);
          });
        }
        if (merged.size > PAGE_LIMIT) capped = true;
        for (const [id, data] of [...merged.entries()].sort(
          ([, a], [, b]) =>
            toMillis(b.createdAt ?? b.placedAt) - toMillis(a.createdAt ?? a.placedAt),
        )) {
          if (orderedDocs.length >= PAGE_LIMIT) break;
          orderedDocs.push({ id, data });
        }
      }
      // The scoped chunks already prove the branch scope, so the
      // order-id allow-list only still applies to the brand-wide read
      // (where it is a no-op null).
      const allowed = scope.global ? await this.scopedOrderIds() : null;
      const payments: PaymentStats[] = [];
      for (const { id, data } of orderedDocs) {
        const nestedPayment =
          data.payment && typeof data.payment === "object" && !Array.isArray(data.payment)
            ? (data.payment as Record<string, any>)
            : {};
        // Both storage shapes a real order doc carries: the canonical nested
        // `payment` map and the dotted-literal `"payment.x"` keys written by
        // older merge-set confirms. Nested wins when both exist.
        const readPaymentField = (field: string): unknown => {
          const nested = nestedPayment[field];
          if (nested !== undefined && nested !== null && nested !== "") return nested;
          return data[`payment.${field}`];
        };
        const status = String(
          readPaymentField("status") ?? data.paymentStatus ?? "",
        ).toLowerCase();
        const captured = status === "completed" || status === "captured" || status === "paid";
        // An unpaid online order is not a payment.
        if (!captured) continue;
        if (allowed && !allowed.has(id)) continue;
        // Fall back to the same paise resolver the revenue paths use, so a
        // canonical order carrying only `totals.grandTotal` (no
        // capturedAmountPaise, no pricing.grandTotal) is not dropped as a
        // zero payment.
        const capturedPaise =
          Number(readPaymentField("capturedAmountPaise")) || orderPaise(data);
        if (!Number.isFinite(capturedPaise) || capturedPaise <= 0) continue;
        // Attribution timestamp: the server's capture verification time
        // (`payment.verifiedAt`), then the settlement capture stamp, then the
        // order creation time as the last RECORDED fallback. W11-R3-F13: when
        // none exists the value stays null — stamping `new Date()` put an
        // undated row into today's bucket and inflated the 24h count.
        const verifiedAt = readPaymentField("verifiedAt");
        const settlementMs = Number(data.settlementEffectiveAtMs);
        const createdAt = data.createdAt ?? null;
        const capturedAt =
          verifiedAt !== undefined && verifiedAt !== null && verifiedAt !== ""
            ? (verifiedAt as string)
            : Number.isFinite(settlementMs) && settlementMs > 0
              ? new Date(settlementMs).toISOString()
              : createdAt;
        payments.push({
          id,
          orderId: id,
          amountPaise: capturedPaise,
          currency: "INR",
          gateway: data.paymentChannel || data.paymentMethod || "RAZORPAY",
          gatewayPaymentId: (readPaymentField("razorpayPaymentId") as string) || "",
          status:
            data.refundStatus === "refunded" ? "REFUNDED" : "CAPTURED",
          capturedAt,
          createdAt,
        });
      }
      // Undated rows are excluded from every time window; disclose how many
      // instead of fabricating a timestamp for them. Zero stays absent so an
      // empty/fully-dated page keeps its exact shape.
      const undatedCount = payments.filter(
        (payment) => !toMillis(payment.capturedAt || payment.createdAt),
      ).length;
      return {
        rows: payments,
        available: true,
        capped,
        ...(undatedCount > 0 ? { undatedCount } : {}),
      };
    } catch (err) {
      logger.warn("dashboardService.fetchPayments_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
      return { rows: [], available: false, capped: false };
    }
  }

  /**
   * Helper: Retrieve refunds from Firestore (branch-scoped for non-global
   * roles via the linked order id).
   *
   * `refunds` is a brand-only collection (`allow read: if isBrandOwner()`),
   * so a non-brand caller gets the honest empty ledger without a query —
   * never a denied read rendered as an error board. The result carries
   * availability and truncation: the 100 newest rows are a lower bound, and a
   * failed read is not an empty ledger.
   *
   * Attribution: `createdAt` is the REQUEST time; `completedAt` is when the
   * gateway settled the refund. Period totals must use `completedAt` for
   * COMPLETED rows (settlement-month attribution), so it is carried through.
   */
  protected async fetchRefunds(): Promise<BoundedRead<RefundStats>> {
    if (!this.canReadBrandOnly()) {
      return { rows: [], available: false, capped: false };
    }
    try {
      const snap = await getDocs(
        query(collection(db, "refunds"), orderBy("createdAt", "desc"), limit(100)),
      );
      const allowed = await this.scopedOrderIds();
      const refunds: RefundStats[] = [];
      snap.forEach((doc) => {
        const data = doc.data();
        if (allowed && !allowed.has(data.orderId || "")) return;
        refunds.push({
          id: doc.id,
          orderId: typeof data.orderId === "string" ? data.orderId : undefined,
          paymentId: data.paymentId || "",
          amountPaise: data.amountPaise || (data.amount ? Math.round(data.amount * 100) : 0),
          status: data.status || "PENDING",
          reason: data.reason || "",
          // W11-R3-F13: no fabricated "now" for an undated refund.
          createdAt: data.createdAt ?? null,
          completedAt: data.completedAt || data.settledAt || undefined,
        });
      });
      const undatedCount = refunds.filter(
        (refund) => !toMillis(refund.completedAt || refund.createdAt),
      ).length;
      return {
        rows: refunds,
        available: true,
        capped: snap.size >= 100,
        ...(undatedCount > 0 ? { undatedCount } : {}),
      };
    } catch (err) {
      logger.warn("dashboardService.fetchRefunds_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
      return { rows: [], available: false, capped: false };
    }
  }

  /**
   * Helper: Retrieve customer accounts from Firestore (bounded — never an open
   * scan).
   *
   * `users` reads are brand-only by rules design (`users/{uid}` is
   * owner-or-brand, so a collection query is denied for every other role).
   * Non-brand callers get `available: false` with NO query — a denied read is
   * not evidence of zero customers, and the Customer Insights widget renders
   * its unavailable state instead of zeros (see CustomerInsights).
   *
   * W12-R3-F1/F2: the collection also holds staff documents, so only customer
   * accounts are returned (`isCustomerAccount`). The result carries the bounded
   * read's availability and truncation: a failed read is unavailable (never an
   * empty list that reads as zero), and a saturated 500-row page is `capped`,
   * i.e. every derived count is a lower bound.
   */
  protected async fetchUsers(): Promise<BoundedRead<any>> {
    if (!this.canReadBrandOnly()) return { rows: [], available: false, capped: false };
    try {
      const usersSnap = await getDocs(
        query(collection(db, "users"), limit(USER_DIRECTORY_LIMIT)),
      );
      const users: any[] = [];
      usersSnap.forEach((doc) => {
        const data = doc.data();
        if (isCustomerAccount(data)) users.push({ id: doc.id, ...data });
      });
      return {
        rows: users,
        available: true,
        // The READ hit its cap, regardless of how many rows survived the
        // customer filter: more documents (and customers) may exist beyond it.
        capped: usersSnap.size >= USER_DIRECTORY_LIMIT,
      };
    } catch (err) {
      logger.warn("dashboardService.fetchUsers_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
      return { rows: [], available: false, capped: false };
    }
  }

  /**
   * 1. Live Operations Counts (Firestore client-side aggregation)
   *
   * Loop 15/120: the "Payment/Petpooja Pending" gauges were hardcoded to 0.
   * They now count the actual unmatched parking docs (server-owned,
   * brand-readable). Each source reports availability separately: a failed or
   * role-denied read is `available: false`, never a measured zero, and a
   * saturated page is `capped: true` (a lower bound).
   */
  protected async fetchUnmatchedWebhookCount(): Promise<BoundedCount> {
    // `unmatched_payments` is brand-only; a scoped session has no readable
    // backlog here, so report unavailable without a denied query.
    if (!this.canReadBrandOnly()) return { count: 0, available: false, capped: false };
    try {
      const snap = await getDocs(query(collection(db, "unmatched_payments"), limit(100)));
      return { count: snap.size, available: true, capped: snap.size >= 100 };
    } catch (err) {
      logger.warn("dashboardService.unmatched_payments_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
      return { count: 0, available: false, capped: false };
    }
  }

  protected async fetchUnmatchedPetpoojaCount(): Promise<BoundedCount> {
    // `unmatched_petpooja_orders` is brand-only (same fail-closed rule).
    if (!this.canReadBrandOnly()) return { count: 0, available: false, capped: false };
    try {
      const snap = await getDocs(query(collection(db, "unmatched_petpooja_orders"), limit(100)));
      return { count: snap.size, available: true, capped: snap.size >= 100 };
    } catch (err) {
      logger.warn("dashboardService.unmatched_petpooja_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
      return { count: 0, available: false, capped: false };
    }
  }

  async getLiveCounts(storeId?: string): Promise<DashboardCounts> {
    const [ordersRead, paymentsRead, refundsRead, storesRead, paymentBacklog, petpoojaBacklog] =
      await Promise.all([
        this.fetchOrdersRead(storeId),
        this.fetchPayments(),
        this.fetchRefunds(),
        // W9-R3-F1: a failed directory read is reported as unavailable
        // (`storesAvailable: false`), never as "0 active stores" — the KPI
        // renders "—" instead of a measured-looking zero.
        this.fetchStoresRead(),
        this.fetchUnmatchedWebhookCount(),
        this.fetchUnmatchedPetpoojaCount(),
      ]);

    const orders = ordersRead.orders;

    // W10-R3-F1: the outlet filter is a DATA filter, not a decorative select.
    // The payments and refunds ledgers are collection reads that do not carry a
    // store predicate, and the store directory is brand-wide, so each is
    // narrowed here against the SAME outlet-scoped order ids this snapshot
    // already read. The order read is bounded (1000), so the narrowed counts
    // inherit `ordersCapped` as their lower-bound disclosure.
    const storeScope = typeof storeId === "string" && storeId && storeId !== "all" ? storeId : null;
    const scopedOrderIds = storeScope ? new Set(orders.map((order) => order.id)) : null;
    const paymentsRows = scopedOrderIds
      ? paymentsRead.rows.filter((payment) => scopedOrderIds.has(payment.orderId))
      : paymentsRead.rows;
    const refundsRows = scopedOrderIds
      ? refundsRead.rows.filter((refund) => !!refund.orderId && scopedOrderIds.has(refund.orderId))
      : refundsRead.rows;
    const storesRows = storeScope
      ? storesRead.rows.filter((store) => store.id === storeScope)
      : storesRead.rows;

    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;

    let ordersLast24h = 0;
    let ordersActive = 0;

    for (const order of orders) {
      const placedMillis = toMillis(order.placedAt || order.createdAt);
      if (placedMillis >= oneDayAgo) {
        ordersLast24h++;
      }
      const status = normalizeOrderStatus(order).toLowerCase();
      if (["new", "preparing", "ready", "accepted", "in_transit", "placed"].includes(status)) {
        ordersActive++;
      }
    }

    let paymentsCapturedLast24h = 0;
    for (const payment of paymentsRows) {
      const createdMillis = toMillis(payment.capturedAt || payment.createdAt);
      if (createdMillis >= oneDayAgo && payment.status === "CAPTURED") {
        paymentsCapturedLast24h++;
      }
    }

    const refundsPendingCount = refundsRows.filter((r) => r.status === "PENDING").length;
    // Only an explicitly OPEN outlet counts; UNKNOWN is not evidence of a
    // running kitchen. Scoped to the selected outlet when one is chosen.
    const storesActive = storesRows.filter((s) => s.status === "OPEN").length;

    return {
      ordersLast24h,
      ordersActive,
      paymentsCapturedLast24h,
      refundsPendingCount,
      petpoojaWebhooksPending: petpoojaBacklog.count,
      paymentWebhooksPending: paymentBacklog.count,
      storesActive,
      paymentsAvailable: paymentsRead.available,
      refundsAvailable: refundsRead.available,
      paymentBacklogAvailable: paymentBacklog.available,
      petpoojaBacklogAvailable: petpoojaBacklog.available,
      storesAvailable: storesRead.available,
      // A ledger narrowed to the selected outlet inherits the order read's
      // cap: when the order page is saturated, the outlet's id set is a lower
      // bound, so the narrowed payment count is one too (W11-R3-F5).
      paymentsCapped:
        paymentsRead.capped || (!!scopedOrderIds && ordersRead.capped),
      // A narrowed ledger inherits the order read's cap: both are lower bounds.
      refundsCapped: refundsRead.capped || (!!scopedOrderIds && ordersRead.capped),
      // Undated rows are excluded from the 24h/time-window figures; disclose
      // them instead of hiding the exclusion (W11-R3-F13).
      paymentsUndatedCount: paymentsRead.undatedCount ?? 0,
      refundsUndatedCount: refundsRead.undatedCount ?? 0,
      paymentBacklogCapped: paymentBacklog.capped,
      petpoojaBacklogCapped: petpoojaBacklog.capped,
      ordersCapped: ordersRead.capped,
      storesCapped: storesRead.capped,
    };
  }

  /**
   * 2. Composite Dashboard Snapshot (Firestore direct calculation)
   */
  async getDashboardSnapshot(params: { from: string; to: string; storeId?: string }): Promise<{
    counts: DashboardCounts;
    revenue: RevenueSummary;
    topProducts: TopProduct[];
    statusBreakdown: OrderStatusBreakdown[];
    /** M3: orders with no usable timestamp — reported, never folded into a window. */
    undatedOrderCount: number;
    /** Coupon-bearing orders in range, counted over the snapshot's own read. */
    offerRedemptions: number;
  }> {
    const fromMillis = requireRangeMillis(params.from, "from");
    const toMillisVal = requireRangeMillis(params.to, "to");

    const [counts, ordersRead, refundsRead] = await Promise.all([
      this.getLiveCounts(params.storeId),
      this.fetchOrdersRead(params.storeId),
      this.fetchRefunds(),
    ]);
    const allOrders = ordersRead.orders;

    // M3: an invalid/missing timestamp cannot be placed in a bounded window.
    // It used to return `true` from the filter, so the same order inflated
    // every unrelated reporting period. Exclude it from time-bound totals and
    // surface a separate undated count instead.
    const undatedOrderCount = allOrders.filter((o) => !toMillis(o.placedAt || o.createdAt)).length;
    const ordersInRange = allOrders.filter((o) => {
      const orderMillis = toMillis(o.placedAt || o.createdAt);
      if (!orderMillis) return false;
      return orderMillis >= fromMillis && orderMillis <= toMillisVal;
    });

    // Compute revenue & status breakdown. Money and the order count come from
    // the SAME shared rule the partner dashboard and analytics use
    // (analyticsMath.summarizeCountedSales): only a server-marked Razorpay
    // capture or a completed cash/counter order counts; an unpaid online order
    // is not an order yet, and cancelled/refunded orders never count. AOV then
    // divides by those counted orders instead of every fetched doc.
    const countedSales = summarizeCountedSales(ordersInRange.map(toRevenueShape));
    // Invoiced value of the counted orders; the refund ledger is netted below.
    // `revenue` (post courier-fee) is what the branch keeps; this board has
    // always shown the invoiced gross before the fee, so keep that meaning
    // explicit in the KPI caption.
    const totalRevenuePaise = Math.round(countedSales.grossRevenue * 100);
    const statusMap = new Map<string, number>();
    const productAgg = new Map<string, { name: string; units: number; revenuePaise: number }>();
    let offerRedemptions = 0;

    for (const order of ordersInRange) {
      // Product mix and offer redemptions describe SALES, so they follow the
      // same counted-sale rule as the revenue KPI. The loop used to aggregate
      // every time-filtered doc, so a cancelled order of 10 burgers ranked #1
      // and unpaid drafts inflated the ranking.
      const counted = isCountedSaleOrder(toRevenueShape(order));
      if (counted && order.pricing?.couponDiscount && order.pricing.couponDiscount > 0) {
        offerRedemptions++;
      }
      const status = normalizeOrderStatus(order);

      statusMap.set(status, (statusMap.get(status) || 0) + 1);

      if (!counted) continue;

      // Top products
      const items = order.items || order.orderItems || [];
      for (const item of items) {
        const prodId = item.productId || item.id || item.name || "item";
        const name = item.name || item.title || "Product";
        const quantity = item.quantity || 1;
        const itemPricePaise = item.price
          ? Math.round(item.price * 100)
          : item.finalPrice
            ? Math.round(item.finalPrice * 100)
            : 0;

        const prev = productAgg.get(prodId) || { name, units: 0, revenuePaise: 0 };
        productAgg.set(prodId, {
          name,
          units: prev.units + quantity,
          revenuePaise: prev.revenuePaise + itemPricePaise * quantity,
        });
      }
    }

    // Refunds in range, attributed to the SETTLEMENT time (completedAt): a
    // refund requested on the 28th and settled on the 2nd belongs to the month
    // the money actually left the gateway. createdAt is the documented fallback
    // only for legacy COMPLETED rows with no completion stamp.
    let refundsPaise = 0;
    for (const refund of refundsRead.rows) {
      if (refund.status !== "COMPLETED") continue;
      const rMillis = toMillis(refund.completedAt || refund.createdAt);
      if (rMillis >= fromMillis && rMillis <= toMillisVal) {
        refundsPaise += refund.amountPaise;
      }
    }

    const orderCount = countedSales.orderCount;
    // `countedSales.grossRevenue` is NOT gross: `orderNetRevenue` already
    // subtracts each order's `refundedTotalPaise`/`refundAmount`. Subtracting
    // the refund ledger again double-counted every partial refund (and made a
    // fully refunded order subtract its full amount from other orders).
    // `refundsPaise` stays as the separate refund-outflow figure.
    const netRevenuePaise = Math.max(0, totalRevenuePaise);
    // W12-R3-F5: AOV must share the KPI card's basis. The card is captioned
    // "Invoiced value before courier fee, net of refunds ÷ counted orders", and
    // `totalRevenuePaise` is exactly that invoiced value, so divide IT by the
    // counted orders. `summarizeCountedSales().averageOrderValue` is computed
    // from post-courier earnings and contradicted the caption.
    const aov = orderCount > 0 ? Math.round((countedSales.grossRevenue / orderCount) * 100) : 0;

    const revenue: RevenueSummary = {
      totalRevenuePaise,
      netRevenuePaise,
      refundsPaise,
      orderCount,
      aov,
      ordersCapped: ordersRead.capped,
      refundsAvailable: refundsRead.available,
      refundsCapped: refundsRead.capped,
    };

    const statusBreakdown: OrderStatusBreakdown[] = Array.from(statusMap.entries()).map(
      ([status, count]) => ({ status, count }),
    );

    const topProducts: TopProduct[] = Array.from(productAgg.entries())
      .map(([productId, data]) => ({
        productId,
        name: data.name,
        units: data.units,
        revenuePaise: data.revenuePaise,
      }))
      .sort((a, b) => b.units - a.units)
      .slice(0, 5);

    return {
      counts,
      revenue,
      topProducts,
      statusBreakdown,
      undatedOrderCount,
      offerRedemptions,
    };
  }

  /**
   * 3. Analytics Summary (Includes Customer Insights & Offers)
   */
  async getAnalyticsSummary(params: { from: string; to: string; storeId?: string }): Promise<{
    revenue: RevenueSummary;
    statusBreakdown: OrderStatusBreakdown[];
    topProducts: TopProduct[];
    customers: CustomerInsight;
    /** False when the caller cannot read `users` (or the read failed) — the
     * widget must render its unavailable state instead of zero KPIs. */
    customersAvailable: boolean;
    /** True when the 500-row user directory read hit its cap: every customer
     * count is a lower bound. */
    customersCapped: boolean;
    /** Orders with no usable timestamp: excluded from every time window. */
    undatedOrderCount: number;
    /** Payments with no recorded time: excluded from the 24h count. */
    paymentsUndatedCount: number;
    /** Refunds with no recorded time: excluded from time-window totals. */
    refundsUndatedCount: number;
    offerRedemptions: number;
  }> {
    const snapshot = await this.getDashboardSnapshot(params);

    // Fetch customer accounts for CustomerInsight. Non-brand roles cannot read
    // `users` (fetchUsers returns available:false without a query) and a failed
    // read is unavailable too, so the counts stay an honest empty and the
    // availability flag tells the widget to say so instead of showing zeroes.
    const usersRead = await this.fetchUsers();
    // Account-age cohorts only (W11-R3-F9): the labels in the widget must say
    // "older than 7 days", never "repeat"/"returning purchase".
    const customers: CustomerInsight = summarizeCustomerRecency(usersRead.rows);

    // Offer redemptions come from the snapshot's own orders read (already
    // date- and store-scoped there) — re-fetching orders here repeated the
    // priciest query on every analytics load for one counter.

    return {
      revenue: snapshot.revenue,
      statusBreakdown: snapshot.statusBreakdown,
      topProducts: snapshot.topProducts,
      customers,
      customersAvailable: usersRead.available,
      customersCapped: usersRead.capped,
      undatedOrderCount: snapshot.undatedOrderCount,
      paymentsUndatedCount: snapshot.counts.paymentsUndatedCount ?? 0,
      refundsUndatedCount: snapshot.counts.refundsUndatedCount ?? 0,
      offerRedemptions: snapshot.offerRedemptions,
    };
  }

  /**
   * 4. Revenue Time Series (Bucketed by day/hour/month)
   *
   * Same money rule as the snapshot KPI: one net figure per counted order
   * (`orderNetRevenue`, i.e. after partial/full refunds), bucketed on the IST
   * calendar with the analyticsMath helpers so a non-IST device cannot split
   * the Indian business day. The old series summed gross order totals while
   * the KPI beside it was net-of-refund, so the sparkline could not match its
   * own card.
   */
  async getRevenueSeries(params: {
    from: string;
    to: string;
    granularity: "hour" | "day" | "week" | "month";
    storeId?: string;
  }): Promise<Array<{ bucket: string; value: number }>> {
    const orders = await this.fetchOrders(params.storeId);
    const fromMillis = requireRangeMillis(params.from, "from");
    const toMillisVal = requireRangeMillis(params.to, "to");

    const bucketMap = new Map<string, number>();

    for (const order of orders) {
      const orderMillis = toMillis(order.placedAt || order.createdAt);
      if (orderMillis >= fromMillis && orderMillis <= toMillisVal) {
        // The sparkline sits inside the same KPI card as the total, so it must
        // obey the same counted-sale rule (no unpaid online order, no void).
        const shape = toRevenueShape(order);
        if (!isCountedSaleOrder(shape)) continue;
        let bucket: string;
        if (params.granularity === "hour") {
          bucket = istHourKey(orderMillis);
        } else if (params.granularity === "month") {
          bucket = istMonthKey(orderMillis);
        } else {
          bucket = istDayKey(orderMillis);
        }
        if (!bucket) continue;

        const totalPaise = Math.round(orderNetRevenue(shape) * 100);

        bucketMap.set(bucket, (bucketMap.get(bucket) || 0) + totalPaise);
      }
    }

    const series = Array.from(bucketMap.entries())
      .map(([bucket, value]) => ({ bucket, value }))
      .sort((a, b) => a.bucket.localeCompare(b.bucket));

    // If empty, return at least current day with 0 to render cleanly
    if (series.length === 0) {
      return [{ bucket: istDayKey(Date.now()), value: 0 }];
    }

    return series;
  }

  /**
   * 5. Order Count Time Series (Bucketed by day/hour/month)
   *
   * IST buckets, matching getRevenueSeries: the Analytics page merges both
   * series by bucket key, so they must agree on where a day starts.
   */
  async getOrderSeries(params: {
    from: string;
    to: string;
    granularity: "hour" | "day" | "week" | "month";
    storeId?: string;
  }): Promise<Array<{ bucket: string; value: number }>> {
    const orders = await this.fetchOrders(params.storeId);
    const fromMillis = requireRangeMillis(params.from, "from");
    const toMillisVal = requireRangeMillis(params.to, "to");

    const bucketMap = new Map<string, number>();

    for (const order of orders) {
      const orderMillis = toMillis(order.placedAt || order.createdAt);
      if (orderMillis >= fromMillis && orderMillis <= toMillisVal) {
        // Counted sales only — an unpaid online order is not an order yet.
        if (!isCountedSaleOrder(toRevenueShape(order))) continue;
        let bucket: string;
        if (params.granularity === "hour") {
          bucket = istHourKey(orderMillis);
        } else if (params.granularity === "month") {
          bucket = istMonthKey(orderMillis);
        } else {
          bucket = istDayKey(orderMillis);
        }
        if (!bucket) continue;

        bucketMap.set(bucket, (bucketMap.get(bucket) || 0) + 1);
      }
    }

    const series = Array.from(bucketMap.entries())
      .map(([bucket, value]) => ({ bucket, value }))
      .sort((a, b) => a.bucket.localeCompare(b.bucket));

    if (series.length === 0) {
      return [{ bucket: istDayKey(Date.now()), value: 0 }];
    }

    return series;
  }

  /**
   * 6. Payments List from Firestore
   */
  async getPayments(
    params: {
      status?: string;
      page?: number;
      pageSize?: number;
      from?: string;
      to?: string;
    } = {},
  ): Promise<{ results: PaymentStats[]; total: number; available: boolean; capped: boolean }> {
    const read = await this.fetchPayments();
    let filtered = read.rows;

    if (params.status) {
      filtered = filtered.filter((p) => p.status.toUpperCase() === params.status?.toUpperCase());
    }

    // Period filters follow the capture/verification time, the same basis the
    // reconciliation uses, not the order creation time.
    if (params.from) {
      const fromM = requireRangeMillis(params.from, "from");
      filtered = filtered.filter((p) => toMillis(p.capturedAt || p.createdAt) >= fromM);
    }

    if (params.to) {
      const toM = requireRangeMillis(params.to, "to");
      filtered = filtered.filter((p) => toMillis(p.capturedAt || p.createdAt) <= toM);
    }

    const total = filtered.length;
    const page = params.page || 1;
    const pageSize = params.pageSize || 20;
    const start = (page - 1) * pageSize;
    const results = filtered.slice(start, start + pageSize);

    return { results, total, available: read.available, capped: read.capped };
  }

  /**
   * 7. Recent Refunds List from Firestore
   */
  async getRecentRefunds(limitCount = 50): Promise<BoundedRead<RefundStats>> {
    const refunds = await this.fetchRefunds();
    return { ...refunds, rows: refunds.rows.slice(0, limitCount) };
  }

  /**
   * 8. Duplicate Payments Detection
   *
   * M2: every discrepancy used to become a "duplicate" with an invented count
   * of two. A duplicate requires actual evidence — the server's recognised
   * second-capture reason, an unresolved status, the requested time window,
   * and at least one recorded payment identity. Amount/currency/order
   * mismatches and uncaptured checkouts are NOT duplicates, and a count is
   * never manufactured when the identity evidence is absent.
   */
  async getDuplicatePayments(windowMinutes = 60): Promise<BoundedRead<DuplicatePayment>> {
    // `payment_discrepancies` is brand-only: no readable duplicate queue for a
    // scoped role, and an unqueryable denial is not evidence of "no duplicates".
    if (!this.canReadBrandOnly()) return { rows: [], available: false, capped: false };
    try {
      const snap = await getDocs(query(collection(db, "payment_discrepancies"), limit(200)));
      const allowed = await this.scopedOrderIds();
      const now = Date.now();
      const windowMs = windowMinutes > 0 ? windowMinutes * 60 * 1000 : 0;
      const duplicates = new Map<string, DuplicatePayment>();
      snap.forEach((doc) => {
        const d = doc.data();
        // Recognised duplicate reason only: the payments verifier parks
        // SECOND_CAPTURE_MISMATCH for a second distinct captured payment.
        if (d.reason !== "SECOND_CAPTURE_MISMATCH") return;
        // Resolved rows are no longer an open duplicate alert.
        if (d.status !== "needs_review") return;
        if (!d.orderId) return;
        if (allowed && !allowed.has(d.orderId)) return;
        // Requested window — an untimed row cannot be placed in it.
        const createdMillis = toMillis(d.createdAt);
        if (windowMs > 0 && (!createdMillis || now - createdMillis > windowMs)) return;
        // Count is derived from actual payment identities (the second capture
        // plus the recorded first capture). No identity, no count.
        const identities = new Set(
          [d.razorpayPaymentId, d.recordedPaymentId].filter(
            (id): id is string => typeof id === "string" && !!id,
          ),
        );
        if (identities.size === 0) return;
        const existing = duplicates.get(d.orderId);
        if (!existing || identities.size > existing.count) {
          duplicates.set(d.orderId, { orderId: d.orderId, count: identities.size });
        }
      });
      return {
        rows: Array.from(duplicates.values()),
        available: true,
        capped: snap.size >= 200,
      };
    } catch (err) {
      logger.warn("dashboardService.duplicate_payments_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
      return { rows: [], available: false, capped: false };
    }
  }

  /**
   * 9. Payment Reconciliation
   *
   * Period attribution (settlement basis):
   *  - payments are bucketed by their captured/verified time
   *    (`capturedAt`, from `payment.verifiedAt`), not the order creation time;
   *  - COMPLETED refunds are bucketed by `completedAt` (settlement), not the
   *    request's `createdAt`.
   * Availability and cap flags travel with the money so a failed or truncated
   * read can never render as an exact ₹0.00 total.
   */
  async getPaymentReconciliation(
    from: string,
    to: string,
  ): Promise<{
    count: number;
    totalPaise: number;
    refundedPaise: number;
    reconciliationStatus: "clear" | "needs_review" | "unavailable";
    discrepancies: Array<{ paymentId: string; reason: string }>;
    paymentsAvailable: boolean;
    refundsAvailable: boolean;
    paymentsCapped: boolean;
    refundsCapped: boolean;
  }> {
    const [paymentsRead, refundsRead] = await Promise.all([
      this.fetchPayments(),
      this.fetchRefunds(),
    ]);
    const fromMillis = toMillis(from);
    const toMillisVal = toMillis(to) || Date.now();

    const paymentsInRange = paymentsRead.rows.filter((p) => {
      const m = toMillis(p.capturedAt || p.createdAt);
      return m >= fromMillis && m <= toMillisVal;
    });

    const totalPaise = paymentsInRange.reduce((acc, p) => acc + p.amountPaise, 0);

    const refundsInRange = refundsRead.rows.filter((r) => {
      // Only settled (COMPLETED) refunds reduce the captured total, matching
      // getDashboardSnapshot — PENDING/FAILED never left the gateway.
      if (r.status !== "COMPLETED") return false;
      const m = toMillis(r.completedAt || r.createdAt);
      return m >= fromMillis && m <= toMillisVal;
    });

    const refundedPaise = refundsInRange.reduce((acc, r) => acc + r.amountPaise, 0);

    const discrepancies: Array<{ paymentId: string; reason: string }> = [];
    let reconciliationStatus: "clear" | "needs_review" | "unavailable" = "unavailable";
    // `payment_discrepancies` is brand-only. A scoped caller cannot read the
    // queue at all, so the honest outcome stays "unavailable" — issuing the
    // query would only surface permission-denied, and a denied read is not
    // proof that the queue is clear.
    if (this.canReadBrandOnly()) {
      try {
        const [snap, allowed] = await Promise.all([
          getDocs(query(
            collection(db, "payment_discrepancies"),
            where("status", "==", "needs_review"),
            where("createdAt", ">=", new Date(fromMillis)),
            where("createdAt", "<=", new Date(toMillisVal)),
            limit(201),
          )),
          this.scopedOrderIds(true),
        ]);
        snap.forEach((doc) => {
          const data = doc.data();
          const createdMillis = toMillis(data.createdAt);
          if (data.status !== "needs_review" || !createdMillis || createdMillis < fromMillis || createdMillis > toMillisVal) return;
          if (allowed && !allowed.has(data.orderId)) return;
          discrepancies.push({
            paymentId: typeof data.razorpayPaymentId === "string" ? data.razorpayPaymentId : doc.id,
            reason: typeof data.reason === "string" ? data.reason : "Failure reason unavailable",
          });
        });
        // A capped read is not proof that the scoped queue is empty.
        if (snap.size < 201) reconciliationStatus = discrepancies.length ? "needs_review" : "clear";
      } catch (err) {
        logger.warn("dashboardService.reconciliation_unavailable", {
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      count: paymentsInRange.length,
      totalPaise,
      refundedPaise,
      reconciliationStatus,
      discrepancies,
      paymentsAvailable: paymentsRead.available,
      refundsAvailable: refundsRead.available,
      paymentsCapped: paymentsRead.capped,
      refundsCapped: refundsRead.capped,
    };
  }

  /**
   * 10. Stores Directory from Firestore
   *
   * Loop 21/120 (partner blocker #2): the fabricated fallbackStores() path
   * was removed. A failed Firestore read now rethrows so callers surface a
   * real error state; an empty backend returns [] so callers surface an
   * honest empty state. No mock directory is ever served to production.
   *
   * W9-R3-F1: state is derived from the fields writers actually store
   * (`isOpen` + the staff-close markers) — never a `status || "OPEN"` default
   * — and the prep/distance defaults are gone: an absent value stays null.
   */
  async getStores(params: { city?: string; query?: string } = {}): Promise<StoreResponse[]> {
    return (await this.readStoreDirectory(params)).rows;
  }

  /**
   * W12-R3-F11: the same directory read with its bounded-read envelope kept, so
   * a caller that renders the list can disclose that a saturated page (100
   * rows) is a lower bound instead of implying a complete directory.
   * Throws on a failed read, exactly like `getStores` (the widget's error card).
   */
  async getStoresRead(
    params: { city?: string; query?: string } = {},
  ): Promise<BoundedRead<StoreResponse>> {
    return this.readStoreDirectory(params);
  }

  /**
   * The same bounded read, reported as a `BoundedRead` so a FAILED directory
   * read is a state of its own (available: false) instead of an empty list
   * that reads like "no stores". `getStores` still throws for the widget's
   * error card; live counts consume this shape.
   */
  async fetchStoresRead(
    params: { city?: string; query?: string } = {},
  ): Promise<BoundedRead<StoreResponse>> {
    try {
      return await this.readStoreDirectory(params);
    } catch (err) {
      logger.warn("dashboardService.stores_directory_unavailable", {
        message: err instanceof Error ? err.message : String(err),
      });
      return { rows: [], available: false, capped: false };
    }
  }

  private async readStoreDirectory(
    params: { city?: string; query?: string } = {},
  ): Promise<BoundedRead<StoreResponse>> {
    let stores: StoreResponse[] = [];
    let capped = false;

    try {
      // Bounded: directory holds tens of stores; never pull unbounded.
      const snap = await getDocs(query(collection(db, "admin_stores"), limit(100)));
      // A page that hit the cap is a lower bound, never a complete directory.
      capped = typeof snap.size === "number" && snap.size >= 100;

      if (!snap.empty) {
        snap.forEach((doc) => {
          stores.push(mapStoreDoc(doc.id, doc.data() as Record<string, unknown>));
        });
      }
    } catch (err) {
      // Nope — no fixture fallback. Fail loudly so react-query surfaces the
      // error card with retry instead of serving forged store data.
      console.error("dashboardService.getStores failed:", err);
      throw err;
    }

    if (params.city && params.city !== "all") {
      stores = stores.filter((s) => s.city.toLowerCase() === params.city?.toLowerCase());
    }

    if (params.query) {
      const qLower = params.query.toLowerCase();
      stores = stores.filter(
        (s) =>
          s.name.toLowerCase().includes(qLower) ||
          s.address.toLowerCase().includes(qLower) ||
          s.city.toLowerCase().includes(qLower),
      );
    }

    return { rows: stores, available: true, capped };
  }

  /**
   * 11. Sync History (Clean standby state)
   */
  async getSyncHistory(): Promise<MenuSyncLog[]> {
    return [];
  }

  /**
   * 12. Sync Health (Honest standby state)
   */
  async getSyncHealth(): Promise<PetpoojaSyncHealth> {
    return {
      status: "standby",
      connected: false,
      message: "Awaiting live merchant Petpooja credentials",
    };
  }
}

export const dashboardService = new DashboardService();
