/**
 * Production order-board filters.
 *
 * F11/F5 (W15): the order filter suite used to define its own copy of the
 * filter, so it could stay green while the shipped predicate changed. The
 * predicates below are the ones useOrders and OrdersPage actually run; the
 * suite imports them and a mutation in production code now fails the tests.
 */
import { orderPaymentChannel, startOfIstDay } from '@/utils/analyticsMath';
import { orderDocTimeMs } from '@/utils/orderContract';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type BoardDateRange = 'today' | 'week' | 'month' | 'all' | string | null | undefined;

/**
 * Lower bound (epoch ms) of the selected range, or null for "all".
 *
 * "today" is the Asia/Kolkata business day, never the device's local midnight:
 * a viewer on UTC used to include yesterday evening (IST) in "today". Week and
 * month are rolling durations, which are already timezone-independent.
 */
export function orderDateRangeStartMs(
  dateRange: BoardDateRange,
  now: Date = new Date(),
): number | null {
  if (dateRange === 'today') return startOfIstDay(now).getTime();
  if (dateRange === 'week') return now.getTime() - 7 * MS_PER_DAY;
  if (dateRange === 'month') return now.getTime() - 30 * MS_PER_DAY;
  return null;
}

/** True when the order falls inside the selected range (IST-anchored today). */
export function orderMatchesDateRange(
  order: Record<string, any>,
  dateRange: BoardDateRange,
  now: Date = new Date(),
): boolean {
  const start = orderDateRangeStartMs(dateRange, now);
  if (start === null) return true;
  return orderDocTimeMs(order) >= start;
}

export interface OrderRowFilters {
  /** Channel selection (orderType). */
  channel?: string | null;
  /** Payment stream selection: razorpay / cash / unpaid. */
  payment?: string | null;
  status?: string | null;
  searchQuery?: string | null;
}

export interface OrderRowLike {
  id?: unknown;
  shortCode?: unknown;
  orderNumber?: unknown;
  customerName?: unknown;
  customerPhone?: unknown;
  branchName?: unknown;
  orderType?: unknown;
  status?: unknown;
}

/**
 * The OrdersPage row filter (channel, payment stream, status, free-text
 * search). Moved verbatim out of the page component so it can be tested.
 */
export function filterOrderRows<T extends OrderRowLike>(
  orders: readonly T[],
  filters: OrderRowFilters,
): T[] {
  const queryText = (filters.searchQuery ?? '').toLowerCase().trim();
  return orders.filter((order) => {
    // 1. Channel filter
    if (filters.channel && filters.channel !== 'all' && order.orderType !== filters.channel) {
      return false;
    }

    // 1b. Payment stream (only the server marker proves Razorpay). Counter
    // UPI is money collected at the store, so it belongs under "Cash & counter".
    if (filters.payment && filters.payment !== 'all') {
      const stream = orderPaymentChannel(order as any);
      const matches =
        stream === filters.payment ||
        (filters.payment === 'cash' && stream === 'counterUpi');
      if (!matches) return false;
    }

    // 2. Status filter
    if (filters.status && filters.status !== 'all' && order.status !== filters.status) {
      return false;
    }

    // 3. Search query
    if (queryText) {
      const q = queryText;
      // Legacy docs may store the code as a number — String() avoids a
      // .toLowerCase() crash that would blank the whole board.
      const shortCode = String(order.shortCode || order.orderNumber || order.id || '');
      const matchesId =
        shortCode.toLowerCase().includes(q) || String(order.id || '').toLowerCase().includes(q);
      const matchesCustomer = String(order.customerName || '').toLowerCase().includes(q);
      // Phones arrive formatted (+91 98251-12345); compare digit-only forms
      // so a typed 10-digit number still finds the order.
      const queryDigits = q.replace(/\D/g, '');
      const phoneDigits = String(order.customerPhone || '').replace(/\D/g, '');
      const matchesPhone =
        queryDigits.length > 0
          ? phoneDigits.includes(queryDigits)
          : String(order.customerPhone || '').toLowerCase().includes(q);
      const matchesBranch = String(order.branchName || '').toLowerCase().includes(q);

      if (!matchesId && !matchesCustomer && !matchesPhone && !matchesBranch) {
        return false;
      }
    }

    return true;
  });
}
