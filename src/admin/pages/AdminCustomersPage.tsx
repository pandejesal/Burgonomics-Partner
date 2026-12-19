import React, { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { motion, AnimatePresence } from "motion/react";
import {
  Search,
  Download,
  Award,
  Mail,
  Ban,
  CheckCircle,
  Eye,
  TrendingUp,
  AlertCircle,
  Sliders,
  Send,
  Sparkles,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { StatusBadge } from "../components/Badges";
import { ConfirmDialog } from "../components/Utilities";
import { CustomerAvatar } from "../components/CustomerAvatar";
import {
  customerStorage,
  CustomerProfile,
  SavedSegment,
} from "./customersData";
import { useAdmin } from "../hooks/useAdmin";
import { demoFixturesAllowed } from "../demoSurface";
import { IST_OFFSET_MS } from "@/utils/istDay";
import { istDayKey } from "@/utils/analyticsMath";
import { toast } from "sonner";

// Loop 9/120: audit attribution names the ACTING admin — never a hardcoded identity.
export function actorLabelFor(
  fullName: string | undefined,
  role: string,
): string {
  return fullName && role ? `${fullName} (${role})` : role || "Staff";
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;

/**
 * Whole elapsed days since `lastOrderDate`, or null when the value is
 * missing/unparseable. Uses floor (not ceil) and no absolute value, so a future
 * date yields a negative elapsed value instead of counting as inactive.
 */
export function elapsedDaysSince(
  lastOrderDate: string | undefined | null,
  nowMs: number = Date.now(),
): number | null {
  if (!lastOrderDate) return null;
  const lastMs = new Date(lastOrderDate).getTime();
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs)) return null;
  return Math.floor((nowMs - lastMs) / MS_PER_DAY);
}

/** True only for a valid last-order date at least `minDays` whole days ago. */
export function isInactiveForAtLeast(
  lastOrderDate: string | undefined | null,
  minDays: number,
  nowMs: number = Date.now(),
): boolean {
  if (!Number.isFinite(minDays)) return false;
  const elapsedDays = elapsedDaysSince(lastOrderDate, nowMs);
  return elapsedDays !== null && elapsedDays >= minDays;
}

/**
 * W6-R3-F4 — "ordered today" must mean the IST calendar day, not a rolling
 * 24-hour window. The old card counted `lastOrderDate >= now - 24h`, so an
 * order at 21:00 yesterday still read as "today" all morning, and the window
 * shifted with the clock instead of flipping at IST midnight.
 */
export function orderedOnIstDay(
  lastOrderDate: string | undefined | null,
  nowMs: number,
): boolean {
  if (!lastOrderDate) return false;
  const orderKey = istDayKey(lastOrderDate);
  const todayKey = istDayKey(nowMs);
  return orderKey !== "" && orderKey === todayKey;
}

/** Profiles whose last order falls on the IST day containing `nowMs`. */
export function countOrderedOnIstDay(
  customers: ReadonlyArray<{ lastOrderDate?: string | null }>,
  nowMs: number,
): number {
  return customers.filter((c) => orderedOnIstDay(c.lastOrderDate, nowMs)).length;
}

/**
 * W6-R3-F5: recipient ids for the local campaign draft. The submit path and
 * the button's profile count share this one rule set, so the number on the
 * button is exactly the number of local drafts written.
 */
export function resolveCampaignTargets(
  customers: ReadonlyArray<CustomerProfile>,
  segments: ReadonlyArray<SavedSegment>,
  segmentFilter: string,
): string[] {
  if (segmentFilter === "all") return customers.map((c) => c.id);
  const segment = segments.find((s) => s.id === segmentFilter);
  if (!segment) return [];
  return customers
    .filter((c) => {
      const { city, minSpend, minOrders, lastOrderDays, loyaltyTier } =
        segment.filters;
      if (city && c.city !== city) return false;
      if (minSpend && c.totalSpent < minSpend) return false;
      if (minOrders && c.ordersCount < minOrders) return false;
      if (loyaltyTier && c.loyaltyTier !== loyaltyTier) return false;
      // Same rule as the table preview: "Inactive >= N days". The campaign
      // builder used to drop this silently, so an inactivity segment broadcast
      // to recently active customers.
      if (lastOrderDays) {
        if (!isInactiveForAtLeast(c.lastOrderDate, lastOrderDays))
          return false;
      }
      return true;
    })
    .map((c) => c.id);
}

/** IST is UTC+05:30 year-round, so a month key needs no DST handling. */
function istYearMonth(ms: number): { year: number; month: number } {
  const shifted = new Date(ms + IST_OFFSET_MS);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1 };
}

function istMonthKey(ms: number): string {
  const { year, month } = istYearMonth(ms);
  return `${year}-${String(month).padStart(2, "0")}`;
}

function previousIstMonthKey(ms: number): string {
  const { year, month } = istYearMonth(ms);
  return month === 1
    ? `${year - 1}-12`
    : `${year}-${String(month - 1).padStart(2, "0")}`;
}

