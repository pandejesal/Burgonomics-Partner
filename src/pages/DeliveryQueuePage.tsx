import React, { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  PorterDispatchCard,
  RiderAssignmentModal,
  deriveDeliveryFeedState,
  usePorterLogistics,
} from '@/features/delivery';
import {
  Bike,
  Search,
  Zap,
  Clock,
  AlertTriangle,
  ChevronRight,
} from 'lucide-react';
import type { Order } from '@/types';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { useOrders } from '@/hooks/useOrders';
import { canReadAliasedStoreOrders } from '@/utils/orderContract';
import { deliveryStoreIdsForBranches } from '@/utils/storeBranchRegistry';
import { isActiveDeliveryOrder } from '@/features/delivery/utils/dispatchability';
import { hasAssignedRider } from '@/features/delivery/riderEvidence';
import { canWriteOrderStatusRole } from '@/features/orders/orderWriteRoles';
import { appConfig } from '@/core/config/env';

/**
 * The branch switcher persists `'all'` for "no outlet selected" (see
 * branchScope/useOrders, which skip the branch filter in that case).
 * Passing `'all'` raw into isActiveDeliveryOrder would require every
 * order's branchId to literally be `'all'` and empty the queue, so —
 * like those readers — treat `'all'` (and empty) as no selection.
 *
 * `accessibleBranchIds` is the branch directory this account can actually
 * read. A persisted selection can outlive access to that outlet (role change,
 * transfer, another account on the same terminal); the orders feed is already
 * scope-clamped, so filtering by the stale id can only produce an empty board.
 * Clamp it to "all" instead. An empty/absent directory means "not loaded yet"
 * and keeps the selection rather than flashing the unscoped board.
 */
export function resolveDeliveryBranchSelection(
  selectedBranchId: string | null | undefined,
  accessibleBranchIds?: readonly string[] | null,
): string | null {
  const selected = selectedBranchId && selectedBranchId !== 'all' ? selectedBranchId : null;
  if (!selected) return null;
  if (
    accessibleBranchIds &&
    accessibleBranchIds.length > 0 &&
    !accessibleBranchIds.includes(selected)
  ) {
    return null;
  }
  return selected;
}

export function filterActiveDeliveryOrders(
  orders: readonly Order[],
  selectedBranchId?: string | null,
): Order[] {
  const branchId = resolveDeliveryBranchSelection(selectedBranchId);
  return orders.filter((order) => isActiveDeliveryOrder(order, branchId));
}

function deliveryStatusOf(order: Order): string {
  const record = order as unknown as Record<string, unknown>;
  const nested = record.delivery as Record<string, unknown> | undefined;
  const raw = record.deliveryStatus ?? nested?.status;
  return typeof raw === 'string' ? raw : '';
}

/**
 * A rider-cancelled / no-driver order is parked for a fresh dispatch decision
 * (mirrors the card's rebook pill in PorterDispatchCard) — it is not with a
 * courier, however stale a `riderName` or `out_for_delivery` status lingers.
 */
export function orderNeedsCourierRebook(order: Order): boolean {
  const record = order as unknown as Record<string, unknown>;
  const deliveryStatus = deliveryStatusOf(order);
  return (
    record.needsRebook === true ||
    deliveryStatus === 'rider_cancelled' ||
    deliveryStatus === 'no_riders_available'
  );
}

const ASSIGNED_DELIVERY_STATUSES = new Set([
  'driver_allocated',
  'arrived_at_store',
  'manually_assigned',
  'dispatched',
  'in_transit',
]);

/**
 * Whether a courier actually owns this order. A bare `riderName` is NOT
 * evidence (stale names survive released bookings — see riderEvidence), and
 * a rebook-parked order has no courier even if its status still says
 * out_for_delivery.
 */
