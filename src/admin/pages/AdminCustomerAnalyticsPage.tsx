import React, { useState, useMemo } from "react";
import { Link } from "react-router-dom";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  BarChart,
  Bar,
  Cell,
  Legend,
} from "recharts";
import {
  DollarSign,
  ArrowLeft,
  Users,
  Award,
  Percent,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { StatCard, AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { customerStorage, CustomerProfile } from "./customersData";
import { istDayKey } from "@/utils/analyticsMath";

// M7: this console reads the browser-local customer directory
// (customerStorage.getCustomers() → localStorage "burg_crm_customers"). It is
// NOT connected to the live CRM, so neither the copy nor an empty chart may
// present local/absent data as a real CRM measurement.
export const ANALYTICS_SOURCE_LABEL =
  "Local directory analytics — not connected to the live CRM";

export type DirectorySourceState = "local" | "unavailable";

/** Distinguishes an unreadable source from a measured (possibly empty) one. */
export function resolveDirectorySourceState(canReadLocalDirectory: boolean): DirectorySourceState {
  return canReadLocalDirectory ? "local" : "unavailable";
}

export function describeDirectorySourceState(
  source: DirectorySourceState,
  customerCount: number,
): string {
  if (source === "unavailable") {
    return "Customer directory unavailable — the browser-local store could not be read. Nothing was measured; the live CRM is not connected.";
  }
  if (customerCount === 0) {
    return "Directory source: browser-local store, currently empty (0 records). This is a local result, not the live CRM.";
  }
  return `Directory source: browser-local store (${customerCount} record${customerCount === 1 ? "" : "s"}). Local data — not the live CRM.`;
}

function readLocalDirectoryState(): DirectorySourceState {
  if (typeof window === "undefined") return "unavailable";
  try {
    return resolveDirectorySourceState(!!window.localStorage);
  } catch {
    return "unavailable";
  }
}

/**
 * W6-R3-F8 — ISO-8601 week (Monday-start) containing `instant`, resolved in
 * IST. The old growth loop read `new Date(joinedAt)` device-local parts and
 * used a week-of-year formula anchored to Jan 1, so the SAME profile landed in
 * different cohorts on a UTC, IST or US device, and a Sunday join could share
 * a bucket with the following Monday. Weeks here are ISO weeks: Monday 00:00
 * IST through Sunday 23:59:59.999 IST. Returns null for an unparseable value.
 */
export function istIsoWeekKey(instant: unknown): string | null {
  const dayKey = istDayKey(instant);
  if (!dayKey) return null;
  const [year, month, day] = dayKey.split("-").map(Number);
  if (![year, month, day].every((part) => Number.isFinite(part))) return null;
  // Work on an IST calendar date as a UTC-midnight anchor: the ISO week is a
  // date fact, so no device timezone may participate.
  const anchor = new Date(Date.UTC(year, month - 1, day));
  const isoWeekday = anchor.getUTCDay() || 7; // Mon=1 … Sun=7
  // The Thursday of this week decides both the ISO year and week number.
  anchor.setUTCDate(anchor.getUTCDate() + 4 - isoWeekday);
  const isoYear = anchor.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1);
  const week = Math.ceil(((anchor.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

/** New joins per IST ISO week, oldest first, with a running total. */
export function bucketGrowthByIstIsoWeek(
  customers: ReadonlyArray<{ joinedAt?: string | null }>,
): Array<{ week: string; newCustomers: number; cumulative: number }> {
  const byWeek = new Map<string, number>();
  for (const c of customers) {
    const key = istIsoWeekKey(c.joinedAt);
    if (!key) continue;
    byWeek.set(key, (byWeek.get(key) ?? 0) + 1);
  }
  const sorted = [...byWeek.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  let cumulative = 0;
  return sorted.map(([week, count]) => {
    cumulative += count;
    return { week, newCustomers: count, cumulative };
  });
}

export const AdminCustomerAnalyticsPage: React.FC = () => {
  const [customers] = useState<CustomerProfile[]>(customerStorage.getCustomers());
  const [sourceState] = useState<DirectorySourceState>(readLocalDirectoryState);

  // Aggregate Metrics (derived from customerStorage — the browser-local
  // directory in localStorage, NOT the live database/CRM)
  const stats = useMemo(() => {
    const total = customers.length;
    const totalSpentSum = customers.reduce((sum, c) => sum + c.totalSpent, 0);
    const avgSpent = total > 0 ? totalSpentSum / total : 0;
    const totalOrders = customers.reduce((sum, c) => sum + c.ordersCount, 0);
    const avgOrders = total > 0 ? totalOrders / total : 0;
    const repeatBuyersCount = customers.filter((c) => c.ordersCount >= 2).length;
    const repeatPurchaseRate = total > 0 ? Math.round((repeatBuyersCount / total) * 100) : 0;

    return {
      total,
      totalSpentSum,
      avgSpent,
      avgOrders,
      repeatPurchaseRate,
    };
  }, [customers]);

  // Chart Data 1: Customer Growth (real signup timeline bucketed by ISO week
  // in IST — device-timezone independent; see bucketGrowthByIstIsoWeek)
  const growthData = useMemo(() => bucketGrowthByIstIsoWeek(customers), [customers]);

  // Chart Data 3: Geographic Distribution
  const cityDistributionData = useMemo(() => {
    const counts: Record<string, { customers: number; revenue: number }> = {};
    customers.forEach((c) => {
      if (!counts[c.city]) {
        counts[c.city] = { customers: 0, revenue: 0 };
      }
      counts[c.city].customers += 1;
      counts[c.city].revenue += c.totalSpent;
    });

    return Object.entries(counts).map(([name, stats]) => ({
      name,
      customers: stats.customers,
      revenue: Math.round(stats.revenue),
    }));
  }, [customers]);

  // Chart Data 4: Repeat purchasing curves (1, 2, 3, 4+ orders)
  const purchaseFrequencyData = useMemo(() => {
    const buckets = { "1 Order": 0, "2 Orders": 0, "3 Orders": 0, "4+ Orders": 0 };
    customers.forEach((c) => {
      if (c.ordersCount === 1) buckets["1 Order"] += 1;
      else if (c.ordersCount === 2) buckets["2 Orders"] += 1;
      else if (c.ordersCount === 3) buckets["3 Orders"] += 1;
      else if (c.ordersCount >= 4) buckets["4+ Orders"] += 1;
    });

    return [
      { frequency: "1 Checkout", customers: buckets["1 Order"], fill: "#E2E8F0" },
      { frequency: "2 Checkouts", customers: buckets["2 Orders"], fill: "#94A3B8" },
      { frequency: "3 Checkouts", customers: buckets["3 Orders"], fill: "#475569" },
      { frequency: "4+ Checkouts", customers: buckets["4+ Orders"], fill: "#0E4825" },
    ];
  }, [customers]);

  // Chart Data 5: LTV cohorts spend brackets (₹0-1K, ₹1K-3K, ₹3K-5K, ₹5K-10K, ₹10K+)
  const ltvCohortsData = useMemo(() => {
    const cohorts = { "0-1K": 0, "1K-3K": 0, "3K-5K": 0, "5K-10K": 0, "10K+": 0 };
    customers.forEach((c) => {
      const spent = c.totalSpent;
      if (spent <= 1000) cohorts["0-1K"] += 1;
      else if (spent <= 3000) cohorts["1K-3K"] += 1;
      else if (spent <= 5000) cohorts["3K-5K"] += 1;
      else if (spent <= 10000) cohorts["5K-10K"] += 1;
      else cohorts["10K+"] += 1;
    });

    return [
      { bracket: "₹0 - ₹1K", customers: cohorts["0-1K"] },
      { bracket: "₹1K - ₹3K", customers: cohorts["1K-3K"] },
      { bracket: "₹3K - ₹5K", customers: cohorts["3K-5K"] },
      { bracket: "₹5K - ₹10K", customers: cohorts["5K-10K"] },
      { bracket: "₹10K+ Spend", customers: cohorts["10K+"] },
    ];
  }, [customers]);

  return (
    <div className="space-y-6 font-sans text-xs">
      {/* Page Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <PageHeader
          title="Customer CRM Analytics Console"
          description={ANALYTICS_SOURCE_LABEL}
          breadcrumbs={[
            { label: "Customer CRM", to: "/admin/customers" },
            { label: "CRM Analytics" },
          ]}
        />

        <div className="flex items-center gap-2 self-start md:self-center">
          <Link to="/admin/customers">
            <AdminButton variant="outline" size="sm">
              <ArrowLeft size={13} className="mr-1.5" />
              <span>Back to Directory</span>
            </AdminButton>
          </Link>
        </div>
      </div>

      {/* M7: source + measurement honesty — local directory, never the live CRM */}
      <div
        role="status"
        className="rounded-2xl border border-gray-100 dark:border-gray-800/80 bg-gray-50/60 dark:bg-gray-900/20 px-4 py-3 text-[11px] font-semibold text-gray-500"
      >
        {describeDirectorySourceState(sourceState, customers.length)}
      </div>

      {/* Stats KPI Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <StatCard
          title="Consolidated CRM Profiles"
          value={stats.total.toString()}
          icon={Users}
          subtext="Browser-local directory — not the live CRM"
        />
        <StatCard
          title="Consolidated Customer Value"
          value={`₹${stats.totalSpentSum.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`}
          icon={DollarSign}
        />
        <StatCard
          title="CRM Repeat Purchase Rate"
          value={`${stats.repeatPurchaseRate}%`}
          icon={Percent}
          subtext="Profiles with multiple POS checkouts"
        />
        <StatCard
          title="Average Spender Valuation"
          value={`₹${stats.avgSpent.toFixed(2)}`}
          icon={Award}
          subtext={`Avg checkouts frequency: ${stats.avgOrders.toFixed(1)} / cust`}
        />
      </div>

      {/* Row 1: Growth line (the retired tier pie is gone) */}
      <div className="grid grid-cols-1 gap-6">
        {/* Growth Line chart */}
        <div>
          <AdminCard
            title="Consolidated Customer Base Accumulation"
            subtitle="Cumulative customer acquisition curve mapped by weekly cohorts"
          >
            <div className="h-80 w-full font-sans text-xs pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={growthData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorGrowth" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0E4825" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="#0E4825" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EAEAEA" />
                  <XAxis dataKey="week" stroke="#A3A3A3" fontSize={11} tickLine={false} />
                  <YAxis stroke="#A3A3A3" fontSize={11} tickLine={false} axisLine={false} />
                  <Tooltip
                    contentStyle={{
                      borderRadius: "16px",
                      border: "1px solid #EAEAEA",
                      boxShadow: "0 4px 20px rgba(0,0,0,0.05)",
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="cumulative"
                    name="Cumulative Profiles"
                    stroke="#0E4825"
                    strokeWidth={3}
                    fillOpacity={1}
                    fill="url(#colorGrowth)"
                  />
                  <Legend verticalAlign="top" height={36} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </AdminCard>
        </div>
      </div>

      {/* Row 2: Repeat Buying frequency bar & LTV cohort curve bar */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Repeat buying frequency */}
        <AdminCard
          title="Customer Retention & Repeat Buying Curves"
          subtitle="Breakdown of customer counts based on cumulative repeat orders"
        >
          <div className="h-80 w-full font-sans text-xs pt-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={purchaseFrequencyData}
                margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EAEAEA" />
                <XAxis dataKey="frequency" stroke="#A3A3A3" fontSize={11} tickLine={false} />
                <YAxis stroke="#A3A3A3" fontSize={11} tickLine={false} axisLine={false} />
                <Tooltip
                  contentStyle={{
                    borderRadius: "16px",
                    border: "1px solid #EAEAEA",
                  }}
                />
                <Bar dataKey="customers" name="Customers" radius={[8, 8, 0, 0]}>
                  {purchaseFrequencyData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.fill} />
                  ))}
                </Bar>
                <Legend verticalAlign="top" height={36} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </AdminCard>

        {/* LTV Spend curves */}
        <AdminCard
          title="Customer Lifetime Value (LTV) Distribution"
          subtitle="Volume of customers bucketed across gross lifetime spend milestones"
        >
          <div className="h-80 w-full font-sans text-xs pt-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={ltvCohortsData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EAEAEA" />
                <XAxis dataKey="bracket" stroke="#A3A3A3" fontSize={11} tickLine={false} />
                <YAxis stroke="#A3A3A3" fontSize={11} tickLine={false} axisLine={false} />
                <Tooltip
                  contentStyle={{
                    borderRadius: "16px",
                    border: "1px solid #EAEAEA",
                  }}
                />
                <Bar
                  dataKey="customers"
                  name="Customer count"
                  fill="#FF6600"
                  radius={[8, 8, 0, 0]}
                />
                <Legend verticalAlign="top" height={36} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </AdminCard>
      </div>

      {/* Row 3: City geographic distribution */}
      <AdminCard
        title="CRM Customer Density by Location Cities"
        subtitle="Gross profiles and accumulated sales revenue distribution mapped across cities"
      >
        <div className="h-80 w-full font-sans text-xs pt-4">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={cityDistributionData}
              margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#EAEAEA" />
              <XAxis dataKey="name" stroke="#A3A3A3" fontSize={11} tickLine={false} />
              <YAxis stroke="#A3A3A3" fontSize={11} tickLine={false} axisLine={false} />
              <Tooltip
                contentStyle={{
                  borderRadius: "16px",
                  border: "1px solid #EAEAEA",
                }}
              />
              <Bar
                dataKey="customers"
                name="Customer profiles"
                fill="#0E4825"
                radius={[6, 6, 0, 0]}
              />
              <Bar
                dataKey="revenue"
                name="Settled Sales Revenue (₹)"
                fill="#F59E0B"
                radius={[6, 6, 0, 0]}
              />
              <Legend verticalAlign="top" height={36} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </AdminCard>
    </div>
  );
};

export default AdminCustomerAnalyticsPage;