export interface MonthlyJoinGrowth {
  thisMonthJoined: number;
  previousMonthJoined: number;
  /**
   * Month-over-month change in NEW profiles, or `null` when the previous IST
   * month has no join data to compare against. Null is the honest answer — the
   * old card printed a constant "+14.2% Growth (MoM)" that no data produced.
   */
  percent: number | null;
}

/**
 * Real month-over-month growth of new profiles, bucketed on the IST calendar
 * month of `joinedAt`. A missing/unparseable join date is skipped rather than
 * counted as zero-day growth.
 */
export function monthlyJoinGrowth(
  customers: ReadonlyArray<{ joinedAt?: string | null }>,
  nowMs: number = Date.now(),
): MonthlyJoinGrowth {
  if (!Number.isFinite(nowMs)) {
    return { thisMonthJoined: 0, previousMonthJoined: 0, percent: null };
  }
  const thisKey = istMonthKey(nowMs);
  const previousKey = previousIstMonthKey(nowMs);
  let thisMonthJoined = 0;
  let previousMonthJoined = 0;
  for (const customer of customers) {
    if (!customer?.joinedAt) continue;
    const joinedMs = new Date(customer.joinedAt).getTime();
    if (!Number.isFinite(joinedMs)) continue;
    const key = istMonthKey(joinedMs);
    if (key === thisKey) thisMonthJoined += 1;
    else if (key === previousKey) previousMonthJoined += 1;
  }
  return {
    thisMonthJoined,
    previousMonthJoined,
    percent:
      previousMonthJoined > 0
        ? ((thisMonthJoined - previousMonthJoined) / previousMonthJoined) * 100
        : null,
  };
}

/**
 * W5-R3-F3: what an empty table actually means.
 *
 * The list is the device-local `customerStorage` scratch pad, so "nothing
 * matches your filters" and "this device has no records" are different facts.
 * The old copy merged them and told staff to "reset filters to fetch profiles",
 * implying a server read that does not happen on this page.
 */
export function directoryEmptyState(customerCount: number): {
  heading: string;
  body: string;
} {
  if (customerCount === 0) {
    return {
      heading: "No customer records on this device",
      body:
        "This admin list is a device-local scratch pad kept in browser storage; no " +
        "customer directory is wired to it, so nothing was filtered out. The live " +
        "customer records are on the Customers page.",
    };
  }
  return {
    heading: "No profiles match the active filters",
    body:
      `None of the ${customerCount} profiles stored on this device match the ` +
      "current search or filters. Clear the search box or filters to show them again.",
  };
}

