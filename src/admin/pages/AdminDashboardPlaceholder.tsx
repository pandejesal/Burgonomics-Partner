/**
 * Full live operations dashboard. The `Placeholder` suffix is historical: this
 * is the real admin index route (see AdminRoutes.tsx), not a stub.
 *
 * Stores and cities come from the `admin_stores` Firestore collection, KPIs
 * from the analytics summary query, and the CSV export is generated from the
 * loaded summary response — there are no fixture or seed rows.
 *
 * Follow-up: rename this file and its export to `AdminDashboard`. That touches
 * AdminRoutes.tsx and tests/admin-authoritative-routes.test.tsx, so it is
 * tracked separately from this comment fix.
 */
import React, { Suspense, lazy, useState, useEffect, useMemo } from "react";
import { useQueryClient, useIsFetching } from "@tanstack/react-query";
import { useAdmin } from "../hooks/useAdmin";
import { useBrandMoneyAccess } from "../components/BrandMoneyAccess";
import { RoleChip } from "../components/Badges";
import { PageHeader } from "../components/Headers";
import { KpiSection, formatFreshness } from "../dashboard/components/widgets/KpiSection";
import { LiveOperations } from "../dashboard/components/widgets/LiveOperations";
import { StoreOverview } from "../dashboard/components/widgets/StoreOverview";
import { PetpoojaStatus } from "../dashboard/components/widgets/PetpoojaStatus";
import { PaymentOverview } from "../dashboard/components/widgets/PaymentOverview";
import { CustomerInsights } from "../dashboard/components/widgets/CustomerInsights";
import { MenuInsights } from "../dashboard/components/widgets/MenuInsights";
import { GlobalAlerts } from "../dashboard/components/widgets/GlobalAlerts";
// Time-series charts are code-split (recharts stays out of the initial
// dashboard bundle; KPI cards + live ops render first).
const DashboardCharts = lazy(() =>
  import("../dashboard/components/charts/DashboardCharts").then((m) => ({
    default: m.DashboardCharts,
  }))
);
import { Store, MapPin, RefreshCw, Download, CheckCircle, Info } from "lucide-react";
import { useStores, useAnalyticsSummary } from "../dashboard/hooks/useDashboardData";
import { downloadCsv, escapeCsvValue } from "@/utils/exportCsv";

export type DashboardRangeKey = "today" | "yesterday" | "7days" | "30days";

const DAY_MS = 86_400_000;
// Asia/Kolkata is UTC+05:30 year-round (no DST), so IST calendar days can be
// derived arithmetically in UTC — independent of the browser's timezone. The
// previous code used local `setHours(0,0,0,0)` on two separate `new Date()`
// bases, so "Today" was the browser's calendar day, not the business day in
// IST, whenever the two disagreed (e.g. an admin abroad, or near midnight).
const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;

export function computeDashboardRange(
  range: DashboardRangeKey,
  nowMs: number,
): { from: string; to: string } {
  const istNow = new Date(nowMs + IST_OFFSET_MS);
  const istMidnightMs =
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) -
    IST_OFFSET_MS;
  const fromMs =
    range === "today"
      ? istMidnightMs
      : range === "yesterday"
        ? istMidnightMs - DAY_MS
        : range === "7days"
          ? // Inclusive calendar convention, matching AdminAnalyticsPage:
            // "7 Days" is today plus the six prior IST days (7 days total),
            // not midnight-7d (which spans 8 calendar days).
            istMidnightMs - 6 * DAY_MS
          : istMidnightMs - 29 * DAY_MS;
  const toMs = range === "yesterday" ? istMidnightMs - 1 : nowMs;
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

/**
 * W10-R3-F1 — resolve what the dashboard's numbers are actually scoped to.
 *
 * Orders carry no city field this board can query, so a city cannot narrow an
 * order aggregate. Two honest outcomes exist:
 *  - the city contains exactly one outlet → that outlet becomes the scope;
 *  - the city contains several → the outlet LIST is narrowed, the aggregates
 *    stay at the selected outlet / brand scope and the page says so.
 * Every widget receives `scopeStoreId`, never the raw select value, and the CSV
 * exports `metricsScopeLabel` — the scope the figures were READ at.
 */
