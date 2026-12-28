import React, { useState, useMemo } from 'react';
import {
  useCustomers,
  CUSTOMER_DIRECTORY_CAP,
  CUSTOMER_DIRECTORY_CAP_NOTICE,
  customerDirectoryIsFiltered,
} from '@/hooks/useCustomers';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { exportToCsv } from '@/utils/exportCsv';
import { CustomerTable } from '@/features/customers';
import { Users, Download, Search, TrendingUp, Sparkles } from 'lucide-react';

/**
 * Customer directory (Customer 360).
 *
 * Loyalty is NOT part of the launch (owner decision 2026-11-20: "Loyalty no:
 * hide coins, tiers and points everywhere"). The "Grill Coins Issued" KPI, the
 * "Loyalty Points" CSV column, the coin-balance normalisation and the whole
 * coin-adjustment modal are gone; the server stopped minting in the same
 * change. Commercial columns (spend, orders, AOV) and the search/segment tools
 * stay, because they are what a branch actually uses.
 */
export function CustomersPage() {
  const { user } = useAuthStore();
  const { selectedCity, selectedBranchId } = useAppStore();
  // Loop 40/120: surface query failure loudly — an erroring directory must
  // never render as a confident empty list.
  const {
    data: rawCustomers = [],
    isLoading,
    isError,
    error,
    refetch,
    lifetimeDegraded = false,
  } = useCustomers();
  // KPIs and export are gated on a successful load: a failed/pending read
  // must never render confident zeroes or export an empty directory as truth.
  const directoryReady = !isLoading && !isError;
  // F9: the "newest 500" wording is only true on the unfiltered brand-wide
  // path; a filtered/outlet-scoped read caps each query before sorting.
  const directoryFiltered = customerDirectoryIsFiltered({
    role: user?.role,
    selectedCity,
    selectedBranchId,
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [segmentFilter, setSegmentFilter] = useState<string>('all');

  const customers = useMemo(() => rawCustomers, [rawCustomers]);

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return customers.filter((c) => {
      // 1. Segment filter
      if (segmentFilter !== 'all' && (c.segment || 'Regular') !== segmentFilter) {
        return false;
      }

      // 2. Instant Search by Phone Number, Name, Email, or Favorite Branch
      if (q) {
        const matchesName = (c.name || '').toLowerCase().includes(q);
        // Digits-only comparison: numbers are stored formatted ("+91 98251
        // 12345") in some records and bare in others, so a raw substring
        // search silently missed one format. Require >=3 digits so a text
        // query cannot match every phone.
        const qDigits = q.replace(/\D/g, '');
        const matchesPhone =
          qDigits.length >= 3 && (c.phone || '').replace(/\D/g, '').includes(qDigits);
        const matchesEmail = (c.email || '').toLowerCase().includes(q);
        const matchesBranch = (c.favoriteBranchName || '').toLowerCase().includes(q);

        if (!matchesName && !matchesPhone && !matchesEmail && !matchesBranch) {
          return false;
        }
      }

      return true;
    });
  }, [customers, segmentFilter, searchQuery]);

  // useCustomers recomputes each customer's lifetime from their orders under
  // the counted-sale rule, so this sum already excludes unpaid, cancelled
  // and refunded orders — it is not the stored (unmaintained) aggregate.
  const totalRevenue = customers.reduce((sum, c) => sum + (c.totalSpend || 0), 0);
  const vipCount = customers.filter((c) => c.segment === 'VIP').length;

  const handleExportCsv = () => {
    if (!directoryReady) return;
    exportToCsv('Burgonomics_Customers_CRM', filteredCustomers, [
      { header: 'Customer ID', accessor: (c) => c.id },
      { header: 'Name', accessor: (c) => c.name },
      { header: 'Phone', accessor: (c) => c.phone },
      { header: 'Email', accessor: (c) => c.email || 'N/A' },
      { header: 'Segment', accessor: (c) => c.segment || 'Regular' },
      { header: 'Total Orders', accessor: (c) => c.totalOrders || 0 },
      { header: 'Total Spend (INR)', accessor: (c) => c.totalSpend || 0 },
      {
        header: 'Average Order Value (INR)',
        accessor: (c) =>
          c.totalOrders && c.totalOrders > 0
            ? Math.round((c.totalSpend || 0) / c.totalOrders)
            : 0,
      },
      { header: 'Favorite Branch', accessor: (c) => c.favoriteBranchName || c.favoriteBranchId || 'N/A' },
      {
        header: 'Last Order Date',
        accessor: (c) => {
          const value: any = c.lastOrderDate;
          if (value && typeof value === 'object' && typeof value.toDate === 'function') {
            return value.toDate().toISOString();
          }
          if (value instanceof Date) return value.toISOString();
          return value ? String(value) : 'N/A';
        },
      },
    ]);
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-16 select-none">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
        <div>
          <h1 className="text-2xl font-black text-white tracking-wide flex items-center gap-2.5">
            <span>Customer 360 & CRM</span>
          </h1>
          <p className="text-xs text-neutral-400">
            {user?.role === 'branch_owner'
              ? 'Customer records & analytics scoped to your branch'
              : 'Customer profiles and spend history across all outlets'}
          </p>
          {/* The cap claim is a fact about LOADED data: while the directory is
              loading (or after a failed read) there is no window to describe,
              and printing "Showing the newest 500" next to a spinner or an
              error banner claimed rows that were never read. */}
          {directoryReady && (
            <p className="text-[11px] text-neutral-500">
              {directoryFiltered
                ? CUSTOMER_DIRECTORY_CAP_NOTICE
                : `Showing the newest ${CUSTOMER_DIRECTORY_CAP} customer profiles by createdAt — older profiles are not listed.`}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          disabled={!directoryReady}
          aria-disabled={!directoryReady}
          className="flex min-h-11 items-center gap-2 px-4 py-2.5 bg-[#0E4825] hover:bg-[#135d30] border border-emerald-500/40 text-emerald-300 rounded-xl font-bold text-xs transition-colors shadow-md cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Download className="w-4 h-4" />
          <span>Export CRM (.csv)</span>
        </button>
      </div>

      {directoryReady && lifetimeDegraded && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-800/60 bg-amber-950/30 p-3.5 text-xs font-semibold text-amber-200"
        >
          Order history could not be recomputed right now. Lifetime spend and order counts below fall back to stored aggregates and may include unpaid, cancelled, or refunded orders.
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="bg-[#090909] border border-neutral-800 rounded-3xl p-4 space-y-1">
          <div className="flex items-center justify-between text-neutral-400">
            <span className="text-xs font-bold uppercase">Total Profiles</span>
            <Users className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="text-2xl font-black text-white">{directoryReady ? customers.length : '—'}</p>
          <p className="text-[11px] text-neutral-500">Active dining customers</p>
        </div>

        <div className="bg-[#090909] border border-neutral-800 rounded-3xl p-4 space-y-1">
          <div className="flex items-center justify-between text-neutral-400">
            <span className="text-xs font-bold uppercase">CRM Lifetime Value</span>
            <TrendingUp className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="text-2xl font-black text-white">{directoryReady ? `₹${totalRevenue.toLocaleString('en-IN')}` : '—'}</p>
          <p className="text-[11px] text-neutral-500">
            {lifetimeDegraded ? 'Stored aggregates (recompute unavailable)' : 'Aggregated customer spend'}
          </p>
        </div>

        <div className="bg-[#090909] border border-neutral-800 rounded-3xl p-4 space-y-1">
          <div className="flex items-center justify-between text-neutral-400">
            <span className="text-xs font-bold uppercase">VIP Customers</span>
            <Sparkles className="w-4 h-4 text-amber-400" />
          </div>
          <p className="text-2xl font-black text-white">{directoryReady ? vipCount : '—'}</p>
          <p className="text-[11px] text-neutral-500">High-frequency repeat customers</p>
        </div>
      </div>

      {/* Search & Filter Bar */}
      <div className="p-4 rounded-3xl bg-neutral-900 border border-neutral-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shadow-md">
        {/* Instant Phone / Name Search */}
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search customers by phone, name, or email"
            placeholder="Search by 10-digit Phone, Name, or Email..."
            className="min-h-11 w-full pl-10 pr-4 py-2 rounded-xl bg-neutral-950 border border-neutral-700 text-white placeholder-neutral-500 text-base sm:text-xs font-medium focus:outline-none focus:border-accent-light"
          />
        </div>

        {/* Segment Filter Chips */}
        <div className="flex items-center gap-1 p-1 rounded-2xl bg-neutral-950 border border-neutral-800 overflow-x-auto">
          {['all', 'VIP', 'Regular', 'New'].map((seg) => (
            <button
              key={seg}
              type="button"
              onClick={() => setSegmentFilter(seg)}
              className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 ${
                segmentFilter === seg
                  ? 'bg-[#0E4825] text-emerald-300 shadow-xs'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              {seg === 'all' ? 'All Segments' : seg}
            </button>
          ))}
        </div>
      </div>

      {/* Loop 40/120: query failure banner with recovery — never a silent
          empty list when the directory errors (e.g. role-denied reads). */}
      {isError && (
        <div role="alert" className="p-4 rounded-3xl bg-red-950/40 border border-red-800 text-xs text-red-300 font-semibold space-y-3">
          <p>
            Couldn't load the customer directory. Check your connection and branch access, then
            reload. KPIs and export are paused until fresh data arrives.
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="min-h-11 px-4 py-2 rounded-xl bg-[#0E4825] border border-emerald-500/40 text-emerald-300 font-bold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {isLoading ? (
        <p className="text-xs text-neutral-400">Loading customer directory…</p>
      ) : (
        <CustomerTable customers={filteredCustomers} />
      )}
    </div>
  );
}

export default CustomersPage;
