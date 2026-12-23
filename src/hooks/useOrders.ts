import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { db } from '@/config/firebase';
import {
  collection,
  doc,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  Timestamp,
} from 'firebase/firestore';
import type { Order, OrderStatus } from '@/types';
import {
  fetchAliasedStoreOrders,
  normalizeOrderDoc,
  orderDocTimeMs,
} from '@/utils/orderContract';
import { chunkOrderBranchIds, isGlobalRole, resolveOrderReadScope, resolveScopedBranchIds } from '@/utils/branchScope';
import { OPEN_ORDER_PAGE_SIZE, pageWasCapped } from '@/utils/orderWindow';
import { branchIdForDeliveryStore } from '@/utils/storeBranchRegistry';
import { orderMatchesDateRange } from '@/utils/orderBoardFilters';
import { isStaleOrderConflict } from '@/utils/orderConflict';

/**
 * Demo seeds are DEV-only (Runbook §8). Production shows real orders or an
 * explicit empty/error state — never invented customers and revenue.
 */
const ALLOW_DEMO_SEEDS = import.meta.env.DEV;

/**
 * Dev-only seed orders shown when a store's order board is genuinely EMPTY
 * (never as an error fallback — a failed read throws and the UI surfaces the
 * error instead). Runbook §8 honesty: fabrications are visibly labeled
 * ([DEMO] name prefix) and carry NO invented backend-state claims — nothing
 * here asserts a completed payment, a Petpooja push, or a printed KOT. These
 * are UI-flow fixtures, not records of money/POS/KOT events.
 *
 * Build-time DEV gate (round-1 idiom from paymentsData.ts): the fixture
 * literals live inside an `import.meta.env.DEV ? ... : []` ternary so the
 * minifier folds the whole branch away from production bundles. The exported
 * function keeps its signature so callers and honesty tests are unchanged.
 * Every seed carries `isDemoSeed` so the KDS alarm path can exclude demo
 * tickets while still rendering them.
 */
const DEMO_SEED_ORDERS: Order[] = import.meta.env.DEV
  ? [
    {
      id: 'ord_901',
      customerId: 'cust_01',
      customerName: '[DEMO] Aarav Mehta',
      customerPhone: '+91 98251 12345',
      branchId: 'branch_surat_01',
      branchName: 'Surat Adajan',
      city: 'Surat',
      items: [
        {
          itemId: 'itm_paneer_makhani_burst',
          petpoojaItemId: 'PP-BRG-103',
          name: 'Paneer Makhani Burst Burger',
          quantity: 2,
          price: 199,
        },
        {
          itemId: 'itm_peri_peri_fries',
          petpoojaItemId: 'PP-SDE-301',
          name: 'Peri-Peri Crinkle Fries',
          quantity: 1,
          price: 99,
        },
      ],
      subtotal: 497,
      tax: 25,
      deliveryFee: 30,
      total: 552,
      orderType: 'delivery',
      status: 'preparing',
      paymentMethod: 'razorpay',
      paymentStatus: 'pending',
      petpoojaSyncStatus: 'pending',
      kotPrinted: false,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
      isDemoSeed: true,
    },
    {
      id: 'ord_902',
      customerId: 'cust_02',
      customerName: '[DEMO] Pooja Patel',
      customerPhone: '+91 99099 87654',
      branchId: 'branch_ahmedabad_01',
      branchName: 'Ahmedabad SG Highway',
      city: 'Ahmedabad',
      items: [
        {
          itemId: 'itm_cheese_lava_monster',
          petpoojaItemId: 'PP-BRG-104',
          name: 'Cheese Lava Monster Burger',
          quantity: 1,
          price: 249,
        },
      ],
      subtotal: 249,
      tax: 12,
      deliveryFee: 0,
      total: 261,
      orderType: 'takeaway',
      status: 'ready',
      paymentMethod: 'upi',
      paymentStatus: 'pending',
      petpoojaSyncStatus: 'pending',
      kotPrinted: false,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
      isDemoSeed: true,
    },
    {
      id: 'ord_903',
      customerId: 'cust_03',
      customerName: '[DEMO] Rohan Sharma',
      customerPhone: '+91 98791 23456',
      branchId: 'branch_surat_01',
      branchName: 'Surat Adajan',
      city: 'Surat',
      items: [
        {
          itemId: 'itm_classic_crunch',
          petpoojaItemId: 'PP-BRG-101',
          name: 'Classic Veggie Crunch Burger',
          quantity: 2,
          price: 129,
        },
      ],
      subtotal: 258,
      tax: 13,
      deliveryFee: 30,
      total: 301,
      orderType: 'delivery',
      status: 'pending',
      paymentMethod: 'cod',
      paymentStatus: 'pending',
      petpoojaSyncStatus: 'pending',
      kotPrinted: false,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
      isDemoSeed: true,
    },
    {
      id: 'ord_904',
      customerId: 'cust_04',
      customerName: '[DEMO] Neha Kothari',
      customerPhone: '+91 98240 55678',
      branchId: 'branch_ahmedabad_01',
      branchName: 'Ahmedabad SG Highway',
      city: 'Ahmedabad',
      items: [
        {
          itemId: 'itm_smoky_bbq_mushroom',
          petpoojaItemId: 'PP-BRG-105',
          name: 'Smoky BBQ Portobello Burger',
          quantity: 1,
          price: 219,
        },
      ],
      subtotal: 219,
      tax: 11,
      deliveryFee: 30,
      total: 260,
      orderType: 'delivery',
      status: 'delivered',
      paymentMethod: 'razorpay',
      paymentStatus: 'pending',
      petpoojaSyncStatus: 'pending',
      kotPrinted: false,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
      isDemoSeed: true,
    },
  ]
  : [];

