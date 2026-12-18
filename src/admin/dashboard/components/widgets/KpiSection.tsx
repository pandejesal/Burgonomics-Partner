import React from "react";
import { Link } from "react-router-dom";
import {
  TrendingUp,
  TrendingDown,
  IndianRupee,
  ShoppingBag,
  Radio,
  CheckCircle,
  XCircle,
  Calculator,
  Users,
  Store,
  AlertTriangle,
} from "lucide-react";
import {
  useAnalyticsSummary,
  useLiveCounts,
  useRevenueSeries,
  useOrderSeries,
} from "../../hooks/useDashboardData";
import type { OrderStatusBreakdown } from "../../types";
import { useAuthStore } from "@/stores/authStore";
import { isBrandRole } from "@/core/auth/routePolicy";
import { IST_OFFSET_MS } from "@/utils/istDay";

/* ------------------------------------------------------------------ *
 * P0-4 honesty helpers — pure, unit-tested in KpiSection.trend.test.ts.
 * No KPI card below may carry a literal trend %, sparkline shape, or
 * freshness string: trends come from computeTrend() over two real range
 * queries, sparklines from real series buckets, freshness from
 * formatFreshness(query dataUpdatedAt).
 * ------------------------------------------------------------------ */

/**
 * W12-R3-F3: the New Customers value is always the rolling 7-day brand-wide
 * count from the customer directory. It ignores the dashboard's selected date
 * window AND outlet, so the caption is always shown, not only when a store is
 * selected.
 */
export const NEW_CUSTOMERS_CAPTION =
  "Rolling 7 days, brand-wide (ignores selected window)";

/** Round to one decimal, halves away from zero (1.25 → 1.3, -1.25 → -1.3). */
export function roundOneDecimal(n: number): number {
  return ((n < 0 ? -1 : 1) * Math.round(Math.abs(n) * 10)) / 10;
}

/**
 * Real period-over-period delta in percent (one decimal), or undefined
 * whenever either side is missing/unusable — no prev baseline loaded,
 * non-finite input, or a zero baseline a percentage cannot divide
 * through. Undefined renders NO trend chip (never a fabricated one).
 */
export function computeTrend(
  current: number | null | undefined,
  previous: number | null | undefined,
): { value: number; isPositive: boolean } | undefined {
  if (typeof current !== "number" || typeof previous !== "number") return undefined;
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return undefined;
  if (previous === 0) return undefined; // zero baseline: % change undefined
  const delta = ((current - previous) / previous) * 100;
  if (!Number.isFinite(delta)) return undefined;
  return { value: roundOneDecimal(delta), isPositive: delta >= 0 };
}

/**
 * Honest freshness label derived from a react-query `dataUpdatedAt`
 * (ms since epoch). Never loaded (null/undefined/0) → "—".
 */
export function formatFreshness(
  updatedAt: number | null | undefined,
  now: number = Date.now(),
): string {
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || updatedAt <= 0) return "—";
  const seconds = Math.floor(Math.max(0, now - updatedAt) / 1000);
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The shifted comparison window: same shape as `range`, moved back by the
 * number of whole calendar days the range spans (7-day range → previous 7
 * days, today-so-far → yesterday same period). The old code always shifted by
 * ONE day, so a 7-day trend compared against a window overlapping six of its
 * own days. An unparseable range degrades to { from: "", to: "" }, which
 * disables the comparison query.
 */
export function shiftRangeByRangeDuration(range: {
  from: string;
  to: string;
}): { from: string; to: string } {
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return { from: "", to: "" };
  // Ranges start at IST midnight (multi-day) or span exactly one day
  // (yesterday), so floor(duration/day)+1 is the calendar-day count:
  // 6.04 days → 7, 0.99 days → 1, 0.6 days → 1.
  const days = Math.max(1, Math.floor(Math.max(0, toMs - fromMs) / ONE_DAY_MS) + 1);
  const shift = days * ONE_DAY_MS;
  return {
    from: new Date(fromMs - shift).toISOString(),
    to: new Date(toMs - shift).toISOString(),
  };
}