export function isDispatchedDeliveryOrder(order: Order): boolean {
  const record = order as unknown as Record<string, unknown>;
  const status = String(order.status || '').toLowerCase();
  const deliveryStatus = deliveryStatusOf(order);
  if (status === 'delivered' || status === 'cancelled') return false;
  if (deliveryStatus === 'delivered' || deliveryStatus === 'cancelled') return false;
  if (orderNeedsCourierRebook(order)) return false;
  if (status === 'out_for_delivery') return true;
  // A released/staff-cancelled booking no longer owns the order (mirrors
  // riderEvidence.hasLiveCourierBooking) — the ASSIGNED shortcut below must
  // not resurrect it as in-transit and hide it from the Unassigned rebook tab.
  if (record.dispatchProviderCancel === 'manual-required') return false;
  if (record.dispatchType === 'manual_branch_terminal') return true;
  if (ASSIGNED_DELIVERY_STATUSES.has(deliveryStatus)) return true;
  return hasAssignedRider(order);
}

export type DeliveryQueueFilterTab = 'all' | 'ready' | 'in_transit' | 'unassigned';

/**
 * Tab bucketing, shared by the filter and the KPI counts so they can never
 * disagree: a rebook-parked or rider-less order belongs under Unassigned
 * (where the operator looks to dispatch it), not In-Transit.
 */
export function orderMatchesDeliveryTab(order: Order, tab: DeliveryQueueFilterTab): boolean {
  const isDispatched = isDispatchedDeliveryOrder(order);
  if (tab === 'in_transit') return isDispatched;
  if (tab === 'unassigned') return !isDispatched;
  if (tab === 'ready') return order.status === 'ready' && !isDispatched;
  return true;
}

/**
 * Queue search. Phone matching is digit-normalised on BOTH sides (as on
 * OrdersPage): stored numbers carry `+91`/spaces/dashes, and a raw substring
 * search for the number as spoken aloud ("98765 43210") matched nothing.
 * Fields are String-coerced so a legacy numeric code/phone cannot throw.
 */
export function orderMatchesDeliverySearch(order: Order, rawQuery: string): boolean {
  const q = rawQuery.toLowerCase().trim();
  if (!q) return true;
  const record = order as unknown as Record<string, unknown>;
  const shortCode = String(record.shortCode || record.orderNumber || order.id.slice(-6));
  const matchesCode = shortCode.toLowerCase().includes(q) || order.id.toLowerCase().includes(q);
  const matchesCustomer = String(order.customerName || '').toLowerCase().includes(q);
  const queryDigits = q.replace(/\D/g, '');
  const phoneDigits = String(order.customerPhone || '').replace(/\D/g, '');
  const matchesPhone = queryDigits.length > 0 && phoneDigits.includes(queryDigits);
  const matchesRider = String(order.riderName || '').toLowerCase().includes(q);
  return matchesCode || matchesCustomer || matchesPhone || matchesRider;
}

