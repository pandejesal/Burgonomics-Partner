/**
 * Branch callers now get 409 DELIVERY_OTP_REQUIRED when they try to complete a
 * delivery order through POST /orders/bumpStatus. Staff must be told to use the
 * delivery OTP or the courier flow — a raw code is unactionable.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bumpOrderStatus — DELIVERY_OTP_REQUIRED', () => {
  it('surfaces the staff action instead of the raw server code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'DELIVERY_OTP_REQUIRED' }),
      }))
    );

    await expect(
      partnerFunctionsApi.bumpOrderStatus({ orderId: 'ord_dl_1', status: 'delivered' })
    ).rejects.toThrow(/4-digit OTP/);
  });

  it('leaves unrelated failures with their own message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: 'STALE_ORDER_STATUS' }),
      }))
    );

    await expect(
      partnerFunctionsApi.bumpOrderStatus({ orderId: 'ord_dl_2', status: 'ready' })
    ).rejects.toThrow(/STALE_ORDER_STATUS/);
  });

  it('keeps status/code on the rethrown error and sets no self-referential cause', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'DELIVERY_OTP_REQUIRED', code: 'DELIVERY_OTP_REQUIRED' }),
      }))
    );

    const thrown = await partnerFunctionsApi
      .bumpOrderStatus({ orderId: 'ord_dl_3', status: 'delivered' })
      .then(() => null)
      .catch((err: unknown) => err);

    expect(thrown).toBeInstanceOf(Error);
    const err = thrown as Error & { status?: number; code?: string; cause?: unknown };
    // Message mapping still applies...
    expect(err.message).toMatch(/4-digit OTP/);
    // ...and the original instance's verdict fields survive for 409 handling.
    expect(err.status).toBe(409);
    expect(err.code).toBe('DELIVERY_OTP_REQUIRED');
    // `cause = error` made a cycle that cannot be serialized or walked.
    expect(err.cause).toBeUndefined();
  });
});