export function dashboardScope(
  selectedStore: string,
  selectedCity: string,
  cityStoreIds: readonly string[],
): {
  scopeStoreId: string | undefined;
  cityFilterDoesNotScopeMetrics: boolean;
  metricsScopeLabel: string;
} {
  const cityScopedStoreId =
    selectedCity !== "all" && cityStoreIds.length === 1 ? cityStoreIds[0] : null;
  const scopeStoreId =
    selectedStore !== "all" ? selectedStore : (cityScopedStoreId ?? undefined);
  return {
    scopeStoreId,
    cityFilterDoesNotScopeMetrics: selectedCity !== "all" && scopeStoreId === undefined,
    metricsScopeLabel: scopeStoreId
      ? `outlet:${scopeStoreId}`
      : "all outlets in your read scope",
  };
}

/**
 * The dashboard's CSV export, as a pure function so the header/values can be
 * pinned by tests.
 *
 * W11-R3-F3: the new-customer column is a ROLLING 7-DAY brand-wide count (the
 * summary ignores the selected window and outlet), so its header says exactly
 * that, and it is only exported when the caller can actually read `users`.
 * A role-denied read used to export a numeric 0 under a window-scoped-looking
 * header.
 *
 * W11-R3-F4: every cell goes through the shared `escapeCsvValue` (RFC 4180
 * quoting + spreadsheet formula neutralisation); the download lifecycle lives
 * in the shared `downloadCsv`.
 */
export interface DashboardCsvInput {
  windowFrom: string;
  windowTo: string;
  storeFilter: string;
  cityFilter: string;
  metricsScope: string;
  cityFilterApplied: string;
  operatorRole: string;
  revenueTotalPaise: number;
  orderCount: number;
  aovPaise: number;
  newCustomers: number;
  customersAvailable: boolean;
  /** W12-R3-F2: the user directory read hit its 500-row cap (lower bound). */
  customersCapped?: boolean;
  /**
   * F11: the orders page hit its cap, so revenue / order count are lower
   * bounds. AOV is a ratio and has no bound direction, so it is exported as
   * "not exact" instead of "≥".
   */
  ordersCapped?: boolean;
  statusBreakdown: ReadonlyArray<{ status: string; count: number }>;
}

export function buildDashboardCsv(input: DashboardCsvInput): string {
  const header = [
    "window_from",
    "window_to",
    "store_filter",
    "city_filter",
    "metrics_scope",
    "city_filter_applied_to_metrics",
    "operatorRole",
    "revenue_total_paise_net_of_refunds",
    "order_count",
    "aov_paise_net",
    "new_customers_last_7d_brand_wide",
  ];
  const metricsRow = [
    input.windowFrom,
    input.windowTo,
    input.storeFilter,
    input.cityFilter,
    input.metricsScope,
    input.cityFilterApplied,
    input.operatorRole,
    // F11: a capped orders read undercounts revenue and orders, so those cells
    // are lower bounds; uncapped stays numeric. AOV is the ratio of the two,
    // so no bound direction follows from the cap: mark it not-exact, never ≥.
    input.ordersCapped ? `≥ ${input.revenueTotalPaise}` : input.revenueTotalPaise,
    input.ordersCapped ? `≥ ${input.orderCount}` : input.orderCount,
    // F3 (W15): with no counted orders the AOV ratio has no denominator:
    // exporting 0 would read as a measured ₹0 ticket. Say it is not
    // applicable; a capped-but-nonzero read keeps its not-exact marker.
    input.orderCount === 0
      ? "not applicable (no counted orders)"
      : input.ordersCapped
        ? `${input.aovPaise} (not exact: orders read capped)`
        : input.aovPaise,
    // No readable customer directory: say so instead of exporting a 0 that
    // reads as a measured count. A capped directory is a lower bound, so the
    // cell is marked rather than presented as an exact total.
    input.customersAvailable
      ? input.customersCapped
        ? `≥ ${input.newCustomers} (lower bound: user directory capped at 500 accounts)`
        : input.newCustomers
      : "unavailable",
  ];
  const statusRows = input.statusBreakdown.map((entry) => [
    `orders_${entry.status.toLowerCase()}`,
    entry.count,
  ]);
  return [header, metricsRow, ...statusRows]
    .map((row) => row.map((value) => escapeCsvValue(value)).join(","))
    .join("\r\n");
}

/**
 * W12-R3-F6: rows with no recorded timestamp are excluded from every time
 * window, so the excluded counts must be visible next to the totals instead of
 * only living in the service result. One line per affected total; an absent or
 * zero count produces no line.
 */
