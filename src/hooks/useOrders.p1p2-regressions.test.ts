import { describe, expect, it } from 'vitest';
import {
  asOrderStatusBumpError,
  isStaleStatusConflict,
  ordersBoardCompleteness,
} from './useOrders';
import {
  isCompletedPaymentStatus,
  normalizeOrderDoc,
  walkInPaymentNotice,
} from '@/utils/orderContract';

describe('bump error preservation + stale-conflict detection', () => {
  it('keeps status/code instead of collapsing to a plain Error', () => {
    const err = asOrderStatusBumpError(
      Object.assign(new Error('stale'), { status: 409, code: 'STALE_STATUS' }),
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(409);
    expect(err.code).toBe('STALE_STATUS');
    expect(isStaleStatusConflict(err)).toBe(true);
  });

  it('detects stale conflicts from a plain-Error message and rejects others', () => {
    expect(isStaleStatusConflict(new Error('STATUS_CONFLICT: expected_status mismatch'))).toBe(true);
    expect(isStaleStatusConflict({ status: 409 })).toBe(true);
    expect(isStaleStatusConflict(new Error('network down'))).toBe(false);
    expect(isStaleStatusConflict(null)).toBe(false);
  });
});

describe('counter-UPI payment status', () => {
  it('normalizes captured/completed spellings case-insensitively', () => {
    const base = { branchId: 'b1', items: [], status: 'pending' };
    expect(normalizeOrderDoc('o1', { ...base, paymentStatus: 'COMPLETED' }).paymentStatus).toBe('completed');
    expect(normalizeOrderDoc('o2', { ...base, payment: { status: 'Captured' } }).paymentStatus).toBe('completed');
    expect(normalizeOrderDoc('o3', { ...base }).paymentStatus).toBe('pending');
  });

  it('toasts payment completed for counter-UPI receipts, pending otherwise', () => {
    expect(walkInPaymentNotice({ paymentStatus: 'completed' })).toBe('Payment completed.');
    expect(walkInPaymentNotice({ paymentStatus: 'pending' })).toBe('Payment pending.');
    expect(walkInPaymentNotice(undefined)).toBe('Payment pending.');
    expect(isCompletedPaymentStatus(' paid ')).toBe(true);
  });
});

describe('needsRebook normalization', () => {
  it('carries the server flag through and omits it when absent/false', () => {
    const base = { branchId: 'b1', items: [], status: { code: 'RIDER_CANCELLED' } };
    expect(normalizeOrderDoc('o1', { ...base, needsRebook: true }).needsRebook).toBe(true);
    expect(normalizeOrderDoc('o2', { ...base, needsRebook: false }).needsRebook).toBeUndefined();
    expect(normalizeOrderDoc('o3', base).needsRebook).toBeUndefined();
  });
});

describe('board completeness flags', () => {
  it('is incomplete when capped or alias-degraded, complete only when neither', () => {
    expect(ordersBoardCompleteness({ windowCapped: false, aliasStoreDegraded: false }).complete).toBe(true);
    expect(ordersBoardCompleteness({ windowCapped: true, aliasStoreDegraded: false }))
      .toMatchObject({ complete: false, windowCapped: true });
    expect(ordersBoardCompleteness({ windowCapped: false, aliasStoreDegraded: true, aliasStoreError: 'denied' }))
      .toMatchObject({ complete: false, aliasStoreDegraded: true, aliasStoreError: 'denied' });
  });
});
