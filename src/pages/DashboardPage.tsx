import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { useOrders, aliasStoreDegradedNotice } from '@/hooks/useOrders';
import { useBranches } from '@/hooks/useBranches';
import {
  LiveStatsGrid,
  BranchSwitcher,
  ActiveOrdersPulse,
  QuickActionsBar,
  type DashboardMetrics,
} from '@/features/dashboard';
import { RecentOrders } from '@/components/dashboard/RecentOrders';
import { Spinner } from '@/components/ui/Spinner';
import { summarizeIstDaySales, orderPaymentChannel } from '@/utils/analyticsMath';
import {
  applyStaffStoreStatus,
  refreshBranchCache,
} from '@/features/stores/services/storeOperatingStatus';
import { isStoreClosedByStaff } from '@/features/stores/services/operatingGate';
import { BranchListUnavailable } from '@/features/branches/components/BranchListUnavailable';
import { canWriteOrderStatusRole } from '@/features/orders/orderWriteRoles';
import type { Order } from '@/types';
import { AlertTriangle } from 'lucide-react';

/**
 * Kitchen board summary counts aligned with `useKDSRealtimeStream`:
 * - `pendingKotCount`: `pending`, `new`, `placed`, `accepted` (excluding unpaid online drafts)
 * - `inKitchenCount`: `preparing`, `in_progress` only (`accepted` has not started prep yet)
 */
export function summarizeDashboardKitchenCounts(
  orders: readonly Pick<
    Order,
    'status' | 'paymentStatus' | 'customerId' | 'paymentChannel' | 'paymentMethod'
  >[],
): { pendingKotCount: number; inKitchenCount: number } {
  let pendingKotCount = 0;
  let inKitchenCount = 0;

  for (const o of orders) {
    const status = o.status as string;
    if (status === 'preparing' || status === 'in_progress') {
      inKitchenCount += 1;
      continue;
    }

    const isPendingKot =
      status === 'pending' ||
      status === 'new' ||
      status === 'placed' ||
      status === 'accepted';
    if (!isPendingKot) continue;

    // An unpaid online draft is not kitchen work: the server refuses the
    // bump and the stepper blocks it, so counting it as an awaiting-KOT
    // ticket sends staff hunting for a ticket they cannot start.
    const unpaidOnline =
      orderPaymentChannel(o) === 'unpaid' && o.paymentStatus !== 'completed';
    if (!unpaidOnline) pendingKotCount += 1;
  }

  return { pendingKotCount, inKitchenCount };
}

/** Orders refetch cadence is 30s (useOrders); 2 missed cycles = stale. */
export const STALE_DATA_AFTER_MS = 60_000;