export const AdminCustomersPage: React.FC = () => {
  const { role, admin } = useAdmin();
  // Loop 9/120: audit attribution must name the ACTING admin. A hardcoded
  // "Super Admin" identity once stamped every loyalty/block/campaign record
  // with the wrong operator.
  const actorLabel = actorLabelFor(admin?.fullName, role);

  // W6-R3-F4: "ordered today (IST)" needs a clock that advances without a data
  // mutation, and flips at IST midnight. A frozen `Date.now()` in a memo kept
  // yesterday's count on screen until the list changed; a per-minute tick plus
  // visibility re-read keeps the KPI honest while the tab is open.
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const timer = setInterval(tick, 60_000);
    const onVisibility = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") tick();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, []);

  // Storage Subscription
  const [customers, setCustomers] = useState<CustomerProfile[]>(
    customerStorage.getCustomers(),
  );
  const [segments, setSegments] = useState<SavedSegment[]>(
    customerStorage.getSegments(),
  );

  useEffect(() => {
    const sub = customerStorage.subscribe(() => {
      setCustomers([...customerStorage.getCustomers()]);
      setSegments([...customerStorage.getSegments()]);
    });
    return () => {
      sub();
    };
  }, []);

  // UI state
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCity, setSelectedCity] = useState("all");
  const [selectedStore, setSelectedStore] = useState("all");
  const [selectedTier, setSelectedTier] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [selectedSegment, setSelectedSegment] = useState("all");

  // Dialog / Action states
  const [selectedCustForAction, setSelectedCustForAction] =
    useState<CustomerProfile | null>(null);
  const [confirmBlockCust, setConfirmBlockCust] =
    useState<CustomerProfile | null>(null);

  // Points Adjust Modal State
  const [pointsAdjustCust, setPointsAdjustCust] =
    useState<CustomerProfile | null>(null);
  const [pointsAmount, setPointsAmount] = useState(100);
  const [pointsAction, setPointsAction] = useState<"ADD" | "REMOVE" | "EXPIRE">(
    "ADD",
  );
  const [pointsReason, setPointsReason] = useState("");

  // Broadcast campaign Modal State
  const [showCampaignModal, setShowCampaignModal] = useState(false);
  const [campaignType, setCampaignType] = useState<
    "SMS" | "Push" | "WhatsApp" | "Email"
  >("WhatsApp");
  const [campaignTitle, setCampaignTitle] = useState("");
  const [campaignBody, setCampaignBody] = useState("");
  const [campaignSegmentFilter, setCampaignSegmentFilter] = useState("all");

  // Cities and Stores options
  const uniqueCities = useMemo(() => {
    return Array.from(new Set(customers.map((c) => c.city)));
  }, [customers]);

  const uniqueStores = useMemo(() => {
    return Array.from(new Set(customers.map((c) => c.preferredStore)));
  }, [customers]);

  // Aggregate Metrics (HubSpot / McDonald's Level Intelligence)
  const stats = useMemo(() => {
    const total = customers.length;
    // W6-R3-F4: real profiles whose last order falls on the current IST
    // calendar day (may be missing, so skipped). Replaces a rolling 24h window
    // that the card labelled as live activity "today".
    const orderedTodayIst = countOrderedOnIstDay(customers, nowMs);
    const goldOrAbove = customers.filter((c) =>
      ["Gold", "Platinum", "VIP"].includes(c.loyaltyTier),
    ).length;
    const returningCustCount = customers.filter(
      (c) => c.ordersCount > 3,
    ).length;
    const totalSpentSum = customers.reduce((sum, c) => sum + c.totalSpent, 0);
    const avgSpend = total > 0 ? totalSpentSum / total : 0;
    const totalOrders = customers.reduce((sum, c) => sum + c.ordersCount, 0);
    const avgOrderValue = totalOrders > 0 ? totalSpentSum / totalOrders : 0;
    const blockedCount = customers.filter((c) => c.status === "Blocked").length;

    return {
      total,
      orderedTodayIst,
      goldOrAbove,
      returningPercent:
        total > 0 ? Math.round((returningCustCount / total) * 100) : 0,
      totalSpentSum,
      avgSpend,
      avgOrderValue,
      blockedCount,
      // W5-R3-F2: real join growth from `joinedAt`, never a constant.
      joinsGrowth: monthlyJoinGrowth(customers),
    };
  }, [customers, nowMs]);

  // Filters logic
  const filteredCustomers = useMemo(() => {
    return customers.filter((c) => {
      // Search Box (Name, phone, email, ID)
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const match =
          c.fullName.toLowerCase().includes(query) ||
          c.phone.includes(query) ||
          c.email.toLowerCase().includes(query) ||
          c.id.toLowerCase().includes(query);
        if (!match) return false;
      }

      // City filter
      if (selectedCity !== "all" && c.city !== selectedCity) return false;

      // Store filter
      if (selectedStore !== "all" && c.preferredStore !== selectedStore)
        return false;

      // Tier filter
      if (selectedTier !== "all" && c.loyaltyTier !== selectedTier)
        return false;

      // Status filter
      if (selectedStatus !== "all" && c.status !== selectedStatus) return false;

      // Segment filter
      if (selectedSegment !== "all") {
        const segment = segments.find((s) => s.id === selectedSegment);
        if (segment) {
          const { city, minSpend, minOrders, lastOrderDays, loyaltyTier } =
            segment.filters;
          if (city && c.city !== city) return false;
          if (minSpend && c.totalSpent < minSpend) return false;
          if (minOrders && c.ordersCount < minOrders) return false;
          if (loyaltyTier && c.loyaltyTier !== loyaltyTier) return false;

          if (lastOrderDays) {
            if (!isInactiveForAtLeast(c.lastOrderDate, lastOrderDays))
              return false;
          }
        }
      }

      return true;
    });
  }, [
    customers,
    searchQuery,
    selectedCity,
    selectedStore,
    selectedTier,
    selectedStatus,
    selectedSegment,
    segments,
  ]);

  // Actions
  const handlePointsAdjustSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pointsAdjustCust) return;
    if (!pointsReason.trim()) {
      toast.error(
        "Please supply a reason for modifying points for auditing purposes.",
      );
      return;
    }

    customerStorage.adjustLoyaltyPoints(
      pointsAdjustCust.id,
      pointsAction,
      pointsAmount,
      pointsReason,
      actorLabel,
    );

    setPointsAdjustCust(null);
    setPointsReason("");
    setPointsAmount(100);
  };

  // No server suspend/ban action exists — this only flips a localStorage
  // demo tag. Keep it available in dev/test, disabled in production.
  const localTagEnabled = demoFixturesAllowed(import.meta.env.PROD);

  const handleToggleBlock = () => {
    if (!confirmBlockCust) return;
    if (!localTagEnabled) {
      toast.error(
        "Suspend is unavailable in production: no server ban action is wired. This control is a local demo-only tag.",
      );
      setConfirmBlockCust(null);
      return;
    }
    customerStorage.toggleBlockStatus(confirmBlockCust.id, actorLabel);
    setConfirmBlockCust(null);
  };

  // W6-R3-F5: the modal writes local drafts, so the button states exactly how
  // many profiles on this device will receive one.
  const campaignTargetCount = useMemo(
    () => resolveCampaignTargets(customers, segments, campaignSegmentFilter).length,
    [customers, segments, campaignSegmentFilter],
  );

  const handleCampaignSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!campaignTitle.trim() || !campaignBody.trim()) {
      toast.error("Please fill in the campaign title and body message.");
      return;
    }

    const targets = resolveCampaignTargets(
      customers,
      segments,
      campaignSegmentFilter,
    );

    if (targets.length === 0) {
      toast.error("The selected segment has 0 customers matching these rules.");
      return;
    }

    customerStorage.broadcastCampaign(
      campaignType,
      campaignTitle,
      campaignBody,
      targets,
      actorLabel,
    );
    setShowCampaignModal(false);
    setCampaignTitle("");
    setCampaignBody("");
  };

  const handleDownloadReport = (format: "CSV" | "EXCEL" | "PDF") => {
    if (format === "PDF") {
      toast.error(
        "PDF export isn't available yet. Please use CSV or Excel instead.",
      );
      return;
    }
    // Loop 9/120 honest copy: this exports the LOCAL directory snapshot —
    // the old toast claimed cryptographic signing that never happens.
    toast.success(`Compiling Customer ${format} from the local directory...`);

    setTimeout(() => {
      if (format === "CSV" || format === "EXCEL") {
        const headers = [
          "Customer ID",
          "Full Name",
          "Contact",
          "Email",
          "City",
          "Store",
          "Total Orders",
          "Lifetime Revenue",
          "Tier",
          "Joined At",
          "Status",
        ];
        const rows = filteredCustomers.map((c) => [
          c.id,
          c.fullName,
          c.phone,
          c.email,
          c.city,
          c.preferredStore,
          c.ordersCount,
          `₹${c.totalSpent.toFixed(2)}`,
          c.loyaltyTier,
          c.joinedAt,
          c.status,
        ]);

        const content = [
          headers.join(","),
          ...rows.map((r) => r.map((cell) => `"${cell}"`).join(",")),
        ].join("\n");
        const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.setAttribute("href", url);
        link.setAttribute(
          "download",
          `burgonomics-crm-export-${Date.now()}.csv`,
        );
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        toast.success(`CRM export downloaded — device-local records only.`);
      }
    }, 1200);
  };

  // W5-R3-F3: the empty table names which fact is true — no records on this
  // device, or records that the active filters exclude.
  const emptyState = directoryEmptyState(customers.length);

  return (
    <div className="space-y-6 font-sans text-xs">
      {/* Page Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <PageHeader
          title="Customer Intelligence & Loyalty CRM"
          description="Consolidated customer records, loyalty tiers, segment builders, support desk notes and locally drafted campaigns. Rows are device-local; no live customer directory is wired here."
          breadcrumbs={[{ label: "Customer CRM Desk" }]}
        />

        <div className="flex items-center gap-2 self-start md:self-center">
          {/* Loop 9/120 honesty: this directory is local seed data — no live
              customers source is wired yet (server adjustCoins exists for the
              day it is). Never present rows as live records. */}
          <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[9px] font-black uppercase bg-gray-800 text-amber-300 border border-amber-400/40">
            Local directory
          </span>
          <Link to="/admin/customers/analytics">
            <AdminButton variant="outline" size="sm">
              <TrendingUp
                size={13}
                className="mr-1.5 text-accent dark:text-accent-light"
              />
              <span>CRM Analytics</span>
            </AdminButton>
          </Link>
          <Link to="/admin/customers/segments">
            <AdminButton variant="outline" size="sm">
              <Sliders size={13} className="mr-1.5" />
              <span>Manage Segments</span>
            </AdminButton>
          </Link>
          <Link to="/admin/customers/loyalty">
            <AdminButton variant="outline" size="sm">
              <Award size={13} className="mr-1.5 text-yellow-500" />
              <span>Configure Loyalty</span>
            </AdminButton>
          </Link>
          <AdminButton
            variant="primary"
            size="sm"
            onClick={() => setShowCampaignModal(true)}
          >
            <Mail size={13} className="mr-1.5" />
            <span>Draft Local Campaign</span>
          </AdminButton>
        </div>
      </div>

      {/* KPI Grid (Enterprise SaaS Level Metrics) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <AdminCard className="relative overflow-hidden">
          <div className="absolute top-0 right-0 w-24 h-24 bg-gray-100 rounded-full blur-2xl dark:bg-gray-800/10" />
          <span className="block text-[9px] font-black text-gray-400 uppercase tracking-widest font-mono">
            TOTAL CUSTOMERS
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {stats.total}
          </span>
          {/* W5-R3-F2: the card used to print a constant "+14.2% Growth (MoM)".
              Growth is now computed from joinedAt in IST months; with no prior
              month to compare against it says so instead of inventing a trend. */}
          {stats.joinsGrowth.percent === null ? (
            <div className="flex items-center gap-1.5 text-[10px] text-gray-400 font-mono mt-1.5">
              <span>No prior-month join baseline</span>
            </div>
          ) : (
            <div
              className={`flex items-center gap-1 text-[10px] font-bold mt-1.5 ${
                stats.joinsGrowth.percent >= 0 ? "text-emerald-600" : "text-rose-600"
              }`}
            >
              <TrendingUp size={10} />
              <span>
                {stats.joinsGrowth.percent > 0 ? "+" : ""}
                {stats.joinsGrowth.percent.toFixed(1)}% new profiles (MoM)
              </span>
            </div>
          )}
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            {stats.joinsGrowth.thisMonthJoined} joined this month,{" "}
            {stats.joinsGrowth.previousMonthJoined} last month
          </span>
        </AdminCard>

        <AdminCard className="relative overflow-hidden border-l-4 border-l-[#0E4825]">
          <div className="absolute top-0 right-0 w-24 h-24 bg-emerald-500/5 rounded-full blur-2xl" />
          <span className="block text-[9px] font-black text-primary dark:text-emerald-400 uppercase tracking-widest font-mono">
            LIFETIME CRM REVENUE
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            ₹
            {stats.totalSpentSum.toLocaleString("en-IN", {
              minimumFractionDigits: 2,
            })}
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            Average Spend: ₹{stats.avgSpend.toFixed(2)} / cust
          </span>
        </AdminCard>

        <AdminCard className="relative overflow-hidden border-l-4 border-l-accent">
          <div className="absolute top-0 right-0 w-24 h-24 bg-orange-500/5 rounded-full blur-2xl" />
          <span className="block text-[9px] font-black text-accent dark:text-accent-light uppercase tracking-widest font-mono">
            REPEAT PURCHASE RATE
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {stats.returningPercent}%
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            Customers with 4+ repeat orders
          </span>
        </AdminCard>

        <AdminCard className="relative overflow-hidden">
          <span className="block text-[9px] font-black text-gray-400 uppercase tracking-widest font-mono">
            AVERAGE ORDER VALUE
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            ₹{stats.avgOrderValue.toFixed(2)}
          </span>
          <div className="flex items-center gap-1.5 text-[10px] text-gray-400 font-mono mt-1">
            <span>{stats.orderedTodayIst} ordered today (IST)</span>
          </div>
        </AdminCard>
      </div>

      {/* Filter and Search Panel */}
      <AdminCard className="p-5">
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row gap-3 items-center">
            {/* Search Box */}
            <div className="relative w-full md:flex-1">
              <input
                type="text"
                aria-label="Search customers by name, phone, email or customer ID"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by Customer Name, Phone, Email, Customer ID..."
                className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-xl py-2 px-4 pl-10 text-xs font-semibold focus:outline-none focus:border-primary dark:text-white"
              />
              <Search
                size={14}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400"
              />
            </div>

            {/* Segment select dropdown */}
            <div className="w-full md:w-56 relative">
              <select
                aria-label="Customer segment"
                value={selectedSegment}
                onChange={(e) => setSelectedSegment(e.target.value)}
                className="w-full appearance-none bg-gray-50 dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-xl py-2 px-4 text-xs font-bold focus:outline-none dark:text-white"
              >
                <option value="all">All Core Segments</option>
                {segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400 font-bold">
                ▼
              </div>
            </div>

            <div className="flex items-center gap-2 self-end md:self-auto shrink-0">
              <AdminButton
                variant="outline"
                size="sm"
                onClick={() => handleDownloadReport("CSV")}
              >
                <Download size={13} className="mr-1.5" />
                <span>Export CSV</span>
              </AdminButton>
            </div>
          </div>

          {/* Collapsible/Extended Multi-filters */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-gray-50/50 dark:bg-gray-900/10 p-3 rounded-2xl border border-gray-100 dark:border-gray-800/40">
            {/* City */}
            <div>
              <label className="block text-[9px] font-bold text-gray-400 uppercase mb-1 font-mono">
                Location City
              </label>
              <select
                aria-label="Location city"
                value={selectedCity}
                onChange={(e) => setSelectedCity(e.target.value)}
                className="w-full bg-white dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-lg py-1 px-2.5 text-[11px] font-semibold text-gray-700 dark:text-gray-200"
              >
                <option value="all">All Cities</option>
                {uniqueCities.map((city) => (
                  <option key={city} value={city}>
                    {city}
                  </option>
                ))}
              </select>
            </div>

            {/* Store */}
            <div>
              <label className="block text-[9px] font-bold text-gray-400 uppercase mb-1 font-mono">
                Preferred Store
              </label>
              <select
                aria-label="Preferred store"
                value={selectedStore}
                onChange={(e) => setSelectedStore(e.target.value)}
                className="w-full bg-white dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-lg py-1 px-2.5 text-[11px] font-semibold text-gray-700 dark:text-gray-200"
              >
                <option value="all">All Stores</option>
                {uniqueStores.map((store) => (
                  <option key={store} value={store}>
                    {store.replace("Burgonomics ", "")}
                  </option>
                ))}
              </select>
            </div>

            {/* Loyalty Tier */}
            <div>
              <label className="block text-[9px] font-bold text-gray-400 uppercase mb-1 font-mono">
                Loyalty Tier
              </label>
              <select
                aria-label="Loyalty tier"
                value={selectedTier}
                onChange={(e) => setSelectedTier(e.target.value)}
                className="w-full bg-white dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-lg py-1 px-2.5 text-[11px] font-semibold text-gray-700 dark:text-gray-200"
              >
                <option value="all">All Tiers</option>
                <option value="Bronze">Bronze Tier</option>
                <option value="Silver">Silver Tier</option>
                <option value="Gold">Gold Tier</option>
                <option value="Platinum">Platinum Tier</option>
                <option value="VIP">VIP Tier</option>
              </select>
            </div>

            {/* Status */}
            <div>
              <label className="block text-[9px] font-bold text-gray-400 uppercase mb-1 font-mono">
                Status
              </label>
              <select
                aria-label="Account status"
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value)}
                className="w-full bg-white dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-lg py-1 px-2.5 text-[11px] font-semibold text-gray-700 dark:text-gray-200"
              >
                <option value="all">All Accounts</option>
                <option value="Active">Active Profile</option>
                <option value="Blocked">Blocked (local demo tag)</option>
              </select>
            </div>
          </div>
        </div>
      </AdminCard>

      {/* Main CRM Table Directory */}
      {/* W5-R3-F3: this list is the device-local `customerStorage` scratch pad
          (localStorage `burg_crm_customers`), NOT a database ledger. The card
          used to say "profiles from database ledger" and, when nothing
          matched, told staff to "reset filters to fetch profiles" — implying a
          server read that does not exist on this page. */}
      <AdminCard
        title="Local CRM scratch list (this device)"
        subtitle={`Showing ${filteredCustomers.length} of ${customers.length} profiles stored in this browser — not the live customer directory`}
      >
        {filteredCustomers.length === 0 ? (
          <div className="py-12 text-center text-gray-400 font-mono">
            <AlertCircle size={24} className="mx-auto mb-2 opacity-40" />
            <h4 className="font-bold text-gray-900 dark:text-white text-xs">
              {emptyState.heading}
            </h4>
            <p className="text-[10px] text-gray-400 mt-1 max-w-md mx-auto leading-relaxed">
              {emptyState.body}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-gray-100 dark:border-gray-800/60">
            <table className="w-full text-left border-collapse font-sans text-xs">
              <thead>
                <tr className="bg-gray-50 dark:bg-gray-900 border-b border-gray-100 dark:border-gray-800 text-[10px] uppercase font-bold text-gray-400 tracking-wider font-mono">
                  <th className="py-3.5 px-4">Profile</th>
                  <th className="py-3.5 px-4">Location</th>
                  <th className="py-3.5 px-4 text-center">Loyalty Tier</th>
                  <th className="py-3.5 px-4 text-center">Orders Count</th>
                  <th className="py-3.5 px-4 text-right">Lifetime Spent</th>
                  <th className="py-3.5 px-4 text-center">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-gray-800/40">
                {filteredCustomers.map((c) => {
                  let tierColor =
                    "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300";
                  if (c.loyaltyTier === "VIP")
                    tierColor =
                      "bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 font-extrabold";
                  else if (c.loyaltyTier === "Platinum")
                    tierColor =
                      "bg-cyan-100 text-cyan-700 dark:bg-cyan-950/40 dark:text-cyan-300 font-bold";
                  else if (c.loyaltyTier === "Gold")
                    tierColor =
                      "bg-yellow-50 text-yellow-700 border border-yellow-200 dark:bg-yellow-950/25 dark:text-yellow-400";
                  else if (c.loyaltyTier === "Silver")
                    tierColor =
                      "bg-slate-100 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300";

                  return (
                    <tr
                      key={c.id}
                      className="hover:bg-gray-50/40 dark:hover:bg-gray-900/10 transition-colors"
                    >
                      {/* Name & ID & contact */}
                      <td className="py-4 px-4">
                        <div className="flex items-center gap-3">
                          <CustomerAvatar
                            fullName={c.fullName}
                            avatarUrl={c.avatar}
                            className="w-10 h-10 rounded-full border border-gray-150 dark:border-gray-800 shadow-sm"
                          />
                          <div className="space-y-0.5">
                            <span className="font-extrabold text-gray-900 dark:text-white block hover:underline text-[12px]">
                              <Link to={`/admin/customers/${c.id}`}>
                                {c.fullName}
                              </Link>
                            </span>
                            <span className="font-mono text-[9px] text-gray-400 uppercase tracking-wider block">
                              {c.id}
                            </span>
                            <span className="font-mono text-[10px] text-gray-500 block">
                              {c.phone}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* City & Preferred Store */}
                      <td className="py-4 px-4 font-sans text-xs text-gray-500">
                        <span className="font-bold text-gray-800 dark:text-gray-300 block">
                          {c.city}
                        </span>
                        <span className="text-[10px] block mt-0.5">
                          {c.preferredStore.replace("Burgonomics ", "")}
                        </span>
                        <span className="text-[9px] text-gray-400 mt-1 block">
                          Joined: {c.joinedAt || "not recorded"}
                        </span>
                      </td>

                      {/* Loyalty Tier */}
                      <td className="py-4 px-4 text-center">
                        <span
                          className={`px-2.5 py-0.5 rounded-full font-mono text-[9px] tracking-wide uppercase ${tierColor}`}
                        >
                          {c.loyaltyTier}
                        </span>
                        <span className="block text-[9px] text-gray-400 font-mono mt-1">
                          {c.loyalty.currentPoints} pts
                        </span>
                      </td>

                      {/* Orders Count */}
                      <td className="py-4 px-4 text-center font-mono font-bold text-gray-700 dark:text-gray-300">
                        <span className="block text-[12px]">
                          {c.ordersCount}
                        </span>
                        <span className="text-[9px] text-gray-400 font-sans font-medium">
                          Last order: {c.lastOrderDate || "not recorded"}
                        </span>
                      </td>

                      {/* Lifetime Spend */}
                      <td className="py-4 px-4 text-right font-mono font-black text-primary dark:text-emerald-400 text-[12px]">
                        ₹{c.totalSpent.toFixed(2)}
                      </td>

                      {/* Status */}
                      <td className="py-4 px-4 text-center">
                        <StatusBadge
                          status={c.status === "Active" ? "active" : "inactive"}
                          label={
                            c.status === "Blocked"
                              ? "Blocked (local)"
                              : c.status
                          }
                        />
                      </td>

                      {/* Operations */}
                      <td className="py-4 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {/* Adjust points — local demo write only (no server
                              loyalty ledger exists; retired programme). */}
                          <button
                            onClick={() => setPointsAdjustCust(c)}
                            disabled={!localTagEnabled}
                            title={
                              !localTagEnabled
                                ? "Unavailable in production — no server loyalty write is wired"
                                : "Adjust loyalty points (demo record only)"
                            }
                            className={`p-1.5 rounded-lg border border-gray-150 dark:border-gray-800 ${
                              localTagEnabled
                                ? "hover:bg-gray-100 text-gray-500 hover:text-gray-900 dark:hover:bg-gray-800 cursor-pointer"
                                : "opacity-40 cursor-not-allowed"
                            }`}
                          >
                            <Award size={13} className="text-yellow-600" />
                          </button>

                          {/* Local demo-only tag toggle (no server suspension exists) */}
                          <button
                            onClick={() => setConfirmBlockCust(c)}
                            disabled={!localTagEnabled}
                            title={
                              !localTagEnabled
                                ? "Unavailable in production — no server ban action is wired"
                                : c.status === "Active"
                                  ? "Set local demo-only tag: Blocked (does not log customer out)"
                                  : "Clear local demo tag: Active"
                            }
                            className={`p-1.5 rounded-lg border ${
                              localTagEnabled
                                ? "cursor-pointer"
                                : "cursor-not-allowed opacity-40"
                            } ${
                              c.status === "Active"
                                ? "border-red-100 text-red-500 hover:bg-red-50"
                                : "border-emerald-100 text-emerald-500 hover:bg-emerald-50"
                            }`}
                          >
                            {c.status === "Active" ? (
                              <Ban size={13} />
                            ) : (
                              <CheckCircle size={13} />
                            )}
                          </button>

                          {/* Profile deep-link */}
                          <Link to={`/admin/customers/${c.id}`}>
                            <AdminButton
                              variant="outline"
                              size="sm"
                              className="h-7 py-0 px-2 flex items-center gap-1"
                            >
                              <Eye size={12} />
                              <span>View Profile</span>
                            </AdminButton>
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </AdminCard>

      {/* Adjust Points Modal */}
      <AnimatePresence>
        {pointsAdjustCust && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-[2px]">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white dark:bg-[#1A1A1A] w-full max-w-sm rounded-[20px] p-6 shadow-2xl border border-gray-100 dark:border-gray-800"
            >
              <div className="flex items-center justify-between border-b border-gray-50 dark:border-gray-800/60 pb-3 mb-4">
                <div className="space-y-0.5">
                  <h3 className="text-xs font-black text-gray-900 dark:text-white uppercase tracking-tight">
                    Adjust Customer Wallet
                  </h3>
                  <p className="text-[10px] text-gray-400">
                    Audited points modifier for {pointsAdjustCust.fullName}
                  </p>
                </div>
              </div>

              <form onSubmit={handlePointsAdjustSubmit} className="space-y-4">
                <div className="grid grid-cols-3 gap-1.5 p-1 bg-gray-50 dark:bg-gray-900 rounded-xl">
                  {(["ADD", "REMOVE", "EXPIRE"] as const).map((act) => (
                    <button
                      key={act}
                      type="button"
                      onClick={() => setPointsAction(act)}
                      className={`py-1.5 rounded-lg text-[10px] font-black uppercase font-mono transition-all ${
                        pointsAction === act
                          ? "bg-primary text-white"
                          : "text-gray-400 hover:text-gray-900"
                      }`}
                    >
                      {act}
                    </button>
                  ))}
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono">
                    Loyalty Points Amount
                  </label>
                  <input
                    type="number"
                    aria-label="Loyalty points amount"
                    min={1}
                    required
                    value={pointsAmount}
                    onChange={(e) =>
                      setPointsAmount(parseInt(e.target.value) || 0)
                    }
                    className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-xl py-2 px-3 text-xs font-bold text-gray-800 dark:text-white focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono font-bold">
                    Audit Ledger Reason
                  </label>
                  <textarea
                    required
                    rows={2}
                    value={pointsReason}
                    onChange={(e) => setPointsReason(e.target.value)}
                    placeholder="E.g. Guest hospitality recovery, manually adjusting system delay gap, birthday gesture..."
                    className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-xl p-3 focus:outline-none placeholder-gray-400 leading-normal"
                  />
                </div>

                <div className="flex gap-2 pt-3 border-t border-gray-50 dark:border-gray-800/60">
                  <button
                    type="button"
                    onClick={() => setPointsAdjustCust(null)}
                    className="flex-1 py-2 text-center font-bold border border-gray-100 dark:border-gray-850 rounded-xl hover:bg-gray-50 text-gray-400"
                  >
                    Cancel
                  </button>
                  <AdminButton
                    type="submit"
                    variant="primary"
                    className="flex-1 py-2 rounded-xl"
                  >
                    Apply Points
                  </AdminButton>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Broadcast Campaign Modal */}
      <AnimatePresence>
        {showCampaignModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-[2px]">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white dark:bg-[#1A1A1A] w-full max-w-md rounded-[20px] p-6 shadow-2xl border border-gray-100 dark:border-gray-800"
            >
              <div className="flex items-center justify-between border-b border-gray-50 dark:border-gray-800/60 pb-3 mb-4">
                <div className="space-y-0.5 flex items-center gap-1.5">
                  <Sparkles
                    size={14}
                    className="text-accent dark:text-accent-light"
                  />
                  <h3 className="text-xs font-black text-gray-900 dark:text-white uppercase tracking-tight">
                    Local Campaign Draft
                  </h3>
                </div>
              </div>

              <form
                onSubmit={handleCampaignSubmit}
                className="space-y-4 font-sans text-xs"
              >
                {/* Gateway */}
                <div className="grid grid-cols-4 gap-1 bg-gray-50 dark:bg-gray-900 p-1 rounded-xl">
                  {(["SMS", "Push", "WhatsApp", "Email"] as const).map(
                    (type) => (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setCampaignType(type)}
                        className={`py-1.5 rounded-lg text-[9px] font-black uppercase font-mono transition-all ${
                          campaignType === type
                            ? "bg-primary text-white"
                            : "text-gray-400 hover:text-gray-900"
                        }`}
                      >
                        {type}
                      </button>
                    ),
                  )}
                </div>

                {/* Target segment */}
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono">
                    Target Campaign Audience
                  </label>
                  <select
                    aria-label="Target campaign audience"
                    value={campaignSegmentFilter}
                    onChange={(e) => setCampaignSegmentFilter(e.target.value)}
                    className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-xl py-2 px-3 focus:outline-none"
                  >
                    <option value="all">
                      All {customers.length} profiles on this device
                    </option>
                    {segments.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.description})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono">
                    Campaign Heading / Subject
                  </label>
                  <input
                    type="text"
                    aria-label="Campaign heading or subject"
                    required
                    value={campaignTitle}
                    onChange={(e) => setCampaignTitle(e.target.value)}
                    placeholder="E.g. Hot Pizza Burger Weekend Deal!"
                    className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-xl py-2 px-3 text-xs font-bold text-gray-800 dark:text-white focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono font-bold">
                    Body Message Markup
                  </label>
                  <textarea
                    required
                    rows={4}
                    value={campaignBody}
                    onChange={(e) => setCampaignBody(e.target.value)}
                    placeholder="Use literal tags such as {name} or {points} to personalize template delivery. Hi {name}! Grab 2 Double Cheese Burgers and get 25% off!"
                    className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-xl p-3 focus:outline-none placeholder-gray-400 leading-normal"
                  />
                </div>

                <div className="flex gap-2 pt-3 border-t border-gray-50 dark:border-gray-800/60">
                  <button
                    type="button"
                    onClick={() => setShowCampaignModal(false)}
                    className="flex-1 py-2 text-center font-bold border border-gray-150 dark:border-gray-850 rounded-xl hover:bg-gray-50 text-gray-400"
                  >
                    Cancel
                  </button>
                  <AdminButton
                    type="submit"
                    variant="primary"
                    className="flex-1 py-2 rounded-xl"
                  >
                    <Send size={11} className="mr-1 inline" />
                    <span>
                      Draft for {campaignTargetCount} profile
                      {campaignTargetCount === 1 ? "" : "s"}
                    </span>
                  </AdminButton>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Suspension Confirmation */}
      {confirmBlockCust && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setConfirmBlockCust(null)}
          onConfirm={handleToggleBlock}
          isDestructive={confirmBlockCust.status === "Active"}
          title={`${confirmBlockCust.status === "Active" ? "Set local demo-only tag" : "Clear local demo tag"}?`}
          description={
            confirmBlockCust.status === "Active"
              ? `Set a local demo-only 'Blocked' tag for ${confirmBlockCust.fullName} on this device? No server action is wired: the customer is NOT logged out, NOT banned from checkout, and other devices are unaffected.`
              : `Clear the local demo-only 'Blocked' tag for ${confirmBlockCust.fullName} on this device? This does not change any server account or login access.`
          }
          confirmLabel={
            confirmBlockCust.status === "Active"
              ? "Set Local Tag"
              : "Clear Local Tag"
          }
        />
      )}
    </div>
  );
};

export default AdminCustomersPage;
