import { describe, it, expect } from 'vitest';
import {
  filterOrderRows,
  orderDateRangeStartMs,
  orderMatchesDateRange,
} from '../src/utils/orderBoardFilters';

/**
 * F11 (W15): this suite used to define its own `filterPosOrders` copy, so it
 * stayed green while the shipped filter drifted or broke. It now imports the
 * production helpers that useOrders and OrdersPage actually run; replacing a
 * production predicate with `() => []` fails these tests.
 *
 * F5: every fixed instant below straddles IST midnight, so the assertions hold
 * on any device timezone (and fail if local midnight sneaks back in).
 */

// 2026-10-31 01:30 IST (UTC already Oct 30 evening).
const NOW = new Date('2026-10-30T20:00:00Z');
const orderAt = (id: string, iso: string) => ({ id, createdAt: iso });

describe('order date-range window (IST business day)', () => {
  it('today starts at IST midnight: 00:15 IST is in, yesterday 23:45 IST is out', () => {
    const todayEarly = orderAt('today_0015', '2026-10-30T18:45:00Z'); // Oct 31 00:15 IST
    const yesterdayLate = orderAt('yesterday_2345', '2026-10-30T18:15:00Z'); // Oct 30 23:45 IST

    expect(orderDateRangeStartMs('today', NOW)).toBe(Date.parse('2026-10-30T18:30:00Z'));
    expect(orderMatchesDateRange(todayEarly, 'today', NOW)).toBe(true);
    expect(orderMatchesDateRange(yesterdayLate, 'today', NOW)).toBe(false);
  });

  it('week and month stay rolling windows (timezone-independent durations)', () => {
    const msAgo = (days: number) => new Date(NOW.getTime() - days * 86400000).toISOString();

    expect(orderMatchesDateRange(orderAt('six', msAgo(6)), 'week', NOW)).toBe(true);
    expect(orderMatchesDateRange(orderAt('eight', msAgo(8)), 'week', NOW)).toBe(false);
    expect(orderMatchesDateRange(orderAt('twenty_nine', msAgo(29)), 'month', NOW)).toBe(true);
    expect(orderMatchesDateRange(orderAt('thirty_one', msAgo(31)), 'month', NOW)).toBe(false);
  });

  it('all (or no range) keeps every order', () => {
    const rows = [orderAt('old', '2020-01-01T00:00:00Z'), orderAt('new', '2026-10-30T18:15:00Z')];
    expect(rows.filter((o) => orderMatchesDateRange(o, 'all', NOW))).toHaveLength(2);
    expect(rows.filter((o) => orderMatchesDateRange(o, undefined, NOW))).toHaveLength(2);
  });
});

describe('OrdersPage row filters', () => {
  const rows = [
    {
      id: 'ord_01',
      shortCode: 'BUR-101',
      customerName: 'Karan Shah',
      customerPhone: '+91 98765 00001',
      branchName: 'Surat Adajan',
      orderType: 'delivery',
      status: 'pending',
      paymentChannel: 'razorpay',
      paymentMethod: 'razorpay',
      paymentStatus: 'captured',
    },
    {
      id: 'ord_02',
      shortCode: 'BUR-102',
      customerName: 'Pooja Verma',
      customerPhone: '+91 98765 00002',
      branchName: 'Ahmedabad SG Highway',
      orderType: 'dine_in',
      status: 'preparing',
      paymentMethod: 'cod',
      paymentStatus: 'pending',
    },
    {
      id: 'ord_03',
      shortCode: 'BUR-103',
      customerName: 'Rahul Mehta',
      customerPhone: '+91 98765 00003',
      branchName: 'Surat Adajan',
      orderType: 'takeaway',
      status: 'delivered',
      // Counter UPI: paid walk-in, collected at the till (not a gateway capture).
      customerId: 'cust_walkin',
      paymentMethod: 'upi',
      paymentStatus: 'completed',
    },
    {
      id: 'ord_04',
      shortCode: 'BUR-104',
      customerName: 'Ananya Desai',
      customerPhone: '+91 98765 00004',
      branchName: 'Ahmedabad SG Highway',
      orderType: 'delivery',
      status: 'cancelled',
      paymentMethod: 'upi',
      paymentStatus: 'pending',
    },
  ];

  it('filters by channel (orderType)', () => {
    const delivery = filterOrderRows(rows, { channel: 'delivery' });
    expect(delivery.map((o) => o.id)).toEqual(['ord_01', 'ord_04']);
  });

  it('filters by payment stream and groups counter UPI under cash', () => {
    expect(filterOrderRows(rows, { payment: 'razorpay' }).map((o) => o.id)).toEqual(['ord_01']);
    expect(filterOrderRows(rows, { payment: 'cash' }).map((o) => o.id)).toEqual([
      'ord_02',
      'ord_03',
    ]);
    expect(filterOrderRows(rows, { payment: 'unpaid' }).map((o) => o.id)).toEqual(['ord_04']);
  });

  it('filters by status', () => {
    expect(filterOrderRows(rows, { status: 'delivered' }).map((o) => o.id)).toEqual(['ord_03']);
  });

  it('searches short code, id, customer name, formatted phone digits and branch', () => {
    expect(filterOrderRows(rows, { searchQuery: 'bur-102' }).map((o) => o.id)).toEqual(['ord_02']);
    expect(filterOrderRows(rows, { searchQuery: 'ord_01' }).map((o) => o.id)).toEqual(['ord_01']);
    expect(filterOrderRows(rows, { searchQuery: 'Pooja' }).map((o) => o.id)).toEqual(['ord_02']);
    expect(filterOrderRows(rows, { searchQuery: '00003' }).map((o) => o.id)).toEqual(['ord_03']);
    expect(filterOrderRows(rows, { searchQuery: 'Ahmedabad' }).map((o) => o.id)).toEqual([
      'ord_02',
      'ord_04',
    ]);
  });

  it('treats "all"/blank filters as no filter', () => {
    expect(filterOrderRows(rows, {})).toHaveLength(4);
    expect(
      filterOrderRows(rows, {
        channel: 'all',
        payment: 'all',
        status: 'all',
        searchQuery: '   ',
      }),
    ).toHaveLength(4);
  });
});