/** Series bucket size for the active range: hours for ≤2-day windows, days beyond. */
export function granularityForRange(range: { from: string; to: string }): "hour" | "day" {
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return "day";
  return toMs - fromMs <= 48 * 60 * 60 * 1000 ? "hour" : "day";
}

/** IST midnight (as an absolute instant) of the business day containing `ms`. */
function istMidnightMs(ms: number): number {
  const ist = new Date(ms + IST_OFFSET_MS);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS;
}

/**
 * F3: honest title prefix for the selected window. "Today's" is kept only when
 * the range really is today's IST day; yesterday and multi-day windows get
 * their own wording instead of every KPI claiming "Today" while a 7/30-day
 * filter is active. Ranges that match none of those shapes are generic.
 */
export function kpiRangeTitle(
  range: { from: string; to: string },
  nowMs: number = Date.now(),
): string {
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return "Selected range";
  const todayStart = istMidnightMs(nowMs);
  const fromDay = istMidnightMs(fromMs);
  const toDay = istMidnightMs(toMs);
  if (fromDay === todayStart && toDay === todayStart) return "Today's";
  if (fromDay === todayStart - ONE_DAY_MS && toDay === todayStart - ONE_DAY_MS) {
    return "Yesterday's";
  }
  if (toDay === todayStart) {
    const days = Math.round((todayStart - fromDay) / ONE_DAY_MS) + 1;
    if (days > 1) return `${days}-day`;
  }
  return "Selected range";
}

/**
 * Count for a status group inside a breakdown. Undefined when the whole
 * breakdown is unavailable (no query data); 0 when it is loaded but has
 * no match — a real zero, not a missing side.
 */
function statusCount(
  breakdown: OrderStatusBreakdown[] | undefined,
  keys: string[],
): number | undefined {
  if (!breakdown) return undefined;
  return breakdown.find((s) => keys.includes(s.status.toUpperCase()))?.count ?? 0;
}

const COMPLETED_STATUSES = ["COMPLETED", "DELIVERED"];
const CANCELLED_STATUSES = ["CANCELLED"];

interface SparklineProps {
  points: number[];
  isPositive: boolean;
  /** Text alternative for the trend shape; total only, no invented detail. */
  label?: string;
}

