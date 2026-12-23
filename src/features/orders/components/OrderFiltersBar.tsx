import React from 'react';
import {
  Search,
  Bike,
  ShoppingBag,
  UtensilsCrossed,
  Plus,
  Calendar,
  X,
} from 'lucide-react';
import type { OrderStatus, OrderType } from '@/types';

export type PaymentFilter = 'all' | 'razorpay' | 'cash' | 'unpaid';

interface OrderFiltersBarProps {
  channelFilter: OrderType | 'all';
  onChannelChange: (channel: OrderType | 'all') => void;
  paymentFilter: PaymentFilter;
  onPaymentChange: (payment: PaymentFilter) => void;
  statusFilter: OrderStatus | 'all';
  onStatusChange: (status: OrderStatus | 'all') => void;
  dateRange: 'today' | 'week' | 'month' | 'all';
  onDateRangeChange: (range: 'today' | 'week' | 'month' | 'all') => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onOpenCreateModal: () => void;
  /** Rules allow walk-in create only for branch_owner/branch_staff. */
  canCreateWalkInOrder?: boolean;
  totalCount: number;
  filteredCount: number;
  className?: string;
}

const STATUS_CHIPS: Array<{ key: OrderStatus | 'all'; label: string }> = [
  { key: 'all', label: 'All Status' },
  { key: 'pending', label: 'New (Placed)' },
  // `accepted` is a real normalized status (CONFIRMED maps to it), and a
  // cross-app confirmed order matched NO chip except "All Status" before - it
  // looked absent from the board.
  { key: 'accepted', label: 'Accepted' },
  { key: 'preparing', label: 'In Kitchen' },
  { key: 'ready', label: 'Ready' },
  { key: 'out_for_delivery', label: 'Dispatched' },
  { key: 'delivered', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
];

function revealFocusedFilter(event: React.FocusEvent<HTMLDivElement>) {
  const strip = event.currentTarget;
  const control = event.target;
  if (!(control instanceof HTMLElement) || control === strip || strip.clientWidth <= 8) return;
  const viewport = strip.getBoundingClientRect();
  const target = control.getBoundingClientRect();
  const left = viewport.left + strip.clientLeft + 4;
  const right = viewport.left + strip.clientLeft + strip.clientWidth - 4;
  // Native focus can leave only a sliver of a chip inside this local scroller.
  // Reveal it without activating a filter or changing the document's scroll.
  const delta = target.width > right - left || target.left < left
    ? target.left - left
    : Math.max(0, target.right - right);
  if (delta) strip.scrollLeft += delta;
}

export function OrderFiltersBar({
  channelFilter,
  onChannelChange,
  paymentFilter,
  onPaymentChange,
  statusFilter,
  onStatusChange,
  dateRange,
  onDateRangeChange,
  searchQuery,
  onSearchChange,
  onOpenCreateModal,
  canCreateWalkInOrder = true,
  totalCount,
  className = '',
}: OrderFiltersBarProps) {
  return (
    <div className={`space-y-3.5 bg-neutral-900/90 border border-neutral-800 p-4 rounded-2xl shadow-sm ${className}`}>
      {/* Row 1: Search bar, Date Range, and + New Walk-in Order CTA */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        {/* Instant Search Bar */}
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search by Order #, Customer Name, or Phone..."
            aria-label="Search orders by order number, customer name, or phone"
            className="min-h-11 w-full pl-10 pr-12 py-2.5 rounded-xl bg-neutral-950 border border-neutral-700 text-white placeholder-neutral-500 text-xs sm:text-sm font-medium focus:outline-none focus:border-[#FF6600] transition-colors"
          />
          {searchQuery && (
            <button
              aria-label="Clear search"
              type="button"
              onClick={() => onSearchChange('')}
              className="absolute right-1 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center text-neutral-400 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5 overflow-x-auto">
          {/* Date Range Selector */}
          <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-neutral-950 border border-neutral-700 text-xs font-bold text-neutral-300">
            <Calendar className="w-3.5 h-3.5 text-neutral-400" />
            <select
              value={dateRange}
              onChange={(e) => onDateRangeChange(e.target.value as any)}
              className="min-h-11 bg-transparent text-white text-xs font-bold focus:outline-none cursor-pointer"
            >
              <option value="today" className="bg-neutral-900 text-white">Today</option>
              <option value="week" className="bg-neutral-900 text-white">This Week</option>
              <option value="month" className="bg-neutral-900 text-white">This Month</option>
              <option value="all" className="bg-neutral-900 text-white">All Time</option>
            </select>
          </div>

          {/* + New Walk-in Order Modal Trigger (branch roles only) */}
          {canCreateWalkInOrder && (
            <button
              type="button"
              onClick={onOpenCreateModal}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-white font-black text-xs uppercase tracking-wider shadow-md transition-all active:scale-[0.98] cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>+ Walk-in Order</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Channel Filter Tabs & Status Chips */}
      <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 border-t border-neutral-800/80 pt-3">
        {/* Fulfillment Channel Tabs. UX #16: these chips measured ~28px tall
            (`px-3 py-1.5 text-xs`) while the KDS had already fixed the same
            control to `min-h-11` — on a demo phone they were hard to hit and
            easy to mis-tap. Same visual weight, 44px hit area. The row also
            contains its own drag so a sideways swipe on the chips does not
            pull the page. */}
        <div
          className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-neutral-950 border border-neutral-800 max-w-full lg:flex-nowrap lg:overflow-x-auto lg:overscroll-x-contain"
          onFocusCapture={revealFocusedFilter}
        >
          <button
            type="button"
            onClick={() => onChannelChange('all')}
            className={`min-h-11 inline-flex items-center px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              channelFilter === 'all'
                ? 'bg-[#0E4825] text-emerald-300 shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            All Channels ({totalCount})
          </button>

          <button
            type="button"
            onClick={() => onChannelChange('delivery')}
            className={`min-h-11 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              channelFilter === 'delivery'
                ? 'bg-orange-600 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Bike className="w-3.5 h-3.5" />
            <span>Delivery</span>
          </button>

          <button
            type="button"
            onClick={() => onChannelChange('takeaway')}
            className={`min-h-11 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              channelFilter === 'takeaway'
                ? 'bg-emerald-700 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <ShoppingBag className="w-3.5 h-3.5" />
            <span>Takeaway</span>
          </button>

          <button
            type="button"
            onClick={() => onChannelChange('dinein')}
            className={`min-h-11 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0 ${
              channelFilter === 'dinein'
                ? 'bg-cyan-700 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <UtensilsCrossed className="w-3.5 h-3.5" />
            <span>Dine-In</span>
          </button>
        </div>

        {/* Payment stream chips: Razorpay / Cash & counter / Unpaid */}
        <div
          className="flex flex-wrap items-center gap-1.5 max-w-full pb-1 lg:flex-nowrap lg:overflow-x-auto lg:overscroll-x-contain lg:pb-0"
          onFocusCapture={revealFocusedFilter}
          role="group"
          aria-label="Filter by payment stream"
        >
          {(
            [
              { key: 'all', label: 'All Payments' },
              { key: 'razorpay', label: 'Razorpay' },
              { key: 'cash', label: 'Cash & counter' },
              { key: 'unpaid', label: 'Unpaid' },
            ] as const
          ).map((chip) => {
            const isActive = paymentFilter === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => onPaymentChange(chip.key)}
                aria-pressed={isActive}
                className={`min-h-11 inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer shrink-0 ${
                  isActive
                    ? 'bg-purple-900/60 text-purple-200 border-purple-500/60'
                    : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {/* Status Chips */}
        <div
          className="flex flex-wrap items-center gap-1.5 max-w-full pb-1 lg:flex-nowrap lg:overflow-x-auto lg:overscroll-x-contain lg:pb-0"
          onFocusCapture={revealFocusedFilter}
          role="group"
          aria-label="Filter by order status"
        >
          {STATUS_CHIPS.map((chip) => {
            const isActive = statusFilter === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => onStatusChange(chip.key)}
                aria-pressed={isActive}
                className={`min-h-11 inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer shrink-0 ${
                  isActive
                    ? 'bg-neutral-200 text-black border-white'
                    : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default OrderFiltersBar;