export function demoSeedOrders(): Order[] {
  return DEMO_SEED_ORDERS;
}

interface UseOrdersParams {
  status?: OrderStatus | 'all';
  dateRange?: 'today' | 'week' | 'month' | 'all';
}

/**
 * Ownership proof for the rows `useOrders` returns.
 *
 * The fields intentionally mirror `kdsAuthScopeKey`'s inputs so a consumer can
 * compare a full authorisation key instead of guessing from the current user.
 * Present only for genuine cached data (see `ordersDataScope` construction).
 */
export interface OrdersDataScope {
  userId: string | null;
  role: string | null;
  resolvedBranchIds: string[];
  selectedBranchId: string | null;
}

interface ScopedFeed {
  key: string;
  orders: Order[];
  branchIds: string[];
  loading: boolean;
  error: Error | null;
  updatedAt: number;
  /**
   * A7 #2 / r2: the feed's page bound was hit, so older still-open tickets may
   * sit outside the window. It is DATA, not a per-surface guess — the regional
   * KDS reads through this hook and used to advertise a complete board.
   */
  windowCapped: boolean;
}

/**
 * The unscoped read's result. It is an object (not a bare array) because the
 * page bound has to travel with the rows: a caller that only sees the array
 * cannot tell a 500-row page from a 500-row page that had a 501st document.
 */
interface OrdersPage {
  orders: Order[];
  windowCapped: boolean;
  /**
   * The alias-store (Delivery-shaped) read failed, so `orders` is missing
   * every Delivery doc linked through a scoped branch. The direct rows are
   * still genuine data — this flag is what stops the board from presenting
   * them as the complete order set. Never true on a successful alias read,
   * and never set for a role that was refused the alias read up front
   * (`canReadAliasedStoreOrders` — no read was attempted, nothing degraded).
   */
  aliasStoreDegraded: boolean;
  aliasStoreError: string | null;
}

/** Classification of an alias-store read failure for the hook's return value. */
export interface AliasStoreReadDegradation {
  degraded: boolean;
  error: string | null;
}

const ALIAS_STORE_READ_OK: AliasStoreReadDegradation = { degraded: false, error: null };

/**
 * Turn an alias-read rejection into the degradation the hook surfaces.
 * Pure (and unit-tested) so the catch site cannot regress to a bare
 * `console.warn` + success: the message always survives, even for
 * non-Error rejections.
 */
export function describeAliasStoreFailure(err: unknown): AliasStoreReadDegradation {
  const message =
    err instanceof Error && err.message
      ? err.message
      : typeof err === 'string' && err
        ? err
        : 'unknown error';
  return { degraded: true, error: message };
}

/**
 * Honest on-screen copy when the alias read failed, or null when the merged
 * set is whole. Mirrors `orderWindowTruncationNotice`: DATA from the hook,
 * rendered verbatim by the surface — never a guess at completeness.
 */
export function aliasStoreDegradedNotice(state: AliasStoreReadDegradation): string | null {
  if (!state.degraded) return null;
  const detail = state.error ? ` (${state.error})` : '';
  return (
    `Delivery orders for linked outlets could not be loaded${detail} — showing direct ` +
    `orders only, so Delivery tickets may be missing from this view. Retry to reload them.`
  );
}

/** Bump failure preserving the server's HTTP status/code (409 stale-conflict
 * handling keys off them; a plain rethrow silently skipped the refresh). */