export function DeliveryQueuePage() {
  // Operator-only in-house rider UI, OFF by default: the pilot has no in-house
  // riders. Enabling it is configuration (VITE_INHOUSE_RIDERS_ENABLED), not a
  // code edit. This only gates the manual assignment controls - server-side
  // dispatch validation still enforces what may actually be assigned.
  const INHOUSE_RIDERS_ENABLED = appConfig.featureFlags.inHouseRidersEnabled;
  // Server /dispatch/* routes admit brand_owner/developer/branch_owner/
  // branch_staff only (same order-write role matrix). support,
  // regional_manager and customer may view the queue but must not be offered
  // dispatch/cancel/rebook controls the server will refuse.
  const role = useAuthStore((s) => s.user?.role);
  const userBranchIds = useAuthStore((s) => s.user?.branchIds);
  const canWriteDispatch = canWriteOrderStatusRole(role);
  const noop = () => undefined;
  const {
    isLoading,
    error: ordersError,
    refetch: refetchOrders,
    accessibleBranchIds,
    branchDirectoryKey,
    quotes,
    loadingQuotes,
    dispatchingOrderIds,
    rebookingOrderIds,
    cancellingOrderIds,
    fareConfirms,
    manualLanes,
    pastingOrderIds,
    fetchOrderQuote,
    dispatchPorter,
    confirmFareDispatch,
    dismissFareConfirm,
    savePorterManual,
    assignInHouseRider,
    cancelPorter,
    rebookPorter,
  rebookOverdue,
    confirmDashboardCancel,
  } = usePorterLogistics();

  // usePorterLogistics filters with the raw persisted selection, so derive
  // the queue here from the (already scope-clamped) useOrders feed with
  // 'all' normalised to no selection — otherwise 'all' empties the queue.
  // The selection is also clamped against the accessible branch directory:
  // a persisted id for an outlet this account cannot see can never match the
  // feed and would render an empty board.
  const selectedBranchId = useAppStore((s) => s.selectedBranchId);
  const effectiveBranchId = useMemo(
    () => resolveDeliveryBranchSelection(selectedBranchId, accessibleBranchIds),
    [selectedBranchId, accessibleBranchIds],
  );
  const { orders: scopedOrders = [] } = useOrders();
  // Branch-scoped roles cannot issue the store.id-shaped Delivery alias read, so
  // linked Delivery tickets never reach this queue. Say the queue is narrowed
  // instead of letting its counts/empty state read as complete (KDS and Orders
  // already disclose this).
  const deliveryAliasExcluded =
    !canReadAliasedStoreOrders(role) &&
    deliveryStoreIdsForBranches(Array.isArray(userBranchIds) ? userBranchIds : []).length > 0;
  const deliveryOrders = useMemo(
    () => filterActiveDeliveryOrders(scopedOrders, effectiveBranchId),
    [scopedOrders, effectiveBranchId],
  );

  // Feed honesty (F06-06 regression): an errored orders read must surface a
  // real error + Retry, never "No Delivery Orders In Queue" — which reads as
  // "no work available" while orders are simply unreadable.
  const feedState = deriveDeliveryFeedState({ isLoading, error: ordersError });

  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<DeliveryQueueFilterTab>('all');
  const [assigningOrder, setAssigningOrder] = useState<Order | null>(null);

  // Honest connectivity: quotes only holds successful dispatch quote
  // responses from this session, so a non-empty map is the only evidence
  // we have that SOME provider's API answered (Borzo or Shadowfax — or a
  // legacy Porter quote). A quote is not provider health, and an empty map
  // is unverified, not dead.
  const dispatcherReachable = Object.keys(quotes).length > 0;

  // Filtered orders list
  const filteredOrders = useMemo(() => {
    return deliveryOrders.filter((order) => {
      // 1. Tab filter
      if (!orderMatchesDeliveryTab(order, filterTab)) return false;

      // 2. Search query
      if (!orderMatchesDeliverySearch(order, searchQuery)) return false;

      return true;
    });
  }, [deliveryOrders, filterTab, searchQuery]);

  // Statistics — rendered only for a readable feed: counting zeros on an
  // errored feed reads as "nothing ready" when orders are simply unreadable.
  const readyCount = deliveryOrders.filter((o) => orderMatchesDeliveryTab(o, 'ready')).length;
  const inTransitCount = deliveryOrders.filter((o) =>
    orderMatchesDeliveryTab(o, 'in_transit'),
  ).length;
  const unassignedCount = deliveryOrders.filter((o) =>
    orderMatchesDeliveryTab(o, 'unassigned'),
  ).length;
  const countsAreLive = feedState === 'ready';

  // Empty-state copy depends on WHY the list is empty: a narrow tab/search is
  // not the same claim as "everything has been allocated or completed".
  const hasActiveQueueFilters = filterTab !== 'all' || searchQuery.trim().length > 0;

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-16 select-none">
      {/* Branch-scoped roles cannot read the Delivery alias: the queue is
          narrowed, and its counts/empty state must not read as complete. */}
      {deliveryAliasExcluded && (
        <p
          role="note"
          className="rounded-2xl border border-amber-500/40 bg-amber-950/40 px-4 py-2.5 text-[11px] font-semibold text-amber-200"
        >
          Delivery-linked orders are not listed for this role, so this queue is
          narrower than the outlet&apos;s full delivery load.
        </p>
      )}

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
        <div>
          <h1 className="text-2xl font-black text-white tracking-wide flex items-center gap-2.5">
            <span>Delivery Queue & Courier Dispatch</span>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-orange-950 border border-orange-500/40 text-orange-400 font-bold">
              3PL Dispatch
            </span>
          </h1>
          <p className="text-xs text-neutral-400">
            Courier dispatch and live fare quotes from the providers configured for this outlet
          </p>
        </div>

        <Link
          to="/orders"
          className="flex min-h-11 items-center gap-1.5 px-4 py-2.5 bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 hover:text-white rounded-xl font-bold text-xs transition-colors"
        >
          <span>All Orders Stream</span>
          <ChevronRight className="w-4 h-4" />
        </Link>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-3xl bg-neutral-900 border border-neutral-800 flex items-center gap-3.5">
          <div className="p-3 rounded-2xl bg-amber-950/60 border border-amber-800/60 text-amber-400">
            <Clock className="w-6 h-6 animate-pulse" />
          </div>
          <div>
            <span className="text-xs font-bold text-neutral-400 block uppercase">Ready for Dispatch</span>
            <span className="font-mono text-2xl font-black text-amber-400">{countsAreLive ? `${readyCount} Orders` : '—'}</span>
          </div>
        </div>

        <div className="p-4 rounded-3xl bg-neutral-900 border border-neutral-800 flex items-center gap-3.5">
          <div className="p-3 rounded-2xl bg-cyan-950/60 border border-cyan-800/60 text-cyan-400">
            <Bike className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-bold text-neutral-400 block uppercase">Out for Delivery</span>
            <span className="font-mono text-2xl font-black text-cyan-400">{countsAreLive ? `${inTransitCount} Couriers` : '—'}</span>
          </div>
        </div>

        <div className="p-4 rounded-3xl bg-neutral-900 border border-neutral-800 flex items-center gap-3.5">
          <div className="p-3 rounded-2xl bg-[#0E4825] border border-emerald-500/40 text-emerald-300">
            <Zap className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-bold text-neutral-400 block uppercase">Dispatcher Status</span>
            <span
              className={`font-mono text-base font-black ${dispatcherReachable ? 'text-emerald-400' : 'text-neutral-400'}`}
              title={
                dispatcherReachable
                  ? 'A dispatch quote returned successfully this session.'
                  : 'No dispatch quote has succeeded this session — status not verified.'
              }
            >
              {dispatcherReachable ? 'Reachable (this session)' : 'Unknown — not checked'}
            </span>
          </div>
        </div>
      </div>

      {/* Filter Tabs & Search Bar */}
      <div className="p-4 rounded-3xl bg-neutral-900 border border-neutral-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shadow-md">
        {/* Search */}
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search deliveries by order number, customer, or rider"
            placeholder="Search by Order #, Customer, or Rider..."
            className="min-h-11 w-full pl-10 pr-4 py-2 rounded-xl bg-neutral-950 border border-neutral-700 text-white placeholder-neutral-500 text-xs font-medium focus:outline-none focus:border-[#FF6600]"
          />
        </div>

        {/* Tabs */}
        <div role="group" aria-label="Filter delivery queue" className="flex flex-wrap items-center gap-1 p-1 rounded-2xl bg-neutral-950 border border-neutral-800 lg:flex-nowrap lg:overflow-x-auto">
          <button
            type="button"
            aria-pressed={filterTab === 'all'}
            onClick={() => setFilterTab('all')}
            className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              filterTab === 'all'
                ? 'bg-[#0E4825] text-emerald-300 shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            All Active ({deliveryOrders.length})
          </button>

          <button
            type="button"
            aria-pressed={filterTab === 'ready'}
            onClick={() => setFilterTab('ready')}
            className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              filterTab === 'ready'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            Ready ({readyCount})
          </button>

          <button
            type="button"
            aria-pressed={filterTab === 'in_transit'}
            onClick={() => setFilterTab('in_transit')}
            className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              filterTab === 'in_transit'
                ? 'bg-cyan-700 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            In-Transit ({inTransitCount})
          </button>

          <button
            type="button"
            aria-pressed={filterTab === 'unassigned'}
            onClick={() => setFilterTab('unassigned')}
            className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              filterTab === 'unassigned'
                ? 'bg-rose-700 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            Unassigned ({unassignedCount})
          </button>
        </div>
      </div>

      {/* Orders Grid — an errored feed shows the failure panel with Retry
          (mirroring OrdersPage); the "no orders" empty state renders ONLY
          once the feed is known-good, so a failed read can never claim the
          queue is empty. */}
      {feedState === 'loading' ? (
        <div
          role="status"
          aria-label="Loading delivery orders"
          className="flex justify-center py-20 text-neutral-400"
        >
          <Clock className="w-8 h-8 animate-spin mb-2" aria-hidden="true" />
        </div>
      ) : (
        <>
          {feedState === 'error' && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/50 bg-rose-950/60 p-4 text-xs font-bold text-rose-200 flex flex-wrap items-center justify-between gap-3"
            >
              <span className="inline-flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 stroke-[2.5] text-rose-300 shrink-0" />
                Delivery order feed failed —{' '}
                {(ordersError as Error)?.message || 'check connection and permissions.'}
              </span>
              <button
                type="button"
                onClick={() => refetchOrders()}
                className="px-4 py-2 min-h-[44px] rounded-xl bg-[#0E4825] text-emerald-300 font-bold cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {filteredOrders.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredOrders.map((order) => (
                <PorterDispatchCard
                  key={order.id}
                  order={order}
                  quote={quotes[order.id]}
                  loadingQuote={loadingQuotes[order.id]}
                  isDispatching={dispatchingOrderIds[order.id]}
                  isRebooking={rebookingOrderIds[order.id]}
                  isCancelling={!!cancellingOrderIds?.[order.id]}
                  fareConfirm={fareConfirms[order.id]}
                  manualLane={manualLanes[order.id]}
                  isPasting={pastingOrderIds[order.id]}
                  onFetchQuote={fetchOrderQuote}
                  quoteRetryKey={branchDirectoryKey}
                  readOnly={!canWriteDispatch}
                  onDispatchPorter={canWriteDispatch ? dispatchPorter : noop}
                  onOpenAssignModal={canWriteDispatch ? setAssigningOrder : noop}
                  allowInHouse={INHOUSE_RIDERS_ENABLED && canWriteDispatch}
                  onCancelPorter={canWriteDispatch ? cancelPorter : noop}
                  onRebookPorter={canWriteDispatch ? rebookPorter : noop}
                onRebookOverdue={canWriteDispatch ? rebookOverdue : noop}
                  onConfirmFare={canWriteDispatch ? confirmFareDispatch : noop}
                  onDismissFareConfirm={(o) => dismissFareConfirm(o.id)}
                  onPastePorter={
                    canWriteDispatch
                      ? (o, porterOrderId, trackingUrl) =>
                          savePorterManual(o.id, porterOrderId, trackingUrl)
                      : noop
                  }
                  onConfirmDashboardCancel={canWriteDispatch ? confirmDashboardCancel : noop}
                />
              ))}
            </div>
          ) : (
            feedState === 'ready' && (
              <div className="text-center py-16 bg-neutral-900/40 rounded-3xl border border-dashed border-neutral-800 p-8">
                <Bike className="w-12 h-12 mx-auto text-neutral-500 mb-3" aria-hidden="true" />
                <h3 className="font-bold text-white text-base">No Delivery Orders In Queue</h3>
                <p className="text-xs text-neutral-400 mt-1">
                  {hasActiveQueueFilters
                    ? 'No delivery orders match the current tab or search.'
                    : 'All packed delivery orders have been allocated couriers or completed.'}
                </p>
              </div>
            )
          )}
        </>
      )}

      {/* In-House Rider Assignment Modal (only where riders exist and the role
          may write dispatch) */}
      {INHOUSE_RIDERS_ENABLED && canWriteDispatch && (
        <RiderAssignmentModal
          order={assigningOrder}
          isOpen={!!assigningOrder}
          onClose={() => setAssigningOrder(null)}
          onConfirmAssign={assignInHouseRider}
        />
      )}
    </div>
  );
}

export default DeliveryQueuePage;