const Sparkline: React.FC<SparklineProps> = ({ points, isPositive, label }) => {
  // A series needs at least two real buckets to draw a shape; anything
  // less (empty query, single bucket) renders no line rather than a
  // fabricated or degenerate one.
  if (!points || points.length < 2) return null;

  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const range = max - min;
  const width = 80;
  const height = 24;

  const coordinates = points.map((p, idx) => {
    const x = (idx / (points.length - 1)) * width;
    const y = height - ((p - min) / range) * height;
    return `${x},${y}`;
  });

  const pathData = `M ${coordinates.join(" L ")}`;
  const strokeColor = isPositive ? "#16A34A" : "#EF4444";

  return (
    <svg
      width={width}
      height={height}
      className="overflow-visible"
      role="img"
      aria-label={label ?? "Trend sparkline"}
    >
      <path
        d={pathData}
        fill="none"
        stroke={strokeColor}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

interface KpiCardProps {
  title: string;
  value: string | number;
  icon: React.ComponentType<any>;
  trend?: {
    value: number;
    isPositive: boolean;
  };
  sparklineData?: number[];
  /** Text alternative for the sparkline (series + total), if one renders. */
  sparklineLabel?: string;
  lastUpdated?: string;
  /** What basis the value is measured on — stated, never implied. */
  caption?: string;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  /** Absent when the metric is unavailable to this role: no denied link. */
  navigateTo?: string;
}

const KpiCard: React.FC<KpiCardProps> = ({
  title,
  value,
  icon: Icon,
  trend,
  sparklineData,
  sparklineLabel,
  lastUpdated,
  caption,
  isLoading,
  isError,
  refetch,
  navigateTo,
}) => {
  if (isLoading) {
    return (
      <div className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-5 h-[155px] flex flex-col justify-between animate-pulse">
        <div className="flex justify-between items-start">
          <div className="space-y-2">
            <div className="h-3 w-20 bg-gray-100 dark:bg-gray-800 rounded" />
            <div className="h-7 w-28 bg-gray-100 dark:bg-gray-800 rounded" />
          </div>
          <div className="h-10 w-10 bg-gray-100 dark:bg-gray-800 rounded-xl" />
        </div>
        <div className="flex justify-between items-end border-t border-gray-50/50 dark:border-gray-800/10 pt-3">
          <div className="h-4 w-12 bg-gray-100 dark:bg-gray-800 rounded" />
          <div className="h-3 w-16 bg-gray-100 dark:bg-gray-800 rounded" />
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-[20px] border border-red-100 dark:border-red-950/20 bg-red-50/10 dark:bg-red-950/5 p-5 h-[155px] flex flex-col justify-between">
        <div className="flex justify-between items-start">
          <div className="space-y-1.5">
            <span className="block text-[10px] font-bold text-red-500 uppercase tracking-wider">
              {title}
            </span>
            <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 block pr-2">
              Error loading data
            </span>
          </div>
          <AlertTriangle size={18} className="text-red-500 shrink-0" />
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            refetch();
          }}
          className="w-full text-center py-1.5 rounded-xl bg-red-50 hover:bg-red-100 dark:bg-red-950/15 dark:hover:bg-red-950/25 text-red-600 dark:text-red-400 text-xs font-bold transition-all cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const isPositive = trend?.isPositive ?? true;
  const surfaceClass =
    "rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-5 shadow-[0_4px_16px_rgba(0,0,0,0.01)] hover:shadow-[0_8px_24px_rgba(0,0,0,0.03)] dark:hover:border-emerald-950 hover:border-primary transition-all duration-300 flex flex-col justify-between h-[155px] relative overflow-hidden";

  const body = (
    <>
      <div className="flex justify-between items-start">
        <div className="space-y-1">
          <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider group-hover:text-primary dark:group-hover:text-emerald-400 transition-colors">
            {title}
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 dark:text-white">
            {value}
          </span>
          {caption ? (
            <span className="block text-[9px] font-semibold text-gray-400 leading-tight max-w-[160px]">
              {caption}
            </span>
          ) : null}
        </div>
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gray-50 dark:bg-gray-900/50 text-primary dark:text-emerald-400 group-hover:bg-primary group-hover:text-white dark:group-hover:bg-emerald-800 dark:group-hover:text-white transition-all">
          <Icon size={18} />
        </div>
      </div>

      <div className="flex justify-between items-end border-t border-gray-50/50 dark:border-gray-800/10 pt-3">
        <div className="flex items-center gap-1.5">
          {/* P0-4: no trend → NO chip at all (the old "STABLE" fallback
              asserted stability that was never measured). */}
          {trend ? (
            <span
              className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                isPositive
                  ? "bg-emerald-50 text-[#16A34A] dark:bg-emerald-950/20"
                  : "bg-red-50 text-[#DC2626] dark:bg-red-950/20"
              }`}
            >
              {isPositive ? <TrendingUp size={10} /> : <TrendingDown size={10} />}
              <span>{trend.value}%</span>
            </span>
          ) : null}
          {sparklineData ? (
            <Sparkline points={sparklineData} isPositive={isPositive} label={sparklineLabel} />
          ) : null}
        </div>
        {/* P0-4: freshness chip renders only when a real label exists
            (omitted entirely while the query is fetching); its content
            derives from dataUpdatedAt, never a literal. */}
        {lastUpdated !== undefined ? (
          <span className="text-[9px] text-gray-400 font-bold uppercase tracking-wider shrink-0">
            Sync {lastUpdated}
          </span>
        ) : null}
      </div>
    </>
  );

  // An unavailable metric stays a non-clickable surface: offering a link to
  // a route Firestore denies would imply the number behind it is real.
  if (!navigateTo) {
    return <div className={`${surfaceClass} cursor-default`}>{body}</div>;
  }
  return (
    <Link to={navigateTo} className={`${surfaceClass} cursor-pointer group`}>
      {body}
    </Link>
  );
};

interface KpiSectionProps {
  dateRange: { from: string; to: string };
  storeId?: string;
}

export const KpiSection: React.FC<KpiSectionProps> = ({ dateRange, storeId }) => {
  const { user } = useAuthStore();
  const {
    data: summaryData,
    isLoading: isSummaryLoading,
    isError: isSummaryError,
    isFetching: isSummaryFetching,
    dataUpdatedAt: summaryUpdatedAt,
    refetch: refetchSummary,
  } = useAnalyticsSummary({ ...dateRange, storeId });

  // P0-4: ONE shifted-window query (same duration, ending one day
  // earlier) — every period-over-period trend below is computed from
  // this real comparison window, never from a literal.
  const prevRange = shiftRangeByRangeDuration(dateRange);
  const { data: prevSummary } = useAnalyticsSummary({ ...prevRange, storeId });

  const {
    data: liveCounts,
    isLoading: isLiveLoading,
    isError: isLiveError,
    isFetching: isLiveFetching,
    dataUpdatedAt: liveUpdatedAt,
    refetch: refetchLive,
  } = useLiveCounts(storeId);

  // P0-4: real bucketed series feed the sparklines. Cards without an
  // honest series for their own metric get no sparkline at all.
  const granularity = granularityForRange(dateRange);
  const { data: revenueSeries } = useRevenueSeries({
    from: dateRange.from,
    to: dateRange.to,
    granularity,
    storeId,
  });
  const { data: orderSeries } = useOrderSeries({
    from: dateRange.from,
    to: dateRange.to,
    granularity,
    storeId,
  });
  const revenueSparkline =
    revenueSeries && revenueSeries.length > 1
      ? revenueSeries.map((point) => point.value)
      : undefined;
  const orderSparkline =
    orderSeries && orderSeries.length > 1
      ? orderSeries.map((point) => point.value)
      : undefined;
  // Bounded-read disclosure: the orders page is capped at 1000, so a capped
  // read is a lower bound. The KPI values AND both sparkline totals derive
  // from that same read, so they share this one flag.
  const ordersCapped = summaryData?.revenue?.ordersCapped === true;
  const cappedPrefix = ordersCapped ? "≥ " : "";
  // F3: the card title names the ACTIVE window (today/yesterday/7-day/...),
  // not a hardcoded "Today".
  const rangeTitle = kpiRangeTitle(dateRange);
  // A11y lane 2: sparkline text alternative is label + total only, derived
  // from the same real buckets that draw the shape — never a literal.
  const revenueSparkTotal = revenueSparkline?.reduce((sum, v) => sum + v, 0);
  const orderSparkTotal = orderSparkline?.reduce((sum, v) => sum + v, 0);
  const revenueSparkLabel =
    revenueSparkTotal === undefined
      ? undefined
      : `Revenue trend, total ${ordersCapped ? "at least " : ""}₹${(revenueSparkTotal / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} across ${revenueSparkline!.length} periods`;
  const orderSparkLabel =
    orderSparkTotal === undefined
      ? undefined
      : `Orders trend, total ${ordersCapped ? "at least " : ""}${orderSparkTotal} orders across ${orderSparkline!.length} periods`;

  // Metrics details
  const todayRevenue = summaryData?.revenue?.totalRevenuePaise
    ? `₹${(summaryData.revenue.totalRevenuePaise / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : "₹0.00";

  const todayOrders = summaryData?.revenue?.orderCount ?? 0;
  // F4: an average over zero orders is undefined, not ₹0.00. Keep the real
  // value whenever the service supplies one for a non-empty count.
  const aov =
    todayOrders === 0
      ? "—"
      : summaryData?.revenue?.aov
        ? `₹${(summaryData.revenue.aov / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : "₹0.00";

  // `users` is brand-readable only. Non-brand roles get an honest unavailable
  // KPI here, matching CustomerInsights, instead of a real-looking zero and a
  // link into a route whose data Firestore denies them.
  //
  // F7: for a BRAND role `customersAvailable: false` is not a role restriction
  // — it means the `users` read failed. The copy must say that, while a
  // non-brand role keeps the role explanation.
  const isBrand = isBrandRole(user?.role);
  const customersAvailable =
    isBrand &&
    (summaryData as { customersAvailable?: boolean } | undefined)?.customersAvailable !== false;
  // W12-R3-F2: a saturated 500-row directory read makes every customer count a
  // lower bound, so the value is marked and the caption discloses the cap.
  const customersCapped =
    customersAvailable &&
    (summaryData as { customersCapped?: boolean } | undefined)?.customersCapped === true;
  const newCustomers: string | number = customersAvailable
    ? `${customersCapped ? "≥ " : ""}${summaryData?.customers?.newCustomers ?? 0}`
    : "—";

  // Extract completed/cancelled counts from statusBreakdown
  const completedCount =
    statusCount(summaryData?.statusBreakdown, COMPLETED_STATUSES) ?? 0;
  const cancelledCount =
    statusCount(summaryData?.statusBreakdown, CANCELLED_STATUSES) ?? 0;

  const liveOrders = liveCounts?.ordersActive ?? 0;
  // W9-R3-F1: the directory read is its own state. A failed read is not a
  // measured "0 Active" — the card says "—" with the reason, and a capped
  // directory is a lower bound ("≥ N") because more stores exist.
  const storesAvailable = liveCounts?.storesAvailable !== false;
  const storesCapped = liveCounts?.storesCapped === true;
  const activeStores = liveCounts?.storesActive ?? 0;
  const activeStoresValue = storesAvailable
    ? `${storesCapped ? "≥ " : ""}${activeStores} Active`
    : "—";

  // P0-4: real deltas — (today - prev) / prev * 100, one decimal.
  // Either side unavailable (prev query still loading / errored /
  // disabled) → undefined → the card renders no trend chip.
  const revenueTrend = computeTrend(
    summaryData?.revenue?.totalRevenuePaise,
    prevSummary?.revenue?.totalRevenuePaise,
  );
  const ordersTrend = computeTrend(
    summaryData?.revenue?.orderCount,
    prevSummary?.revenue?.orderCount,
  );
  // F2: at zero orders the service's AOV is a 0 placeholder, not a measured
  // average, so a -100% chip would invent a collapse beside the "—" value.
  // No trend then; a real count keeps the real period-over-period delta.
  const aovTrend =
    todayOrders === 0
      ? undefined
      : computeTrend(summaryData?.revenue?.aov, prevSummary?.revenue?.aov);
  const completedTrend = computeTrend(
    completedCount,
    statusCount(prevSummary?.statusBreakdown, COMPLETED_STATUSES),
  );
  const cancelledTrend = computeTrend(
    cancelledCount,
    statusCount(prevSummary?.statusBreakdown, CANCELLED_STATUSES),
  );
  // New Customers deliberately has NO trend: the summary's newCustomers
  // is a rolling 7-day count that ignores the date range, so the shifted
  // window returns the SAME window, not a previous period — comparing
  // them would fabricate a baseline. undefined → no chip.

  // P0-4: freshness from each query's real dataUpdatedAt. While a query
  // is fetching the chip is omitted entirely (label would be mid-flight);
  // never loaded → formatFreshness renders "—".
  const summaryFreshness = isSummaryFetching
    ? undefined
    : formatFreshness(summaryUpdatedAt);
  const liveFreshness = isLiveFetching ? undefined : formatFreshness(liveUpdatedAt);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
      {/* Revenue for the selected window (title follows the active range) */}
      <KpiCard
        title={`${rangeTitle} Revenue`}
        value={`${cappedPrefix}${todayRevenue}`}
        icon={IndianRupee}
        trend={revenueTrend}
        sparklineData={revenueSparkline}
        sparklineLabel={revenueSparkLabel}
        lastUpdated={summaryFreshness}
        caption={
          // W10-R3-F2: the value IS net of refunds (`orderNetRevenue` subtracts
          // each order's refunded total), so the caption must say net.
          // W11-R3-F12: it is also the INVOICED value before the courier fee is
          // deducted, so the caption states that basis rather than implying
          // the branch's post-fee take.
          ordersCapped
            ? "Invoiced value before courier fee, net of refunds · bounded read, at least this total"
            : "Invoiced value before courier fee, net of refunds"
        }
        isLoading={isSummaryLoading}
        isError={isSummaryError}
        refetch={refetchSummary}
        navigateTo="/admin/payments"
      />

      {/* Orders for the selected window (title follows the active range) */}
      <KpiCard
        title={`${rangeTitle} Orders`}
        value={`${cappedPrefix}${todayOrders}`}
        icon={ShoppingBag}
        trend={ordersTrend}
        sparklineData={orderSparkline}
        sparklineLabel={orderSparkLabel}
        lastUpdated={summaryFreshness}
        caption={
          ordersCapped
            ? "Paid + completed cash orders · bounded read, at least this count"
            : "Paid + completed cash orders"
        }
        isLoading={isSummaryLoading}
        isError={isSummaryError}
        refetch={refetchSummary}
        navigateTo="/admin/orders"
      />

      {/* Live Orders */}
      <KpiCard
        title="Live Orders"
        value={liveCounts?.ordersCapped ? `≥ ${liveOrders}` : liveOrders}
        icon={Radio}
        lastUpdated={liveFreshness}
        isLoading={isLiveLoading}
        isError={isLiveError}
        refetch={refetchLive}
        navigateTo="/admin/orders"
      />

      {/* Completed Orders */}
      <KpiCard
        title="Completed Orders"
        value={`${cappedPrefix}${completedCount}`}
        icon={CheckCircle}
        trend={completedTrend}
        lastUpdated={summaryFreshness}
        isLoading={isSummaryLoading}
        isError={isSummaryError}
        refetch={refetchSummary}
        navigateTo="/admin/orders"
      />

      {/* Cancelled Orders */}
      <KpiCard
        title="Cancelled Orders"
        value={`${cappedPrefix}${cancelledCount}`}
        icon={XCircle}
        trend={cancelledTrend}
        lastUpdated={summaryFreshness}
        isLoading={isSummaryLoading}
        isError={isSummaryError}
        refetch={refetchSummary}
        navigateTo="/admin/orders"
      />

      {/* Average Order Value: a ratio, so a capped orders read gives it NO
          bound direction (numerator and denominator can move either way) —
          never prefix it with ≥. */}
      <KpiCard
        title="Avg Order Value"
        value={aov}
        icon={Calculator}
        trend={aovTrend}
        lastUpdated={summaryFreshness}
        caption={
          ordersCapped
            ? "Invoiced value before courier fee, net of refunds ÷ counted orders · not exact: orders read is capped"
            : "Invoiced value before courier fee, net of refunds ÷ counted orders"
        }
        isLoading={isSummaryLoading}
        isError={isSummaryError}
        refetch={refetchSummary}
        navigateTo="/admin/analytics-hub"
      />

      {/* New Customers — no trend by design (see above): the metric
          ignores the date range, so no honest previous-period baseline
          exists. */}
      <KpiCard
        title="New Customers"
        value={newCustomers}
        icon={Users}
        caption={
          customersAvailable
            ? `${NEW_CUSTOMERS_CAPTION}${
                customersCapped
                  ? " · user directory capped at 500 accounts, so this is a lower bound"
                  : ""
              }`
            : isBrand
              ? "Customer data unavailable (read failed)"
              : "Not available for your role"
        }
        lastUpdated={customersAvailable ? summaryFreshness : undefined}
        isLoading={isSummaryLoading}
        isError={isSummaryError}
        refetch={refetchSummary}
        navigateTo={customersAvailable ? "/admin/customers" : undefined}
      />

      {/* Active Stores */}
      <KpiCard
        title="Active Stores"
        value={activeStoresValue}
        icon={Store}
        caption={storesAvailable ? undefined : "Active stores unavailable"}
        lastUpdated={storesAvailable ? liveFreshness : undefined}
        isLoading={isLiveLoading}
        isError={isLiveError}
        refetch={refetchLive}
        navigateTo={storesAvailable ? "/admin/stores" : undefined}
      />
    </div>
  );
};