export class OrderStatusBumpError extends Error {
  readonly status?: number;
  readonly code?: string;
  constructor(message: string, fields: { status?: number; code?: string } = {}) {
    super(message);
    this.name = 'OrderStatusBumpError';
    if (fields.status !== undefined) this.status = fields.status;
    if (fields.code !== undefined) this.code = fields.code;
  }
}

/** Copy status/code off any thrown shape onto an OrderStatusBumpError. */
export function asOrderStatusBumpError(error: unknown): OrderStatusBumpError {
  if (error instanceof OrderStatusBumpError) return error;
  const rec = (error && typeof error === 'object' ? error : {}) as {
    message?: unknown; status?: unknown; code?: unknown;
  };
  const message =
    error instanceof Error && error.message ? error.message
    : typeof rec.message === 'string' && rec.message ? rec.message
    : typeof error === 'string' && error ? error
    : 'Status update failed — the order is unchanged.';
  return new OrderStatusBumpError(message, {
    ...(typeof rec.status === 'number' && Number.isFinite(rec.status) ? { status: rec.status } : {}),
    ...(typeof rec.code === 'string' && rec.code ? { code: rec.code } : {}),
  });
}

/**
 * True when a bump failed because the shown status was stale (another terminal
 * moved the order). Delegates to the ONE classifier in
 * `@/utils/orderConflict`: a 409 alone is not proof, because the server also
 * answers 409 for real refusals (DISPATCH_RIDER_REQUIRED, DELIVERY_OTP_REQUIRED,
 * ORDER_NOT_PAID, …) that a refresh can never fix.
 *
 * Kept as the hook's exported name so existing importers/tests keep working.
 */
export function isStaleStatusConflict(error: unknown): boolean {
  return isStaleOrderConflict(error);
}

export interface OrdersBoardCompleteness {
  complete: boolean;
  windowCapped: boolean;
  aliasStoreDegraded: boolean;
  aliasStoreError: string | null;
}

/** A board is complete only when neither completeness flag is set — callers
 * must not reconstruct this from row count (filters hide the cap). */
export function ordersBoardCompleteness(state: {
  windowCapped: boolean;
  aliasStoreDegraded: boolean;
  aliasStoreError?: string | null;
}): OrdersBoardCompleteness {
  const windowCapped = state.windowCapped === true;
  const aliasStoreDegraded = state.aliasStoreDegraded === true;
  return {
    complete: !windowCapped && !aliasStoreDegraded,
    windowCapped,
    aliasStoreDegraded,
    aliasStoreError: state.aliasStoreError ?? null,
  };
}

/**
 * Branch-staff/owner projection for the unscoped read: keep rows from EVERY
 * assigned outlet (the analytics `branchIds.includes(o.branchId)` rule), not
 * just `branchIds[0]`. A multi-outlet owner assigned [y, z] must see both
 * boards; the old first-branch clamp silently hid the second outlet. Other
 * roles pass through untouched (their scope is enforced by the query itself).
 */
export function filterOrdersToAssignedBranches(
  orders: Order[],
  role: string | null | undefined,
  branchIds: readonly string[] | undefined | null,
): Order[] {
  if (role !== 'branch_owner' && role !== 'branch_staff') return orders;
  if (!branchIds?.length) return orders;
  return orders.filter((o) => !!o.branchId && branchIds.includes(o.branchId));
}

/**
 * One shared empty list for the not-yet-scoped fallback. Consumers key effects
 * on these arrays (the KDS seeding effect does), so a fresh `[]` per render is
 * an identity change, not "no change".
 */
const NO_SCOPED_ORDERS: Order[] = [];
const NO_SCOPED_BRANCHES: string[] = [];

