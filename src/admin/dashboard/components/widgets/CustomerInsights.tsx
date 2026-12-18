import React from "react";
import { useAnalyticsSummary } from "../../hooks/useDashboardData";
import { useAuthStore } from "@/stores/authStore";
import { isBrandRole } from "@/core/auth/routePolicy";
import {
  Users,
  AlertTriangle,
  Heart,
  UserPlus,
} from "lucide-react";

export const CustomerInsights: React.FC<{
  dateRange: { from: string; to: string };
  /** W10-R3-F1: cohort counts are brand-wide; the widget states that instead of
   * implying the outlet filter applies. */
  storeId?: string;
}> = ({ dateRange, storeId }) => {
  const { data: analytics, isLoading, isError, refetch } = useAnalyticsSummary({
    ...dateRange,
    storeId,
  });
  // Customer PII (`users`) is brand-readable only: for every other role the
  // service returns an honest empty with `customersAvailable: false`, and the
  // widget says so instead of rendering fabricated zero KPIs.
  //
  // F7: for a BRAND role the same flag means the read FAILED, not that the
  // role is restricted, so the two cases get different copy.
  const { user } = useAuthStore();
  const isBrand = isBrandRole(user?.role);
  const customersAvailable =
    isBrand &&
    (analytics as { customersAvailable?: boolean } | undefined)?.customersAvailable !== false;

  if (!isLoading && !isError && analytics && !customersAvailable) {
    return (
      <div className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-6 space-y-4 h-full flex flex-col justify-between">
        <div className="flex items-center justify-between pb-4 border-b border-gray-50 dark:border-gray-800/50 mb-5">
          <div>
            <h4 className="text-sm font-black text-gray-900 dark:text-white font-sans uppercase">
              Customer Cohorts
            </h4>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mt-0.5">
              Account age: created in the last 7 days vs. older accounts
            </p>
          </div>
          <Users size={16} className="text-primary dark:text-emerald-400 shrink-0" />
        </div>
        <p className="text-xs font-semibold text-gray-400">
          {isBrand
            ? "Customer data unavailable (read failed)."
            : "Customer insights are not available for your role."}
        </p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-6 space-y-4 animate-pulse">
        <div className="h-5 w-40 bg-gray-100 dark:bg-gray-800 rounded" />
        <div className="h-24 bg-gray-50 dark:bg-gray-900 rounded-xl" />
      </div>
    );
  }

  if (isError || !analytics) {
    return (
      <div className="rounded-[20px] border border-red-100 dark:border-red-950/20 bg-red-50/10 dark:bg-red-950/5 p-6 space-y-3">
        <div className="flex justify-between items-center">
          <span className="font-bold text-sm text-gray-900 dark:text-white uppercase font-sans">
            Customer Cohorts
          </span>
          <AlertTriangle size={18} className="text-red-500" />
        </div>
        <p className="text-xs font-semibold text-gray-400">
          Failed to load customer accounts.
        </p>
        <button
          onClick={() => refetch()}
          className="px-4 py-2 rounded-xl bg-red-50 dark:bg-red-950/15 text-red-600 dark:text-red-400 text-xs font-bold transition-all cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const customers = analytics?.customers || {
    newCustomers: 0,
    returningCustomers: 0,
    totalActive: 0,
  };
  // W12-R3-F2: a saturated directory read is a lower bound.
  const customersCapped =
    (analytics as { customersCapped?: boolean } | undefined)?.customersCapped === true;
  // F5: accounts with no recorded creation time cannot be placed in either
  // cohort, yet they are counted in `totalActive` (the percentage
  // denominator). Disclose the gap instead of letting the shares silently
  // fail to add up.
  const undatedAccounts = customers.undatedAccounts ?? 0;
  // W12-R3-F4: the denominator may fall back to 1 (never divide by zero) and
  // to the cohort sum for inconsistent legacy data, but the DISPLAYED total is
  // the real value: an empty directory is 0 accounts, not "1".
  const totalAccounts = customers.totalActive;
  const denominator =
    totalAccounts || customers.newCustomers + customers.returningCustomers || 1;
  const newPct = Math.round((customers.newCustomers / denominator) * 100);
  // W11-R3-F9: this share is account age, not repeat purchasing. The older
  // cohort is accounts recorded as created more than 7 days ago; no order
  // history is consulted.
  const olderPct = Math.round((customers.returningCustomers / denominator) * 100);

  // Calculate circular SVG progress values
  const radius = 35;
  const circumference = 2 * Math.PI * radius;
  const newOffset = circumference - (newPct / 100) * circumference;

  return (
    <div className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-6 shadow-[0_4px_20px_rgba(0,0,0,0.02)] h-full flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between pb-4 border-b border-gray-50 dark:border-gray-800/50 mb-5">
          <div>
            <h4 className="text-sm font-black text-gray-900 dark:text-white font-sans uppercase">
              Customer Cohorts
            </h4>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mt-0.5">
              Account age: created in the last 7 days vs. older accounts
            </p>
          </div>
          <Users size={16} className="text-primary dark:text-emerald-400 shrink-0" />
        </div>

        {/* Circular conversions SVG chart & Cohort stats side-by-side */}
        <div className="flex items-center justify-between gap-6 mb-6">
          <div className="relative shrink-0 flex items-center justify-center">
            <svg width="100" height="100" className="transform -rotate-90">
              {/* Background circle */}
              <circle
                cx="50"
                cy="50"
                r={radius}
                fill="none"
                stroke="var(--color-bg-secondary)"
                strokeWidth="10"
              />
              {/* New customers circle */}
              <circle
                cx="50"
                cy="50"
                r={radius}
                fill="none"
                stroke="#0E4825"
                strokeWidth="10"
                strokeDasharray={circumference}
                strokeDashoffset={newOffset}
                strokeLinecap="round"
                className="transition-all duration-1000 ease-out"
              />
            </svg>
            <div className="absolute flex flex-col items-center justify-center text-center">
              <span className="text-lg font-black font-mono text-gray-900 dark:text-white leading-none">
                {totalAccounts}
              </span>
              <span className="text-[8px] text-gray-400 font-bold uppercase tracking-wider mt-0.5">
                Total accounts
              </span>
            </div>
          </div>

          <div className="flex-1 space-y-4">
            <div className="space-y-1">
              <div className="flex justify-between items-center text-[10px] font-bold">
                <span className="text-gray-400 uppercase">New accounts (last 7d)</span>
                <span className="font-mono text-gray-800 dark:text-gray-200">
                  {customers.newCustomers} ({newPct}%)
                </span>
              </div>
              <div className="w-full h-1.5 bg-gray-50 dark:bg-gray-900 rounded-full overflow-hidden">
                <div className="h-full rounded-full bg-primary" style={{ width: `${newPct}%` }} />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between items-center text-[10px] font-bold">
                <span className="text-gray-400 uppercase">Existing accounts (&gt;7d)</span>
                <span className="font-mono text-gray-800 dark:text-gray-200">
                  {customers.returningCustomers} ({olderPct}%)
                </span>
              </div>
              <div className="w-full h-1.5 bg-gray-50 dark:bg-gray-900 rounded-full overflow-hidden">
                <div className="h-full rounded-full bg-accent" style={{ width: `${olderPct}%` }} />
              </div>
            </div>
            {storeId ? (
              <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">
                Brand-wide — no outlet filter applies to customer cohorts
              </p>
            ) : null}
            {customersCapped ? (
              <p
                role="status"
                className="text-[9px] font-bold text-amber-700 uppercase tracking-wider dark:text-amber-400"
              >
                User directory capped at 500 accounts — counts are a lower bound.
              </p>
            ) : null}
            {undatedAccounts > 0 ? (
              <p
                role="status"
                className="text-[9px] font-bold text-amber-700 uppercase tracking-wider dark:text-amber-400"
              >
                {undatedAccounts} {undatedAccounts === 1 ? "account has" : "accounts have"} no
                recorded creation time: excluded from both cohorts but included in the total.
              </p>
            ) : null}
          </div>
        </div>

        {/* Dynamic insights cards */}
        <div className="grid grid-cols-2 gap-3.5 mb-2">
          <div className="p-3 rounded-2xl border border-gray-50 dark:border-gray-900 bg-gray-50/20 dark:bg-[#1E1E1E]/20 flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-950/10">
              <UserPlus size={14} />
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-400 uppercase tracking-wider">
                Conversion rate
              </span>
              {/* The analytics summary supplies cohort counts only — no
                  visitor/session funnel denominator exists to compute a
                  conversion rate from, and the new-customer share above is
                  not one. Show an honest "not measured" rather than a
                  fabricated percentage. */}
              <span className="text-xs font-black font-mono text-gray-800 dark:text-white">
                —
              </span>
              <span className="block text-[9px] font-bold text-gray-400">
                Not measured
              </span>
            </div>
          </div>

          <div className="p-3 rounded-2xl border border-gray-50 dark:border-gray-900 bg-gray-50/20 dark:bg-[#1E1E1E]/20 flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-orange-50 text-orange-600 dark:bg-orange-950/10">
              <Heart size={14} />
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-400 uppercase tracking-wider">
                Accounts &gt; 7 days
              </span>
              <span className="text-xs font-black font-mono text-gray-800 dark:text-white">
                {olderPct}%
              </span>
              <span className="block text-[9px] font-bold text-gray-400">
                By account age
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
