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
  summarizeCountedSales,
  type OrderRevenueShape,
} from "@/utils/analyticsMath";
import { logger } from "@/core/logging/logger";
import {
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
} from "../types";

/**
 * Normalizes any timestamp representation (Firestore Timestamp, ISO string, or number)
 * into milliseconds since epoch.
 */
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
 * Formats a Date/timestamp into ISO-like date string (YYYY-MM-DD)
 */
function toDayBucket(millis: number): string {
  const d = new Date(millis);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Formats a Date/timestamp into Hour string (YYYY-MM-DD HH:00)
 */
function toHourBucket(millis: number): string {
  const d = new Date(millis);
  const dayStr = toDayBucket(millis);
  const hour = String(d.getHours()).padStart(2, "0");
  return `${dayStr} ${hour}:00`;
}

/**
 * Formats a Date/timestamp into Month string (YYYY-MM)
 */
function toMonthBucket(millis: number): string {
  const d = new Date(millis);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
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
  return {
    status: normalizeOrderStatus(order),
    total: orderPaise(order) / 100,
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
   * picked up. Neither predicate needs a composite index, and both are clamped
   * to the outlet's own link — the scope never widens to another outlet.
   */
  protected async fetchOrders(storeId?: string): Promise<any[]> {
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
      if (scope.branchIds.length === 0) return [];
      const snapshots = await Promise.all(
        chunkOrderBranchIds(scope.branchIds).map((chunk) =>
          getDocs(
            query(
              collection(db, "orders"),
              where("branchId", "in", chunk),
              limit(ORDER_LIMIT),
            ),
          ),
        ),
      );
      const merged = new Map<string, any>();
      for (const snap of snapshots) {
        snap.forEach((doc) => {
          merged.set(doc.id, { id: doc.id, ...doc.data() });
        });
      }
      return Array.from(merged.values()).slice(0, ORDER_LIMIT);
    }

    const filterStoreId = storeId && storeId !== "all" ? storeId : null;
    const branchId = filterStoreId ? await this.storeBranchLink(filterStoreId) : null;

    // Outlet scope is (linked branch) ∪ (this storefront's own store.id), read
    // as two single-field equality queries and merged by doc id. "all"/absent
    // keeps the unfiltered path. A failed store or orders read rejects to the
    // caller's error path instead of being masked as an empty dashboard.
    const scopeFilters: Array<[field: string, value: string] | null> = [];
    if (filterStoreId) {
      if (branchId) scopeFilters.push(["branchId", branchId]);
      scopeFilters.push(["store.id", filterStoreId]);
    } else {
      scopeFilters.push(null);
    }

    const snapshots = await Promise.all(
      scopeFilters.map((filter) =>
        getDocs(
          query(
            collection(db, "orders"),
            ...(filter ? [where(filter[0], "==", filter[1])] : []),
            limit(ORDER_LIMIT),
          ),
        ),
      ),
    );

    const merged = new Map<string, any>();
    for (const snap of snapshots) {
      snap.forEach((doc) => {
        merged.set(doc.id, { id: doc.id, ...doc.data() });
      });
    }
    return Array.from(merged.values());
  }

  /**
   * Helper: Retrieve payments from Firestore (branch-scoped for non-global
   * roles via the linked order id).
   */
  protected async fetchPayments(): Promise<PaymentStats[]> {
    try {
      const scope = await readOrderReadScope(useAuthStore.getState().user);
      // Fail closed: a scoped session with no branches issues no query.
      // An unfiltered `orders` read is denied for these roles, so issuing
      // it would only surface permission-denied where an empty board belongs.
      if (!scope.global && scope.branchIds.length === 0) return [];
      // Reads CAPTURES from `orders` - the server's capture source of truth.
      // There is no production `payments` collection (the backend never writes
      // one), so the old read made every payment KPI a permanent zero.
      //
      // Scoped readers cannot issue the brand-wide newest-first page (no
      // `branchId` predicate, so the rules deny it). No
      // (branchId, createdAt) composite index exists, so each branch chunk is
      // read unordered and newest-first is restored client-side; the page
      // stays bounded at the same 200 the brand-wide read uses.
      const orderedDocs: Array<{ id: string; data: Record<string, any> }> = [];
      if (scope.global) {
        const snap = await getDocs(
          query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(200)),
        );
        snap.forEach((doc) => {
          orderedDocs.push({ id: doc.id, data: doc.data() as Record<string, any> });
        });
      } else {
        const snaps = await Promise.all(
          chunkOrderBranchIds(scope.branchIds).map((chunk) =>
            getDocs(
              query(collection(db, "orders"), where("branchId", "in", chunk), limit(200)),
            ),
          ),
        );
        const merged = new Map<string, Record<string, any>>();
        for (const snap of snaps) {
          snap.forEach((doc) => {
            if (!merged.has(doc.id)) merged.set(doc.id, doc.data() as Record<string, any>);
          });
        }
        for (const [id, data] of [...merged.entries()].sort(
          ([, a], [, b]) =>
            toMillis(b.createdAt ?? b.placedAt) - toMillis(a.createdAt ?? a.placedAt),
        )) {
          if (orderedDocs.length >= 200) break;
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
        payments.push({
          id,
          orderId: id,
          amountPaise: capturedPaise,
          currency: "INR",
          gateway: data.paymentChannel || data.paymentMethod || "RAZORPAY",
          gatewayPaymentId: (readPaymentField("razorpayPaymentId") as string) || "",
          status:
            data.refundStatus === "refunded" ? "REFUNDED" : "CAPTURED",
          capturedAt:
            (readPaymentField("verifiedAt") as string) ||
            data.createdAt ||
            new Date().toISOString(),
          createdAt: data.createdAt || new Date().toISOString(),
        });
      }
      return payments;
    } catch (err) {
      console.warn("dashboardService.fetchPayments failed:", err);
      return [];
    }
  }

  /**
   * Helper: Retrieve refunds from Firestore (branch-scoped for non-global
   * roles via the linked order id).
   *
   * `refunds` is a brand-only collection (`allow read: if isBrandOwner()`),
   * so a non-brand caller gets the honest empty ledger without a query —
   * never a denied read rendered as an error board.
   */
  protected async fetchRefunds(): Promise<RefundStats[]> {
    if (!this.canReadBrandOnly()) return [];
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
          paymentId: data.paymentId || "",
          amountPaise: data.amountPaise || (data.amount ? Math.round(data.amount * 100) : 0),
          status: data.status || "PENDING",
          reason: data.reason || "",
          createdAt: data.createdAt || new Date().toISOString(),
        });
      });
      return refunds;
    } catch (err) {
      console.warn("dashboardService.fetchRefunds failed:", err);
      return [];
    }
  }

  /**
   * Helper: Retrieve users from Firestore (bounded — never an open scan).
   *
   * `users` reads are brand-only by rules design (`users/{uid}` is
   * owner-or-brand, so a collection query is denied for every other role).
   * Non-brand callers get the honest empty shape with NO query — a denied
   * read is not evidence of zero customers, and the Customer Insights widget
   * renders its unavailable state instead of zeros (see CustomerInsights).
   */
  protected async fetchUsers(): Promise<any[]> {
    if (!this.canReadBrandOnly()) return [];
    try {
      const usersSnap = await getDocs(query(collection(db, "users"), limit(500)));
      const users: any[] = [];
      usersSnap.forEach((doc) => {
        users.push({ id: doc.id, ...doc.data() });
      });
      return users;
    } catch (_e) {
      return [];
    }
  }

  /**
   * 1. Live Operations Counts (Firestore client-side aggregation)
   *
   * Loop 15/120: the "Payment/Petpooja Pending" gauges were hardcoded to 0 —
   * stuck gauges hiding real webhook backlogs. They now count the actual
   * unmatched parking docs (server-owned, brand-readable). Unreadable
   * (role/denied) degrades to 0 with a loud warn, like siblings.
   */
  protected async fetchUnmatchedWebhookCount(): Promise<number> {
    // `unmatched_payments` is brand-only; a scoped session has no readable
    // backlog here, so report 0 without a denied query.
    if (!this.canReadBrandOnly()) return 0;
    try {
      const snap = await getDocs(query(collection(db, "unmatched_payments"), limit(100)));
      return snap.size;
    } catch (err) {
      console.warn("dashboardService.fetchUnmatchedWebhookCount failed:", err);
      return 0;
    }
  }

  protected async fetchUnmatchedPetpoojaCount(): Promise<number> {
    // `unmatched_petpooja_orders` is brand-only (same fail-closed rule).
    if (!this.canReadBrandOnly()) return 0;
    try {
      const snap = await getDocs(query(collection(db, "unmatched_petpooja_orders"), limit(100)));
      return snap.size;
    } catch (err) {
      console.warn("dashboardService.fetchUnmatchedPetpoojaCount failed:", err);
      return 0;
    }
  }

  async getLiveCounts(storeId?: string): Promise<DashboardCounts> {
    const [orders, payments, refunds, stores, paymentWebhooksPending, petpoojaWebhooksPending] =
      await Promise.all([
        this.fetchOrders(storeId),
        this.fetchPayments(),
        this.fetchRefunds(),
        // Loop 21/120: stores directory fetch is now wrapped — if Firestore
        // is down, live counts degrade to 0 (same as every sibling). The
        // real error surfaces in useStores() via StoreOverview's error card.
        this.getStores().catch((err) => {
          console.warn(
            "dashboardService.getLiveCounts: stores directory unavailable, live counts degraded:",
            err,
          );
          return [];
        }),
        this.fetchUnmatchedWebhookCount(),
        this.fetchUnmatchedPetpoojaCount(),
      ]);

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
    for (const payment of payments) {
      const createdMillis = toMillis(payment.capturedAt || payment.createdAt);
      if (createdMillis >= oneDayAgo && payment.status === "CAPTURED") {
        paymentsCapturedLast24h++;
      }
    }

    const refundsPendingCount = refunds.filter((r) => r.status === "PENDING").length;
    const storesActive = stores.filter((s) => s.status === "OPEN").length;

    return {
      ordersLast24h,
      ordersActive,
      paymentsCapturedLast24h,
      refundsPendingCount,
      petpoojaWebhooksPending,
      paymentWebhooksPending,
      realtimeSessionsActive: storesActive,
      storesActive,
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
    const fromMillis = toMillis(params.from);
    const toMillisVal = toMillis(params.to) || Date.now();

    const [counts, allOrders, refunds] = await Promise.all([
      this.getLiveCounts(params.storeId),
      this.fetchOrders(params.storeId),
      this.fetchRefunds(),
    ]);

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
      if (order.pricing?.couponDiscount && order.pricing.couponDiscount > 0) {
        offerRedemptions++;
      }
      const status = normalizeOrderStatus(order);

      statusMap.set(status, (statusMap.get(status) || 0) + 1);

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

    // Refunds in range
    let refundsPaise = 0;
    for (const refund of refunds) {
      const rMillis = toMillis(refund.createdAt);
      if (rMillis >= fromMillis && rMillis <= toMillisVal && refund.status === "COMPLETED") {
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
    const aov = countedSales.averageOrderValue * 100;

    const revenue: RevenueSummary = {
      totalRevenuePaise,
      netRevenuePaise,
      refundsPaise,
      orderCount,
      aov,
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
    /** False when the caller cannot read `users` — the widget must render its
     * unavailable state instead of the (honest-empty) zero KPIs. */
    customersAvailable: boolean;
    offerRedemptions: number;
  }> {
    const snapshot = await this.getDashboardSnapshot(params);

    // Fetch user counts for CustomerInsight. Non-brand roles cannot read
    // `users` (fetchUsers returns [] without a query), so the counts stay an
    // honest empty and the availability flag tells the widget to say so.
    const customersAvailable = this.canReadBrandOnly();
    const users = await this.fetchUsers();
    const totalActive = users.length;
    let newCustomers = 0;
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const u of users) {
      const created = toMillis(u.createdAt);
      if (created >= sevenDaysAgo) {
        newCustomers++;
      }
    }

    const returningCustomers = Math.max(0, totalActive - newCustomers);
    const customers: CustomerInsight = {
      newCustomers,
      returningCustomers,
      totalActive,
    };

    // Offer redemptions come from the snapshot's own orders read (already
    // date- and store-scoped there) — re-fetching orders here repeated the
    // priciest query on every analytics load for one counter.

    return {
      revenue: snapshot.revenue,
      statusBreakdown: snapshot.statusBreakdown,
      topProducts: snapshot.topProducts,
      customers,
      customersAvailable,
      offerRedemptions: snapshot.offerRedemptions,
    };
  }

  /**
   * 4. Revenue Time Series (Bucketed by day/hour/month)
   */
  async getRevenueSeries(params: {
    from: string;
    to: string;
    granularity: "hour" | "day" | "week" | "month";
    storeId?: string;
  }): Promise<Array<{ bucket: string; value: number }>> {
    const orders = await this.fetchOrders(params.storeId);
    const fromMillis = toMillis(params.from);
    const toMillisVal = toMillis(params.to) || Date.now();

    const bucketMap = new Map<string, number>();

    for (const order of orders) {
      const orderMillis = toMillis(order.placedAt || order.createdAt);
      if (orderMillis >= fromMillis && orderMillis <= toMillisVal) {
        // The sparkline sits inside the same KPI card as the total, so it must
        // obey the same counted-sale rule (no unpaid online order, no void).
        if (!isCountedSaleOrder(toRevenueShape(order))) continue;
        let bucket: string;
        if (params.granularity === "hour") {
          bucket = toHourBucket(orderMillis);
        } else if (params.granularity === "month") {
          bucket = toMonthBucket(orderMillis);
        } else {
          bucket = toDayBucket(orderMillis);
        }

        const totalPaise = orderPaise(order);

        bucketMap.set(bucket, (bucketMap.get(bucket) || 0) + totalPaise);
      }
    }

    const series = Array.from(bucketMap.entries())
      .map(([bucket, value]) => ({ bucket, value }))
      .sort((a, b) => a.bucket.localeCompare(b.bucket));

    // If empty, return at least current day with 0 to render cleanly
    if (series.length === 0) {
      return [{ bucket: toDayBucket(Date.now()), value: 0 }];
    }

    return series;
  }

  /**
   * 5. Order Count Time Series (Bucketed by day/hour/month)
   */
  async getOrderSeries(params: {
    from: string;
    to: string;
    granularity: "hour" | "day" | "week" | "month";
    storeId?: string;
  }): Promise<Array<{ bucket: string; value: number }>> {
    const orders = await this.fetchOrders(params.storeId);
    const fromMillis = toMillis(params.from);
    const toMillisVal = toMillis(params.to) || Date.now();

    const bucketMap = new Map<string, number>();

    for (const order of orders) {
      const orderMillis = toMillis(order.placedAt || order.createdAt);
      if (orderMillis >= fromMillis && orderMillis <= toMillisVal) {
        // Counted sales only — an unpaid online order is not an order yet.
        if (!isCountedSaleOrder(toRevenueShape(order))) continue;
        let bucket: string;
        if (params.granularity === "hour") {
          bucket = toHourBucket(orderMillis);
        } else if (params.granularity === "month") {
          bucket = toMonthBucket(orderMillis);
        } else {
          bucket = toDayBucket(orderMillis);
        }

        bucketMap.set(bucket, (bucketMap.get(bucket) || 0) + 1);
      }
    }

    const series = Array.from(bucketMap.entries())
      .map(([bucket, value]) => ({ bucket, value }))
      .sort((a, b) => a.bucket.localeCompare(b.bucket));

    if (series.length === 0) {
      return [{ bucket: toDayBucket(Date.now()), value: 0 }];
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
  ): Promise<{ results: PaymentStats[]; total: number }> {
    const payments = await this.fetchPayments();
    let filtered = payments;

    if (params.status) {
      filtered = filtered.filter((p) => p.status.toUpperCase() === params.status?.toUpperCase());
    }

    if (params.from) {
      const fromM = toMillis(params.from);
      filtered = filtered.filter((p) => toMillis(p.createdAt) >= fromM);
    }

    if (params.to) {
      const toM = toMillis(params.to);
      filtered = filtered.filter((p) => toMillis(p.createdAt) <= toM);
    }

    const total = filtered.length;
    const page = params.page || 1;
    const pageSize = params.pageSize || 20;
    const start = (page - 1) * pageSize;
    const results = filtered.slice(start, start + pageSize);

    return { results, total };
  }

  /**
   * 7. Recent Refunds List from Firestore
   */
  async getRecentRefunds(limitCount = 50): Promise<RefundStats[]> {
    const refunds = await this.fetchRefunds();
    return refunds.slice(0, limitCount);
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
  async getDuplicatePayments(windowMinutes = 60): Promise<DuplicatePayment[]> {
    // `payment_discrepancies` is brand-only: no readable duplicate queue for a
    // scoped role, and an unqueryable denial is not evidence of "no duplicates".
    if (!this.canReadBrandOnly()) return [];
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
      return Array.from(duplicates.values());
    } catch (_err) {
      return [];
    }
  }

  /**
   * 9. Payment Reconciliation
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
  }> {
    const [payments, refunds] = await Promise.all([this.fetchPayments(), this.fetchRefunds()]);
    const fromMillis = toMillis(from);
    const toMillisVal = toMillis(to) || Date.now();

    const paymentsInRange = payments.filter((p) => {
      const m = toMillis(p.createdAt);
      return m >= fromMillis && m <= toMillisVal;
    });

    const totalPaise = paymentsInRange.reduce((acc, p) => acc + p.amountPaise, 0);

    const refundsInRange = refunds.filter((r) => {
      const m = toMillis(r.createdAt);
      // Only settled (COMPLETED) refunds reduce the captured total, matching
      // getDashboardSnapshot — PENDING/FAILED never left the gateway.
      return m >= fromMillis && m <= toMillisVal && r.status === "COMPLETED";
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
    };
  }

  /**
   * 10. Stores Directory from Firestore
   *
   * Loop 21/120 (partner blocker #2): the fabricated fallbackStores() path
   * was removed. A failed Firestore read now rethrows so callers surface a
   * real error state; an empty backend returns [] so callers surface an
   * honest empty state. No mock directory is ever served to production.
   */
  async getStores(params: { city?: string; query?: string } = {}): Promise<StoreResponse[]> {
    let stores: StoreResponse[] = [];

    try {
      // Bounded: directory holds tens of stores; never pull unbounded.
      const snap = await getDocs(query(collection(db, "admin_stores"), limit(100)));

      if (!snap.empty) {
        snap.forEach((doc) => {
          const d = doc.data();
          stores.push({
            id: doc.id,
            name: d.name || "Store",
            address: d.address || "",
            city: d.city || "",
            state: d.state || "",
            pincode: d.pincode || "",
            country: d.country || "India",
            phone: d.phone || null,
            latitude: d.latitude || null,
            longitude: d.longitude || null,
            status: d.status || "OPEN",
            turnOnAt: d.turnOnAt || null,
            minPrepMinutes: d.minPrepMinutes || 15,
            distanceKm: d.distanceKm || 0,
          });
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

    return stores;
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