function useScopedOrderFeed(user: ReturnType<typeof useAuthStore.getState>['user'], selection: string | null) {
  const scoped = !!user && !['brand_owner', 'developer', 'support'].includes(user.role);
  // The assignment ORDER is not an access dimension: [y,z] and [z,y] grant the
  // same rows. Canonicalise the set so an equivalent reorder keeps the live
  // subscriptions instead of tearing them down and re-reading the same scope.
  // A malformed claim shape is treated as "no assignment" rather than crashing
  // the render before the scope resolver can fail closed.
  const assignedBranchIds = Array.isArray(user?.branchIds) ? user.branchIds : [];
  const assignedKey = [...new Set(assignedBranchIds)].sort();
  const key = JSON.stringify([user?.id, user?.role, assignedKey, selection]);
  const [generation, setGeneration] = useState(0);
  const [feed, setFeed] = useState<ScopedFeed>({ key: '', orders: [], branchIds: [], loading: true, error: null, updatedAt: 0, windowCapped: false });

  useEffect(() => {
    if (!scoped || !user) return;
    let active = true;
    let revision = 0;
    let orderUnsubscribers: Array<() => void> = [];
    const clearListeners = () => { orderUnsubscribers.forEach((unsubscribe) => unsubscribe()); orderUnsubscribers = []; };
    const fail = (error: Error) => {
      if (!active) return;
      revision++;
      clearListeners();
      setFeed({ key, orders: [], branchIds: [], loading: false, error, updatedAt: 0, windowCapped: false });
    };
    const start = (registry: unknown) => {
      revision++;
      const currentRevision = revision;
      clearListeners();
      const { branchIds } = resolveOrderReadScope(user.role, Array.isArray(user.branchIds) ? user.branchIds : [], selection, registry);
      const chunks = chunkOrderBranchIds(branchIds);
      // Ownership is provable only from a server-confirmed snapshot. A denied
      // or empty scope starts no listener, so it must NOT advertise a
      // descriptor — an empty board is not verified data.
      setFeed({ key, orders: [], branchIds, loading: chunks.length > 0, error: null, updatedAt: 0, windowCapped: false });
      const pages = new Map<number, Array<{ id: string; data: Record<string, any> }>>();
      const cappedChunks = new Map<number, boolean>();
      chunks.forEach((chunk, index) => {
        const unsubscribe = onSnapshot(
          query(collection(db, 'orders'), where('branchId', 'in', chunk), orderBy('createdAt', 'desc'), limit(OPEN_ORDER_PAGE_SIZE)),
          (snapshot) => {
            if (!active || revision !== currentRevision) return;
            pages.set(index, snapshot.docs.map((row) => ({ id: row.id, data: row.data() })).filter((row) => chunk.includes(row.data.branchId)));
            const merged = new Map([...pages.values()].flat().map((row) => [row.id, row]));
            const sorted = [...merged.values()].sort((a, b) => orderDocTimeMs(b.data) - orderDocTimeMs(a.data));
            // A7 #2 / r2: BOTH bounds are disclosed. A single full chunk proves
            // that branch has older rows outside the window; a merged board
            // sliced down to one page proves the slice dropped rows. Reading
            // only the chunk size missed the second case entirely.
            cappedChunks.set(index, pageWasCapped(snapshot.docs.length));
            const capped =
              pageWasCapped(sorted.length) ||
              [...cappedChunks.values()].some(Boolean);
            const orders = sorted
              .slice(0, OPEN_ORDER_PAGE_SIZE)
              .map((row) => normalizeOrderDoc(row.id, row.data));
            const complete = pages.size === chunks.length;
            // CACHE-ONLY pages are not verified data: Firestore emits the local
            // cache first on every (re)subscribe, and stamping `Date.now()` here
            // let a frozen regional makeline claim "Live / data 0s old" (the
            // age chip was reset by the very cache read that should have raised
            // suspicion). Cache rows are still published (the board is
            // reconnect-tolerant) but `updatedAt: 0` never asserts freshness.
            const serverFresh =
              snapshot.metadata?.fromCache !== true &&
              snapshot.metadata?.hasPendingWrites !== true;
            setFeed({
              key,
              orders: complete ? orders : [],
              branchIds,
              loading: !complete,
              error: null,
              updatedAt: complete && serverFresh ? Date.now() : 0,
              windowCapped: complete ? capped : false,
            });
          },
          (error) => { if (revision === currentRevision) fail(error); },
        );
        orderUnsubscribers.push(unsubscribe);
      });
    };
    setFeed({ key, orders: [], branchIds: [], loading: true, error: null, updatedAt: 0, windowCapped: false });
    const unsubscribeRegistry = user.role === 'regional_manager'
      ? onSnapshot(doc(db, 'admins', user.id), { includeMetadataChanges: true }, (snapshot) => {
          if (!active) return;
          // Cached registry data cannot prove a current assignment.
          start(snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites || !snapshot.exists() ? null : snapshot.data());
        }, fail)
      : (start(null), () => {});
    return () => { active = false; revision++; unsubscribeRegistry(); clearListeners(); };
  }, [key, scoped, generation]);

  const current = feed.key === key
    ? feed
    : { key, orders: NO_SCOPED_ORDERS, branchIds: NO_SCOPED_BRANCHES, loading: true, error: null, updatedAt: 0, windowCapped: false };
  // Stable like React Query's `refetch`: consumers list it in effect deps.
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  return { scoped, ...current, refresh };
}