export interface UndatedDisclosureInput {
  undatedOrderCount?: number;
  paymentsUndatedCount?: number;
  refundsUndatedCount?: number;
}

export function undatedDisclosureLines(input: UndatedDisclosureInput): string[] {
  const lines: string[] = [];
  const orders = input.undatedOrderCount ?? 0;
  if (orders > 0) {
    lines.push(
      `${orders} ${orders === 1 ? "order has" : "orders have"} no recorded timestamp and ${orders === 1 ? "is" : "are"} excluded from the order totals, charts and status breakdown.`,
    );
  }
  const payments = input.paymentsUndatedCount ?? 0;
  if (payments > 0) {
    lines.push(
      `${payments} captured ${payments === 1 ? "payment has" : "payments have"} no recorded time and ${payments === 1 ? "is" : "are"} excluded from the 24-hour captured count.`,
    );
  }
  const refunds = input.refundsUndatedCount ?? 0;
  if (refunds > 0) {
    lines.push(
      `${refunds} ${refunds === 1 ? "refund has" : "refunds have"} no recorded time and ${refunds === 1 ? "is" : "are"} excluded from time-window refund totals.`,
    );
  }
  return lines;
}

export const AdminDashboardPlaceholder: React.FC = () => {
  const { role } = useAdmin();
  // The dashboard is mounted for regional_manager too; its money widget reads
  // brand-only ledgers, so follow the same admin.developer gate as the nav.
  const canViewBrandMoney = useBrandMoneyAccess();

  // Loop 21/120 (partner blocker #2): store-directory filters now read the
  // real `admin_stores` Firestore collection via useStores. The fabricated
  // INITIAL_RICH_STORES/localStorage seed is gone — an empty or failed
  // backend renders empty dropdowns instead of fixture outlets.
  const { data: stores = [], isError: storesFailed } = useStores();

  // Selected filters state
  const [selectedRange, setSelectedRange] = useState<DashboardRangeKey>("today");
  const [selectedStore, setSelectedStore] = useState<string>("all");
  const [selectedCity, setSelectedCity] = useState<string>("all");

  // Dynamic lists from loaded stores
  const cities = useMemo(() => {
    const set = new Set<string>();
    stores.forEach((s) => {
      if (s.city) set.add(s.city);
    });
    return Array.from(set).sort();
  }, [stores]);

  // Filter stores based on selected city
  const filteredStoresList = useMemo(() => {
    if (selectedCity === "all") return stores;
    return stores.filter((s) => s.city.toLowerCase() === selectedCity.toLowerCase());
  }, [stores, selectedCity]);

  // Handle city change
  const handleCityChange = (city: string) => {
    setSelectedCity(city);
    // If current selected store is not in this city, reset store selection
    if (selectedStore !== "all") {
      const currentStore = stores.find((s) => s.id === selectedStore);
      if (
        currentStore &&
        currentStore.city.toLowerCase() !== city.toLowerCase() &&
        city !== "all"
      ) {
        setSelectedStore("all");
      }
    }
  };

  // Handle store change
  const handleStoreChange = (storeId: string) => {
    setSelectedStore(storeId);
    if (storeId !== "all") {
      const currentStore = stores.find((s) => s.id === storeId);
      if (currentStore && currentStore.city) {
        setSelectedCity(currentStore.city.toLowerCase());
      }
    }
  };

  /**
   * W10-R3-F1 — what the numbers on this page are actually scoped to. The pure
   * helper above owns the decision; the page only supplies the city's outlets.
   */
  const {
    scopeStoreId,
    cityFilterDoesNotScopeMetrics,
    metricsScopeLabel,
  } = dashboardScope(
    selectedStore,
    selectedCity,
    filteredStoresList.map((s) => s.id),
  );

  // 10b: clock tick. Advances the window's `to` bound once a minute, which
  // changes the query key and therefore triggers a real refetch of the
  // shifted window (the old 15s poll reassigned state to itself and did
  // nothing).
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Derived synchronously (not via effect+state): the first render already
  // queries with a real IST window instead of an empty disabled range, and
  // the window can never mix a stale tick with a fresh `new Date()`.
  const dateRange = useMemo(
    () => computeDashboardRange(selectedRange, nowTick),
    [selectedRange, nowTick],
  );

  // 10d: freshness is derived from the real summary query — the same
  // query key KpiSection already runs, so this shares the cache entry
  // instead of keeping a hand-written clock.
  const {
    data: summaryData,
    dataUpdatedAt: summaryUpdatedAt,
    isFetching: summaryFetching,
    isError: summaryFailed,
  } = useAnalyticsSummary({ ...dateRange, storeId: scopeStoreId });

  const queryClient = useQueryClient();

  // 10c: a real refresh = invalidate every admin/store query; the active
  // widgets refetch through their own react-query hooks. Feedback is the
  // freshness chip + the spinning refresh icon, no modal.
  const handleManualTrigger = async () => {
    await queryClient.invalidateQueries({ queryKey: ["admin"] });
    await queryClient.invalidateQueries({ queryKey: ["stores"] });
  };

  // 10g: real CSV export of the loaded summary metrics (never form state).
  const handleExportData = () => {
    // Never export while a refetch is in flight or after a failed update:
    // the retained data belongs to the previous window/key, so the CSV
    // would be labelled with this window's from/to but carry stale numbers.
    if (!summaryData || summaryFetching || summaryFailed) return;

    // W10-R3-F1: the export describes the scope the numbers were READ at, not
    // the filter widgets. The summary query is keyed by `scopeStoreId`, so the
    // old `store_filter` column (raw select value) mislabelled brand-wide
    // numbers as one outlet's whenever the city filter alone was active.
    const csv = buildDashboardCsv({
      windowFrom: dateRange.from,
      windowTo: dateRange.to,
      storeFilter: selectedStore,
      cityFilter: selectedCity,
      metricsScope: metricsScopeLabel,
      cityFilterApplied:
        selectedCity === "all"
          ? "no city filter"
          : cityFilterDoesNotScopeMetrics
            ? "no — city narrows the outlet list only"
            : "yes — via the single outlet in this city",
      operatorRole: role,
      revenueTotalPaise: summaryData.revenue.totalRevenuePaise,
      orderCount: summaryData.revenue.orderCount,
      aovPaise: summaryData.revenue.aov,
      newCustomers: summaryData.customers.newCustomers,
      customersAvailable: summaryData.customersAvailable,
      customersCapped: summaryData.customersCapped,
      ordersCapped: summaryData.revenue.ordersCapped,
      statusBreakdown: summaryData.statusBreakdown,
    });

    downloadCsv(
      `burgonomics-ops-export-${selectedRange}-${new Date().getTime()}.csv`,
      csv,
    );
  };

  const adminFetching = useIsFetching({ queryKey: ["admin"] }) > 0;

  // W12-R3-F6: undated rows cannot be placed in any window; the service
  // excludes them and reports the counts, and this note makes the exclusion
  // visible beside the totals instead of silently shrinking them.
  const undatedLines = undatedDisclosureLines({
    undatedOrderCount: summaryData?.undatedOrderCount,
    paymentsUndatedCount: summaryData?.paymentsUndatedCount,
    refundsUndatedCount: summaryData?.refundsUndatedCount,
  });

  return (
    <div className="space-y-6 font-sans">
      {/* Top Title Bar with Breadcrumbs & Role */}
      <PageHeader
        title="Operations Dashboard"
        description="Consolidated direct operations control room, real-time franchise monitoring metrics, and secure systems diagnostic indicators."
        breadcrumbs={[]}
        badge={<RoleChip role={role} />}
      />

      {/* W10-R3-F4: GlobalAlerts had no mount point. It renders nothing unless
          the measured health probe reports a downstream failure, so this is a
          no-op surface on a healthy day. */}
      <GlobalAlerts />

      {/* Main Filter Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] shadow-[0_4px_16px_rgba(0,0,0,0.01)] shrink-0">
        <div className="flex flex-wrap items-center gap-3">
          {/* Date range picker */}
          <div className="flex items-center gap-1.5 bg-gray-50 dark:bg-gray-900 p-1 rounded-xl border border-gray-100 dark:border-gray-800/80">
            <button
              type="button"
            aria-pressed={selectedRange === "today"}
            onClick={() => setSelectedRange("today")}
              className={`px-3 py-1.5 rounded-lg text-xs font-black uppercase transition-all cursor-pointer ${
                selectedRange === "today"
                  ? "bg-white dark:bg-gray-800 text-primary dark:text-emerald-400 shadow-sm border border-gray-100 dark:border-gray-700/50"
                  : "text-gray-400 hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              Today
            </button>
            <button
              type="button"
            aria-pressed={selectedRange === "yesterday"}
            onClick={() => setSelectedRange("yesterday")}
              className={`px-3 py-1.5 rounded-lg text-xs font-black uppercase transition-all cursor-pointer ${
                selectedRange === "yesterday"
                  ? "bg-white dark:bg-gray-800 text-primary dark:text-emerald-400 shadow-sm border border-gray-100 dark:border-gray-700/50"
                  : "text-gray-400 hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              Yesterday
            </button>
            <button
              type="button"
            aria-pressed={selectedRange === "7days"}
            onClick={() => setSelectedRange("7days")}
              className={`px-3 py-1.5 rounded-lg text-xs font-black uppercase transition-all cursor-pointer ${
                selectedRange === "7days"
                  ? "bg-white dark:bg-gray-800 text-primary dark:text-emerald-400 shadow-sm border border-gray-100 dark:border-gray-700/50"
                  : "text-gray-400 hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              7 Days
            </button>
            <button
              type="button"
            aria-pressed={selectedRange === "30days"}
            onClick={() => setSelectedRange("30days")}
              className={`px-3 py-1.5 rounded-lg text-xs font-black uppercase transition-all cursor-pointer ${
                selectedRange === "30days"
                  ? "bg-white dark:bg-gray-800 text-primary dark:text-emerald-400 shadow-sm border border-gray-100 dark:border-gray-700/50"
                  : "text-gray-400 hover:text-gray-900 dark:hover:text-white"
              }`}
            >
              30 Days
            </button>
          </div>

          {/* Store selector */}
          <div className="relative">
            <select
              aria-label="Filter by store"
              value={selectedStore}
              onChange={(e) => handleStoreChange(e.target.value)}
              className="appearance-none pl-8 pr-8 py-2 rounded-xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800 font-bold text-xs text-gray-700 dark:text-gray-300 focus:outline-none cursor-pointer"
            >
              <option value="all">All Store Outlets</option>
              {filteredStoresList.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
            <Store className="absolute left-2.5 top-2.5 text-gray-400" size={13} />
          </div>

          {/* City selector */}
          <div className="relative">
            <select
              aria-label="Filter by city"
              value={selectedCity}
              onChange={(e) => handleCityChange(e.target.value)}
              className="appearance-none pl-8 pr-8 py-2 rounded-xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800 font-bold text-xs text-gray-700 dark:text-gray-300 focus:outline-none cursor-pointer"
            >
              <option value="all">All Cities</option>
              {cities.map((city) => (
                <option key={city} value={city.toLowerCase()}>
                  {city}
                </option>
              ))}
            </select>
            <MapPin className="absolute left-2.5 top-2.5 text-gray-400" size={13} />
          </div>
        </div>

        {/* Toolbar action buttons */}
        <div className="flex items-center gap-3 self-end md:self-auto">
          <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">
            Last Updated:{" "}
            {summaryFetching
              ? "refreshing…"
              : summaryFailed
                ? "update failed"
                : formatFreshness(summaryUpdatedAt)}
          </span>

          <button
            type="button"
            aria-label="Refresh dashboard data"
            onClick={handleManualTrigger}
            className="p-2.5 rounded-xl border border-gray-100 dark:border-gray-800 hover:border-primary dark:hover:border-emerald-800 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-all cursor-pointer bg-gray-50/50 dark:bg-gray-900/30"
            title="Refetch dashboard and store queries"
          >
            <RefreshCw size={13} className={adminFetching ? "animate-spin" : ""} />
          </button>

          <button
            type="button"
            onClick={handleExportData}
            disabled={!summaryData || summaryFetching || summaryFailed}
            title="Export loaded dashboard metrics as CSV"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary hover:bg-primary/90 text-white font-bold text-xs shadow-sm cursor-pointer transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download size={13} />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {(summaryFailed || storesFailed) && (
        <div
          role="alert"
          className="rounded-[20px] border border-red-200 dark:border-red-900 bg-red-50 dark:bg-[#1A1A1A] p-4 text-xs font-bold text-red-700 dark:text-red-300"
        >
          {summaryFailed && storesFailed
            ? "Dashboard metrics and the store directory failed to load. Figures below may be stale or empty — use Refresh to retry."
            : summaryFailed
              ? "Dashboard metrics failed to update. Figures below may be stale — use Refresh to retry."
              : "The store directory failed to load, so store and city filters may be empty — use Refresh to retry."}
        </div>
      )}

      {/* W10-R3-F1: state plainly what the city filter does and does not do,
          instead of letting a decorative select imply scoped numbers. */}
      {cityFilterDoesNotScopeMetrics && (
        <div
          role="status"
          className="rounded-[20px] border border-amber-200/70 bg-amber-50/70 dark:border-amber-900/40 dark:bg-amber-950/10 p-3 text-[11px] font-bold text-amber-800 dark:text-amber-300"
        >
          City “{selectedCity}” has {filteredStoresList.length} outlets. Orders carry no city
          field, so the figures below stay at the selected outlet / brand scope — pick an outlet
          to scope them, or read the outlet list as filtered.
        </div>
      )}

      {/* Top KPI Metric Cards Grid */}
      <KpiSection dateRange={dateRange} storeId={scopeStoreId} />

      {/* W12-R3-F6: undated rows excluded from the time-window totals. */}
      {undatedLines.length > 0 && (
        <div
          role="status"
          className="rounded-[20px] border border-amber-200/70 bg-amber-50/70 p-4 text-[11px] font-bold text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/10 dark:text-amber-300"
        >
          <p className="font-black uppercase tracking-wider">
            Some rows have no recorded timestamp
          </p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 font-semibold">
            {undatedLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="mt-1.5 font-semibold">
            They are left out of the figures above rather than being counted in the selected
            period, and no read time is stamped on them.
          </p>
        </div>
      )}

      {/* Main split: Analytics & Live pipeline grids */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Time-series charts curves (code-split below-the-fold) */}
        <div className="lg:col-span-2">
          <Suspense
            fallback={
              <div
                className="h-64 rounded-[20px] border border-gray-100 bg-white dark:border-gray-800 dark:bg-[#1C1C1E] flex items-center justify-center"
                role="status"
                aria-label="Loading sales charts"
              >
                <span className="text-xs font-bold uppercase tracking-widest text-gray-400 animate-pulse">
                  Loading sales charts...
                </span>
              </div>
            }
          >
            <DashboardCharts
              dateRange={dateRange}
              storeId={scopeStoreId}
              ordersCapped={summaryData?.revenue?.ordersCapped === true}
            />
          </Suspense>
        </div>

        {/* Live POS integrations monitoring details */}
        <div className="lg:col-span-1">
          <PetpoojaStatus />
        </div>
      </div>

      {/* Live active order pipeline metrics */}
      <LiveOperations dateRange={dateRange} storeId={scopeStoreId} />

      {/* Bottom core split: Stores list and Petpooja Integration architecture note */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <StoreOverview city={selectedCity} storeId={selectedStore !== "all" ? selectedStore : undefined} />
        </div>

        <div className="lg:col-span-1 flex flex-col gap-4">
          <div className="rounded-[20px] border border-primary/15 dark:border-emerald-900/30 bg-emerald-50/40 dark:bg-[#1A1A1A] p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-white">
                <Info size={18} />
              </div>
              <div>
                <h4 className="text-sm font-black text-primary dark:text-emerald-400 font-sans uppercase">
                  Petpooja POS Architecture
                </h4>
                <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">
                  Source of Truth Division
                </p>
              </div>
            </div>

            <div className="space-y-2.5 text-xs text-gray-600 dark:text-gray-300">
              <div className="flex items-start gap-2">
                <CheckCircle
                  size={14}
                  className="text-primary dark:text-emerald-400 shrink-0 mt-0.5"
                />
                <span>
                  <strong>Petpooja POS:</strong> Handles store billing, kitchen display (KDS),
                  master item prices, and item stock levels.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle
                  size={14}
                  className="text-primary dark:text-emerald-400 shrink-0 mt-0.5"
                />
                <span>
                  <strong>Burgonomics Admin:</strong> Manages online customer app orders, store
                  online/offline availability, webhooks, and app banners/offers.
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Final operations row: Payment gateways, Cohorts and menu performers */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {canViewBrandMoney && (
          <div className="lg:col-span-1">
            <PaymentOverview dateRange={dateRange} storeId={scopeStoreId} />
          </div>
        )}
        <div className="lg:col-span-1">
          <CustomerInsights dateRange={dateRange} storeId={scopeStoreId} />
        </div>
        <div className="lg:col-span-1">
          <MenuInsights dateRange={dateRange} storeId={scopeStoreId} />
        </div>
      </div>
    </div>
  );
};