export function ageLabel(fromMs: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(fromMs) || fromMs <= 0) return 'unknown time';
  const diffMs = nowMs - fromMs;
  // Clamping masked clock skew as "0s ago" — a future stamp is not fresh data.
  if (diffMs < -5_000) return 'timestamp in future (clock skew?)';
  const s = Math.max(0, Math.round(diffMs / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3_600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3_600)}h ago`;
}

export function isOrdersDataStale(fromMs: number, nowMs: number = Date.now()): boolean {
  if (!Number.isFinite(fromMs) || fromMs <= 0) return true;
  const diffMs = nowMs - fromMs;
  return diffMs < 0 || diffMs > STALE_DATA_AFTER_MS;
}

/**
 * Data-age label with its OWN slow tick. The 1s page-level interval used to
 * re-render the whole dashboard every second for a single "Xs ago" label.
 * This isolated component ticks at 15s (age granularity that matters here
 * is the 60s stale threshold), pauses while the tab is hidden, and
 * refreshes immediately on becoming visible again.
 */
export function DataAgeLabel({ dataUpdatedAt }: { dataUpdatedAt?: number }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') setNowMs(Date.now());
    };
    const timer = setInterval(tick, 15_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') setNowMs(Date.now());
    };
    document.addEventListener('visibilitychange', onVisible);
    // The pivot that matters is the stale boundary — fire exactly there so
    // the flag flips promptly instead of up to one tick late.
    let staleTimer: number | undefined;
    if (dataUpdatedAt && Number.isFinite(dataUpdatedAt) && dataUpdatedAt > 0) {
      const untilStale = dataUpdatedAt + STALE_DATA_AFTER_MS + 250 - Date.now();
      staleTimer = window.setTimeout(tick, Math.max(0, untilStale));
    }
    return () => {
      clearInterval(timer);
      if (staleTimer !== undefined) window.clearTimeout(staleTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [dataUpdatedAt]);
  const stale = dataUpdatedAt ? isOrdersDataStale(dataUpdatedAt, nowMs) : false;
  return (
    <p
      className={`text-[11px] font-mono ${stale ? 'text-amber-300 font-bold' : 'text-zinc-500'}`}
      title={
        dataUpdatedAt
          ? `Last successful orders fetch: ${new Date(dataUpdatedAt).toLocaleTimeString()}`
          : 'No successful orders fetch yet'
      }
    >
      Data {dataUpdatedAt ? ageLabel(dataUpdatedAt, nowMs) : 'not yet loaded'}
      {stale && ' — Stale: refresh overdue (expected every 30s)'}
    </p>
  );
}

export function DashboardPage() {
  const { user } = useAuthStore();
  const { selectedBranchId, setSelectedBranchId } = useAppStore();
  const {
    orders = [],
    isLoading: isOrdersLoading,
    error: ordersError,
    refetch: refetchOrders,
    dataUpdatedAt,
    windowCapped = false,
    aliasStoreDegraded = false,
    aliasStoreError = null,
  } = useOrders();
  const {
    branches = [],
    isLoading: isBranchesLoading,
    isFetching: isBranchesFetching,
    isError: isBranchesError,
    error: branchesError,
    refetch: refetchBranches,
  } = useBranches();

  const isSuperadmin = user?.role === 'brand_owner' || user?.role === 'developer';
  const canToggleStoreStatus = canWriteOrderStatusRole(user?.role);

  const [activeBranchId, setActiveBranchId] = useState<string>(
    // Loop 49/120: no hardcoded fallback branch — staff without an assigned
    // branch used to silently view branch_cg_road's data as if it were
    // theirs. Unassigned sees everything ('all'), honestly.
    isSuperadmin ? selectedBranchId || 'all' : user?.branchIds?.[0] || 'all'
  );

  // Single source of truth: header outlet switcher writes to appStore,
  // dashboard card mirrors it so the two selectors never drift apart.
  useEffect(() => {
    if (!isSuperadmin) return;
    const storeVal = selectedBranchId || 'all';
    setActiveBranchId((prev) => (prev !== storeVal ? storeVal : prev));
  }, [selectedBranchId, isSuperadmin]);

  // Defect fix: the auth profile resolves AFTER first render (user starts
  // null in authStore), so the useState initializer above captured 'all'
  // for staff whose branchIds arrived late — showing every branch's
  // revenue/counts to single-branch staff. Re-apply the assignment default
  // when it arrives/changes, unless this user picked a branch themselves.
  const hasManuallySelectedBranchRef = useRef(false);
  const assignedBranchKey = isSuperadmin ? '' : (user?.branchIds ?? []).join(',');
  useEffect(() => {
    if (isSuperadmin || hasManuallySelectedBranchRef.current) return;
    const assigned = assignedBranchKey ? assignedBranchKey.split(',') : [];
    if (assigned.length === 0) return;
    setActiveBranchId((prev) =>
      prev === 'all' || !assigned.includes(prev) ? assigned[0] : prev
    );
  }, [isSuperadmin, assignedBranchKey]);

  // Data-age ticking lives in <DataAgeLabel> (isolated 15s ticker) so this
  // page no longer re-renders every second for one label.

  // Filter orders by branch if selected
  const branchOrders = useMemo(() => {
    if (activeBranchId === 'all') return orders;
    return orders.filter((o) => o.branchId === activeBranchId);
  }, [orders, activeBranchId]);

  const { pendingKotCount: pendingKots, inKitchenCount } = useMemo(
    () => summarizeDashboardKitchenCounts(branchOrders),
    [branchOrders],
  );

  // Compute live metrics scoped to today (Asia/Kolkata local date).
  // Money and order counts come from the SAME shared rule Analytics uses
  // (summarizeIstDaySales): a paid Razorpay order counts, cash counts only
  // once completed, an unpaid online order is not an order yet, and cancelled
  // or refunded orders never count. AOV divides by counted orders only.
  const metrics: DashboardMetrics = useMemo(() => {
    const sales = summarizeIstDaySales(branchOrders);

    const inTransit = branchOrders.filter(
      (o) =>
        o.status === 'out_for_delivery' ||
        (o.status as string) === 'in_transit' ||
        (o.status as string) === 'dispatched'
    ).length;

    return {
      todayRevenue: sales.revenue,
      todayOrdersCount: sales.orderCount,
      activeKitchenCount: inKitchenCount,
      inTransitCount: inTransit,
      averageOrderValue: sales.averageOrderValue,
    };
  }, [branchOrders, inKitchenCount]);

  const quarantined = useMemo(() => {
    return branchOrders.filter((o) => o.status === 'quarantine');
  }, [branchOrders]);

  if (isOrdersLoading || isBranchesLoading) {
    return (
      <div className="flex items-center justify-center h-64 text-neutral-400">
        <Spinner size="lg" />
      </div>
    );
  }

  // Dead backend must never render green "Live" metrics — error state with retry.
  if (ordersError) {
    return (
      <div className="space-y-6 max-w-6xl mx-auto pb-16 select-none">
        <div
          role="alert"
          className="rounded-2xl border border-rose-900/50 bg-rose-950/20 p-8 text-center space-y-3"
        >
          <AlertTriangle className="w-10 h-10 mx-auto text-rose-400" />
          <h2 className="font-bold text-white text-sm">Orders failed to load</h2>
          <p className="text-xs text-zinc-400">
            {(ordersError as Error)?.message || 'Check connection and permissions, then retry.'}
          </p>
          <p className="text-[11px] text-zinc-500">
            Metrics below would be stale — they are hidden until fresh data arrives.
          </p>
          <button
            type="button"
            onClick={() => refetchOrders()}
            className="px-4 py-2 rounded-xl bg-[#0E4825] text-emerald-300 font-bold text-xs cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-16 select-none">
      {/* 1. Branch Switcher & Online/Offline Master Switch (wired to Firestore).
          A failed outlet read is NOT "no outlets": the switcher would collapse
          to an outlet-less shell and the master switch would disable itself as
          if no store existed. Show the failure with a retry instead. */}
      {isBranchesError ? (
        <BranchListUnavailable
          error={branchesError}
          onRetry={() => void refetchBranches()}
          retrying={isBranchesFetching}
        >
          The outlet picker and the store online/offline switch are unavailable until
          the outlet list loads.
        </BranchListUnavailable>
      ) : (
        <BranchSwitcher
          branches={branches.map((b) => ({
            id: b.id,
            name: b.name,
            city: b.city,
            // r2 A5: the staff-close override outranks both mirrors in every view.
            isAcceptingOrders:
              !isStoreClosedByStaff(b) && b.active !== false && b.acceptingOrdersStatus !== 'closed',
          }))}
          selectedBranchId={activeBranchId}
          isSuperadmin={isSuperadmin}
          canToggleStoreStatus={canToggleStoreStatus}
          onSelectBranch={(id) => {
            hasManuallySelectedBranchRef.current = true;
            setActiveBranchId(id);
            setSelectedBranchId(id);
          }}
          onToggleStoreStatus={
            canToggleStoreStatus
              ? async (branchId, isAccepting) => {
                  // Rule C (fix wave 2026-11-20): the dashboard master switch is the
                  // second open/close entry point, so it takes the SAME server gate as
                  // Settings — `acceptingOrdersStatus` alone stops nobody, and a staff
                  // close must outrank a later Petpooja "open". A refusal throws, so
                  // the switcher cannot toast success on it.
                  if (branchId === 'all') {
                    throw new Error('Select a single outlet before changing its status.');
                  }
                  await applyStaffStoreStatus({
                    branchId,
                    status: isAccepting ? 'open' : 'closed',
                  });
                  // The switch renders from the ['branches'] cache; without this the
                  // button keeps showing the pre-toggle state until a remount.
                  void refreshBranchCache();
                }
              : undefined
          }
        />
      )}

      {/* Honest data-age label (own slow tick, see DataAgeLabel) and flags
          stale data instead of letting a frozen "Xs ago" pass as live.
          Text-only (no aria-live) so the tick never chatters to AT users. */}
      <DataAgeLabel dataUpdatedAt={dataUpdatedAt} />

      {/* Degraded alias read: direct orders shown, Delivery ones missing — say so. */}
      {aliasStoreDegradedNotice({ degraded: aliasStoreDegraded, error: aliasStoreError }) && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-800/60 bg-amber-950/30 p-4 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-3"
        >
          <span>
            {aliasStoreDegradedNotice({ degraded: aliasStoreDegraded, error: aliasStoreError })}
          </span>
          <button
            type="button"
            onClick={() => void refetchOrders()}
            className="min-h-11 px-4 py-2 rounded-xl bg-[#0E4825] text-amber-200 font-bold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* The orders feed hit its page bound: only the newest orders are loaded,
          so today's revenue/counts below are a window, not the full day. */}
      {windowCapped && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-800/60 bg-amber-950/30 p-4 text-xs text-amber-200 space-y-1"
        >
          <p className="font-bold">Order window truncated</p>
          <p className="text-amber-200/80">
            Only the newest orders are loaded — older orders sit outside this window, so
            today&apos;s totals below may be incomplete.
          </p>
        </div>
      )}

      {quarantined.length > 0 && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-800/60 bg-amber-950/30 p-4 text-xs text-amber-200 space-y-1"
        >
          <p className="font-bold">
            {quarantined.length} order{quarantined.length === 1 ? '' : 's'} need{quarantined.length === 1 ? 's' : ''} review
            (unrecognized or corrupt data — held out of kitchen counts)
          </p>
          {quarantined.slice(0, 3).map((o) => (
            <p key={o.id} className="font-mono text-[11px] text-amber-300/80">
              {o.id.slice(0, 8)} — {o.quarantineReason || 'unknown status'}
            </p>
          ))}
        </div>
      )}

      {/* 2. Active Orders / KDS Pulse Alert */}
      <ActiveOrdersPulse
        pendingKotCount={pendingKots}
        inPrepCount={metrics.activeKitchenCount}
      />

      {/* 3. Live Stats KPI Grid */}
      <LiveStatsGrid metrics={metrics} />

      {/* 4. Quick Actions Touch Shortcuts */}
      <QuickActionsBar />

      {/* 5. Live Recent Orders Feed */}
      <div className="space-y-3">
        <h2 className="text-sm font-black text-white uppercase tracking-wider">
          Recent Orders ({branchOrders.slice(0, 10).length}) — refreshes every 30s
        </h2>
        <RecentOrders orders={branchOrders.slice(0, 10)} />
      </div>
    </div>
  );
}

export default DashboardPage;
