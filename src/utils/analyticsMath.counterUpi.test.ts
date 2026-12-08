/**
 * Counter-UPI separation (8 Dec 2026). A paid walk-in is NOT cash: the till
 * collected UPI and the settlement only exists with `paymentStatus: completed`.
 * Cash orders keep their historical numbers byte-for-byte; a walk-in sentinel
 * by itself never classifies a tender.
 */
import { describe, expect, it } from 'vitest';
import {
  isCountedSaleOrder,
  orderNetEarnings,
  orderPaymentChannel,
  summarizeCountedSales,
  summarizeOrderRevenue,
  type OrderRevenueShape,
} from './analyticsMath';

const paidUpiWalkIn = (over: Partial<OrderRevenueShape> = {}): OrderRevenueShape => ({
  customerId: 'cust_walkin',
  status: 'delivered',
  total: 250,
  paymentMethod: 'upi',
  paymentStatus: 'completed',
  ...over,
});

describe('counter-UPI is a third bucket, not cash', () => {
  it('puts a completed UPI walk-in in counterUpi and NOT in cash', () => {
    const order = paidUpiWalkIn();
    expect(orderPaymentChannel(order)).toBe('counterUpi');
    expect(isCountedSaleOrder(order)).toBe(true);
    expect(orderNetEarnings(order)).toBe(250);

    const summary = summarizeOrderRevenue([order]);
    expect(summary.counterUpiOrders).toBe(1);
    expect(summary.counterUpiRevenue).toBe(250);
    expect(summary.cashOrders).toBe(0);
    expect(summary.cashRevenue).toBe(0);
    expect(summary.cashPendingOrders).toBe(0);
    expect(summary.totalRevenue).toBe(250);
  });

  it('keeps cash walk-in numbers unchanged (tagged cod or legacy untagged)', () => {
    const cod = { ...paidUpiWalkIn(), paymentMethod: 'cod' };
    const legacy = { ...paidUpiWalkIn(), paymentMethod: undefined, paymentStatus: undefined };
    expect(orderPaymentChannel(cod)).toBe('cash');
    expect(orderPaymentChannel(legacy)).toBe('cash');

    expect(summarizeOrderRevenue([cod, legacy])).toMatchObject({
      cashOrders: 2,
      cashRevenue: 500,
      cashPendingOrders: 0,
      counterUpiOrders: 0,
      counterUpiRevenue: 0,
      totalRevenue: 500,
    });
    expect(summarizeCountedSales([cod, legacy])).toMatchObject({
      revenue: 500,
      orderCount: 2,
      averageOrderValue: 250,
    });
  });

  it('never counts a pending UPI walk-in as cash or as collected money', () => {
    const pending = paidUpiWalkIn({ paymentStatus: 'pending' });
    expect(orderPaymentChannel(pending)).toBe('unpaid');
    expect(isCountedSaleOrder(pending)).toBe(false);
    expect(orderNetEarnings(pending)).toBe(0);

    const summary = summarizeOrderRevenue([pending]);
    expect(summary.cashOrders).toBe(0);
    expect(summary.cashPendingOrders).toBe(0);
    expect(summary.counterUpiOrders).toBe(0);
    expect(summary.totalRevenue).toBe(0);
  });

  it('counts a zero-total completed UPI walk-in in counterUpi with 0 rupees', () => {
    const zero = paidUpiWalkIn({ total: 0 });
    expect(orderPaymentChannel(zero)).toBe('counterUpi');
    expect(orderNetEarnings(zero)).toBe(0);

    const summary = summarizeOrderRevenue([zero]);
    expect(summary.counterUpiOrders).toBe(1);
    expect(summary.counterUpiRevenue).toBe(0);
    expect(summary.cashOrders).toBe(0);
    expect(summary.totalRevenue).toBe(0);
  });

  it('never keys on the walk-in sentinel or on the upi method alone', () => {
    expect(orderPaymentChannel(paidUpiWalkIn({ customerId: 'cust_online' }))).toBe('unpaid');
    expect(orderPaymentChannel(paidUpiWalkIn({ customerId: null }))).toBe('unpaid');
    expect(orderPaymentChannel(paidUpiWalkIn({ paymentChannel: 'razorpay' }))).toBe('razorpay');
    expect(orderPaymentChannel(paidUpiWalkIn({ paymentChannel: 'cash' }))).toBe('cash');
  });
});
