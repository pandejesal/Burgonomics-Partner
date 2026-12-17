import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regression: two admin-board money/status defects in adminOrdersService.
 *
 * 1) Refunds: the board only recognised the exact top-level string
 *    `refundStatus === "refunded"`. Docs stamped with the other full-refund
 *    words the settlement/analytics writers use (`fully_refunded`,
 *    `full_refund`, `refund_completed`, any casing/whitespace, or nested
 *    `payment.refundStatus`) rendered as Completed + Paid — money the
 *    branch no longer has, shown as earned.
 * 2) Status bump: the catch rethrew `new Error(mappedMessage)`, discarding
 *    the HTTP status/code. The server's 409 STALE_ORDER_STATUS body carries
 *    a human message ("...moved to ready since the screen loaded...") whose
 *    text matches no stale/conflict keyword, so AdminOrdersPage's
 *    isStaleOrderConflict() could no longer detect the race — it toasted
 *    "order unchanged" and never refreshed, instead of the stale refresh.
 */

const partnerApi = vi.hoisted(() => ({ bumpOrderStatus: vi.fn() }));

vi.mock('@/core/config/firebase', () => ({ db: {} }));
vi.mock('@/config/firebase', () => ({ app: {}, auth: {}, db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  doc: vi.fn(),
  getDoc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  getDocs: vi.fn(),
  onSnapshot: vi.fn(),
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({ user: { id: 'u1', role: 'brand_owner', branchIds: [] } }),
    subscribe: () => () => {},
  },
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: { getState: () => ({ selectedBranchId: null }) },
}));
vi.mock('@/services/partnerFunctionsApi', () => ({ partnerFunctionsApi: partnerApi }));

import { adminOrdersService, toRichOrderForTest } from '../src/admin/services/adminOrdersService';
import { isStaleOrderConflict } from '@/utils/orderConflict';

function rawOrder(overrides: Record<string, unknown> = {}) {
  return {
    branchId: 'branch_a',
    items: [],
    total: 210,
    subtotal: 200,
    tax: 10,
    status: 'delivered',
    paymentStatus: 'completed',
    paymentMethod: 'razorpay',
    orderType: 'delivery',
    createdAt: { toMillis: () => 1762099000_000 },
    ...overrides,
  } as Record<string, any>;
}

describe('adminOrdersService — full-refund recognition', () => {
  it.each(['fully_refunded', 'full_refund', 'refund_completed', ' REFUNDED '])(
    'renders refundStatus %j as Refunded/Refunded (never Completed/Paid)',
    (refundStatus) => {
      const rich = toRichOrderForTest('ord_r', rawOrder({ refundStatus }));
      expect(rich.orderStatus).toBe('Refunded');
      expect(rich.paymentStatus).toBe('Refunded');
      expect(rich.payment.status).toBe('refunded');
    },
  );

  it('recognises a nested payment.refundStatus full refund', () => {
    const rich = toRichOrderForTest(
      'ord_r2',
      rawOrder({ payment: { refundStatus: 'refund_completed' } }),
    );
    expect(rich.orderStatus).toBe('Refunded');
    expect(rich.payment.status).toBe('refunded');
  });

  it('does NOT overreach: partially_refunded stays Completed/Paid', () => {
    const rich = toRichOrderForTest('ord_r3', rawOrder({ refundStatus: 'partially_refunded' }));
    expect(rich.orderStatus).toBe('Completed');
    expect(rich.paymentStatus).toBe('Paid');
  });

  it('carries the cumulative refunded paise so the board can clamp a partial refund', () => {
    const rich = toRichOrderForTest(
      'ord_r4',
      rawOrder({ refundStatus: 'partially_refunded', refundedTotalPaise: 20000 }),
    );
    expect(rich.refundStatus).toBe('partially_refunded');
    expect(rich.refundedTotalPaise).toBe(20000);
  });

  it('carries a nested payment.refundedTotalPaise too (webhook write shape)', () => {
    const rich = toRichOrderForTest(
      'ord_r5',
      rawOrder({
        refundStatus: 'partially_refunded',
        payment: { refundedTotalPaise: 20000, refundStatus: 'partially_refunded' },
      }),
    );
    expect(rich.refundedTotalPaise).toBe(20000);
  });

  it('invents no refund state on an order that has none', () => {
    const rich = toRichOrderForTest('ord_r6', rawOrder());
    expect(rich.refundStatus).toBeUndefined();
    expect(rich.refundedTotalPaise).toBeUndefined();
  });
});

describe('adminOrdersService.updateOrderStatus — stale 409 survives the rethrow', () => {
  beforeEach(() => {
    partnerApi.bumpOrderStatus.mockReset();
  });

  it('preserves status/code so the page detects the stale race and refreshes', async () => {
    partnerApi.bumpOrderStatus.mockRejectedValueOnce(
      Object.assign(
        new Error('Order ord_1 moved to ready since the screen loaded; refresh before acting'),
        { status: 409, code: 'STALE_ORDER_STATUS' },
      ),
    );

    const err = await adminOrdersService
      .updateOrderStatus('ord_1', 'Ready', undefined, 'Preparing')
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as any).status).toBe(409);
    expect((err as any).code).toBe('STALE_ORDER_STATUS');
    expect(isStaleOrderConflict(err)).toBe(true);
  });

  it('keeps the OTP staff instruction when the server demands the delivery OTP', async () => {
    partnerApi.bumpOrderStatus.mockRejectedValueOnce(
      Object.assign(new Error('DELIVERY_OTP_REQUIRED'), { status: 400, code: 'DELIVERY_OTP_REQUIRED' }),
    );

    await expect(adminOrdersService.updateOrderStatus('ord_2', 'Completed')).rejects.toThrow(
      /4-digit OTP/,
    );
  });
});