export function useOrders(params: UseOrdersParams = {}) {
  const { user } = useAuthStore();
  const { selectedCity, selectedBranchId } = useAppStore();
  const queryClient = useQueryClient();
  const scopedFeed = useScopedOrderFeed(user, selectedBranchId);

  /**
   * The branch scope this read is actually clamped to. The product filter
   * below narrows branch_owner/staff rows to their FULL assigned set
   * (`branchIds.includes(o.branchId)`), so set membership — not assignment
   * order — drives the projection; this normalised scope is what the cache
   * entry is keyed by.
   */
  const resolvedBranchIds = useMemo(
    () =>
      [...new Set(resolveScopedBranchIds(user, selectedBranchId).map((id) => String(id).trim()))]
        .filter((id) => id.length > 0)
        .sort(),
    [user, selectedBranchId]
  );

  // No raw-primary key dimension: the branch_owner/staff projection below is
  // set membership over the full assignment, so `[y,z]` → `[z,y]` serves the
  // same rows from the same normalised scope (`resolvedBranchIds`).

  /**
   * The actual `in` operand of the direct read: the RAW resolver output capped
   * to the first ten, with ONLY its order normalised.
   *
   * Order matters. `queryFn` calls
   * `where('branchId', 'in', resolveScopedBranchIds(user, selection).slice(0, 10))`
   * — resolved FIRST, capped SECOND. Sorting before the cap would change which
   * ten branches are queried, i.e. silently alter query semantics.
   *
   * The VALUES are never trimmed, string-coerced or filtered: `queryFn` passes
   * them through verbatim, so whitespace-only differences are genuinely
   * different operands and must not share a cache entry. Only duplicate
   * detection and ordering are normalised, and only AFTER the cap.
   *
   * The alias read consumes the FULL raw scope (every branch, order intact),
   * so that exact array is also a key dimension (`rawScopeBranchIds` below):
   * a reorder/duplication of the full scope must never serve a cache entry
   * fetched under a different alias operand.
   */
  const directReadBranchIds = useMemo(() => {
    const raw = resolveScopedBranchIds(user, selectedBranchId);
    const capped = raw.slice(0, 10);
    return [...new Set(capped)].sort();
  }, [user, selectedBranchId]);

  /**
   * The FULL raw scope, verbatim (order, duplicates, whitespace intact). This
   * is the exact operand the alias read receives, so it is pinned in the
   * query key below: identity/scope changes that only move this array must
   * refetch rather than inherit the previous identity's cached alias rows.
   */
  const rawScopeBranchIds = useMemo(
    () => resolveScopedBranchIds(user, selectedBranchId),
    [user, selectedBranchId]
  );

  const {
    data: page = { orders: [] as Order[], windowCapped: false, aliasStoreDegraded: false, aliasStoreError: null },
    isLoading,
    error,
    refetch,
    dataUpdatedAt,
    isPlaceholderData,
  } = useQuery<OrdersPage>({
    // Provenance boundary. The key carries the dimensions proven to drive this
    // query: uid, role, city, selection, params, the full normalised branch
    // scope, the actual capped `in` operand with its raw values preserved, and
    // the full raw scope verbatim — the alias read's exact operand. The
    // normalised full set alone was insufficient: it hides which ten raw
    // branches the direct read asked for. (No raw-primary dimension: the
    // branch projection is set membership, order-insensitive by design.)
    queryKey: [
      'orders',
      user?.id,
      user?.role,
      selectedCity,
      selectedBranchId,
      params,
      resolvedBranchIds,
      directReadBranchIds,
      rawScopeBranchIds,
    ],
    queryFn: async (): Promise<OrdersPage> => {
      // The UI selection is user-writable (localStorage) — scoped roles are
      // clamped to their assigned branches; a scoped role with no branches
      // sees nothing, never the global collection. The operand is the exact
      // `rawScopeBranchIds` array pinned in the query key for this render, so
      // the fetch can never run under a scope its cache entry does not name.
      const scopeBranchIds = rawScopeBranchIds;
      if (!scopeBranchIds.length && !isGlobalRole(user?.role))
        return {
          orders: [],
          windowCapped: false,
          aliasStoreDegraded: false,
          aliasStoreError: null,
        };

      // Order BEFORE limiting: sorting an arbitrary 100 document names cannot
      // recover newer orders excluded by the limit. Scoped reads require the
      // branchId/createdAt composite already declared in the root manifest.
      // An unavailable index is a query error, never an unordered success.
      // Legacy mixed createdAt types still require data normalization: server
      // ordering groups Firestore value types; the merge sort is page-local.
      const toRawDocs = (snap: {
        docs: Array<{ id: string; data: () => unknown }>;
      }): Array<{ id: string; data: Record<string, any> }> =>
        snap.docs.map((d) => ({
          id: d.id,
          data: d.data() as Record<string, any>,
        }));

      // The ROLE THIS READ runs under: the identity the query key pins.
      //
      // Deliberately the RENDER-captured `user`, not `getState()`: every other
      // scope decision in this queryFn (and the key itself) is built from that
      // same closure value. Mixing in a live read would let an identity change
      // mid-flight pair a NEW role with the OLD scope — i.e. widen the
      // privileged alias read past what the cache entry was keyed for.
      const readRole = user?.role ?? null;

      let rawDocs: Array<{ id: string; data: Record<string, any> }> = [];
      // A7 #2 / r2: whether any READ in this query hit its page bound. Tracked
      // here, not inferred from the filtered list, because a client-side
      // status/city filter can shrink 500 rows to 3 and hide the cap entirely.
      let windowCapped = false;

      if (scopeBranchIds.length > 0) {
        const scopedSnap = await getDocs(
          query(
            collection(db, 'orders'),
            where('branchId', 'in', scopeBranchIds.slice(0, 10)),
            orderBy('createdAt', 'desc'),
            limit(OPEN_ORDER_PAGE_SIZE)
          )
        );
        rawDocs = toRawDocs(scopedSnap);
        windowCapped = windowCapped || pageWasCapped(scopedSnap.docs.length);
      } else {
        // Global role: latest-first ordering on a lone orderBy needs only
        // the automatic single-field index on createdAt.
        // Delivery-shaped orders use placedAt and may have no createdAt.
        // Firestore orderBy excludes a missing field, so merge both schema
        // pages; never substitute an unordered page after an ordered failure.
        const pages = await Promise.all(['createdAt', 'placedAt'].map((field) =>
          getDocs(query(collection(db, 'orders'), orderBy(field, 'desc'), limit(OPEN_ORDER_PAGE_SIZE)))
        ));
        windowCapped = windowCapped || pages.some((page) => pageWasCapped(page.docs.length));
        // A record with both fields belongs to the primary createdAt feed.
        // Otherwise a delayed placedAt snapshot could rewind its status.
        const rows = pages.flatMap((page, index) => toRawDocs(page).filter((doc) =>
          index === 0 || doc.data.createdAt === undefined
        ));
        rawDocs = [...new Map(rows.map((doc) => [doc.id, doc])).values()];
      }

      // Branch-scoped views: also pull Delivery docs whose store links to
      // one of the scoped branches (registry). No-op when nothing is linked and
      // no-op for a role that cannot prove brand-wide access — the helper
      // refuses without sending.
      //
      // Bounded by the SAME page size as the direct read: this queryFn polls
      // every 30s, so an unbounded alias read re-downloaded the outlet's
      // entire Delivery history on every poll. A full alias page sets
      // windowCapped like any other capped read.
      //
      // A FAILED alias read must not degrade into silent success: the direct
      // rows stay (they are genuine data), but the result is flagged
      // degraded with the error message, and surfaces disclose it. Swallowing
      // it here previously dropped every Delivery ticket for a brand user
      // with no trace beyond a console line.
      let aliasStore: AliasStoreReadDegradation = ALIAS_STORE_READ_OK;
      if (scopeBranchIds.length > 0) {
        try {
          // History aliasScope union (adminOrdersService.fetchScopedOrders):
          // a store-id selection alone maps to no Delivery store inside the
          // helper (it looks stores up BY branch), so the selected outlet's
          // mapped branch must ride along or the alias read issues nothing.
          const aliasScope =
            selectedBranchId && selectedBranchId !== 'all'
              ? [...new Set([selectedBranchId, branchIdForDeliveryStore(selectedBranchId)].filter((id): id is string => !!id))]
              : [...scopeBranchIds];
          const aliased = await fetchAliasedStoreOrders(db, aliasScope, {
            role: readRole,
            limit: OPEN_ORDER_PAGE_SIZE,
          });
          windowCapped = windowCapped || pageWasCapped(aliased.length);
          const seen = new Set(rawDocs.map((d) => d.id));
          for (const doc of aliased) {
            if (!seen.has(doc.id)) {
              seen.add(doc.id);
              rawDocs.push(doc);
            }
          }
        } catch (err) {
          aliasStore = describeAliasStoreFailure(err);
          console.warn('Alias store order fetch failed; direct results only, flagged degraded:', err);
        }
      }

      // Normalize ordering within the fetched/aliased pages. This cannot
      // recover documents omitted by any query's limit or missing sort field.
      rawDocs.sort((a, b) => orderDocTimeMs(b.data) - orderDocTimeMs(a.data));

      // Cap honesty: each source read is bounded at OPEN_ORDER_PAGE_SIZE, but
      // the MERGE (direct + alias, or createdAt + placedAt pages) can hold
      // twice that. Returning the untrimmed merge contradicted the disclosed
      // window ("Showing the newest 500 orders") rendered from `windowCapped`.
      // Slice the sorted merge to the same page the scoped feed enforces, and
      // flag the drop — rows beyond the slice are outside the stated window.
      if (rawDocs.length > OPEN_ORDER_PAGE_SIZE) {
        windowCapped = true;
        rawDocs = rawDocs.slice(0, OPEN_ORDER_PAGE_SIZE);
      }

      let list: Order[] = rawDocs.map((d) => normalizeOrderDoc(d.id, d.data));

      // Dev-only seed orders when Firestore is genuinely empty (never as an
      // error fallback — a failed read throws and the UI shows the error).
      if (list.length === 0 && ALLOW_DEMO_SEEDS) {
        list = demoSeedOrders();
      }

      // Branch Staff & Owner Scoping: strictly own branches — every assigned
      // outlet (includes), never just branchIds[0].
      list = filterOrdersToAssignedBranches(list, user?.role, user?.branchIds);

      // City & Branch Filtering for Brand Owner / Dev / Support / Regional
      if (selectedCity && selectedCity !== 'all') {
        list = list.filter((o) => !o.city || o.city.toLowerCase() === selectedCity.toLowerCase());
      }

      if (selectedBranchId && selectedBranchId !== 'all') {
        // A Delivery row for a store-id selection normalizes to the mapped
        // branch id, so accept that id too or the alias rows just fetched
        // are filtered straight back out.
        const selectedBranchForStore = branchIdForDeliveryStore(selectedBranchId);
        list = list.filter(
          (o) => o.branchId === selectedBranchId || o.branchId === selectedBranchForStore
        );
      }

      // Status Filter
      if (params.status && params.status !== 'all') {
        list = list.filter((o) => o.status === params.status);
      }

      // Date Range Filter (client-side, never a server inequality): a
      // `where('createdAt', '>=', …)` would demand a composite index AND
      // silently drop customer docs whose createdAt/placedAt is an ISO
      // string (Firestore only range-serves Timestamps). orderDocTimeMs
      // understands Timestamps, ISO strings and epoch numbers alike.
      // F5 (W15): the window predicate lives in orderBoardFilters, anchored to
      // the IST business day for "today" (device midnight is not the day).
      // One anchor for the whole page so a midnight boundary cannot split rows.
      const rangeNow = new Date();
      list = list.filter((o) =>
        orderMatchesDateRange(o as unknown as Record<string, any>, params.dateRange, rangeNow)
      );

      // The cap travels with the rows. A caller cannot recover it from the
      // length: a client-side filter can turn a capped 500 into 3.
      return {
        orders: list,
        windowCapped,
        aliasStoreDegraded: aliasStore.degraded,
        aliasStoreError: aliasStore.error,
      };
    },
    enabled: !!user && !scopedFeed.scoped,
    // One-shot getDocs: without a poll the "Auto-refreshes" badge was a lie
    // — the list froze at mount until a manual navigation. 30s keeps the
    // orders board current without a listener; the KDS owns its own
    // onSnapshot stream and is unaffected.
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });

  const updateOrderStatus = useMutation({
    mutationFn: async ({
      orderId,
      status,
      expectedStatus,
    }: {
      orderId: string;
      status: OrderStatus;
      /**
       * The status the caller's screen currently shows for this order —
       * lost-update precondition for the server transaction. Optional so a
       * caller with no live status (e.g. a replayed offline queue entry
       * written before this contract existed) still bumps, loudly, rather
       * than silently dropping the action.
       */
      expectedStatus?: OrderStatus;
    }) => {
      // Server-side bump (POST /orders/bumpStatus): branch-checked write in
      // the Delivery-compatible object form. The old direct updateDoc skipped
      // scope enforcement on every KDS bump.
      const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
      try {
        await partnerFunctionsApi.bumpOrderStatus({
          orderId,
          status,
          ...(expectedStatus ? { expectedStatus } : {}),
        });
      } catch (error) {
        // Preserve status/code: dropping them to a plain Error made callers
        // unable to tell a stale-status conflict from any other failure.
        throw asOrderStatusBumpError(error);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
    onError: (error) => {
      // Stale screen: refresh so staff see the server's real status now.
      if (isStaleStatusConflict(error)) {
        queryClient.invalidateQueries({ queryKey: ['orders'] });
        if (scopedFeed.scoped) scopedFeed.refresh();
      }
    },
  });

  /**
   * Provenance descriptor for the rows in `orders`.
   *
   * Returned ONLY when the cache entry behind those rows is genuine data for
   * THIS authorisation scope: a real fetch has completed (`dataUpdatedAt > 0`)
   * and react-query is not serving a placeholder from a previous query. A
   * placeholder is precisely the previous identity's entry, so it can never be
   * ownership proof — and we never stamp the current user onto it.
   */
  const ordersDataScope: OrdersDataScope | null = scopedFeed.scoped
    ? scopedFeed.updatedAt > 0 ? { userId: user?.id ?? null, role: user?.role ?? null, resolvedBranchIds: scopedFeed.branchIds, selectedBranchId: selectedBranchId ?? null } : null
    :
    dataUpdatedAt > 0 && !isPlaceholderData
      ? {
          userId: user?.id ?? null,
          role: user?.role ?? null,
          resolvedBranchIds,
          selectedBranchId: selectedBranchId ?? null,
        }
      : null;

  // Memoised: a new array on every render made consumer effects keyed on
  // `orders` (KDS seeding) set state on every render — an unbounded loop. The
  // rows only change when the feed or a filter changes, exactly as React
  // Query's `data` behaves on the unscoped path.
  const scopedOrders = useMemo(() => {
    // One anchor per recompute: the IST day boundary cannot split rows.
    const rangeNow = new Date();
    return scopedFeed.orders.filter((order) => {
      if (selectedCity && selectedCity !== 'all' && order.city && order.city.toLowerCase() !== selectedCity.toLowerCase()) return false;
      if (params.status && params.status !== 'all' && order.status !== params.status) return false;
      // F5 (W15): same IST-anchored window as the unscoped path.
      if (!orderMatchesDateRange(order as unknown as Record<string, any>, params.dateRange, rangeNow)) return false;
      return true;
    });
  }, [scopedFeed.orders, selectedCity, params.status, params.dateRange]);
  return {
    orders: scopedFeed.scoped ? scopedOrders : page.orders,
    isLoading: scopedFeed.scoped ? scopedFeed.loading : isLoading,
    error: scopedFeed.scoped ? scopedFeed.error : error,
    refetch: scopedFeed.scoped ? scopedFeed.refresh : refetch,
    dataUpdatedAt: scopedFeed.scoped ? scopedFeed.updatedAt : dataUpdatedAt,
    /**
     * A7 #2 / r2 finding 1: the feed hit its page bound, so older still-open
     * tickets may sit outside the window. Every surface that shows a board or a
     * makeline must disclose this — it is the hook's truth, not a guess.
     */
    windowCapped: scopedFeed.scoped ? scopedFeed.windowCapped : page.windowCapped,
    /**
     * The alias-store read failed: `orders` lacks Delivery docs for linked
     * outlets. Render `aliasStoreDegradedNotice(...)` — a degraded board
     * must never look like a complete one. Always false on the scoped feed,
     * which never issues the alias read.
     */
    aliasStoreDegraded: scopedFeed.scoped ? false : page.aliasStoreDegraded,
    aliasStoreError: scopedFeed.scoped ? null : page.aliasStoreError,
    /**
     * Single completeness verdict derived from BOTH flags above, so a capped
     * or alias-degraded board can never be mistaken for a complete one by a
     * consumer that only reads this.
     */
    completeness: ordersBoardCompleteness({
      windowCapped: scopedFeed.scoped ? scopedFeed.windowCapped : page.windowCapped,
      aliasStoreDegraded: scopedFeed.scoped ? false : page.aliasStoreDegraded,
      aliasStoreError: scopedFeed.scoped ? null : page.aliasStoreError,
    }),
    isComplete: ordersBoardCompleteness({
      windowCapped: scopedFeed.scoped ? scopedFeed.windowCapped : page.windowCapped,
      aliasStoreDegraded: scopedFeed.scoped ? false : page.aliasStoreDegraded,
    }).complete,
    updateOrderStatus,
    ordersDataScope,
  };
}
