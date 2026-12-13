import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

import { partnerFunctionsApi } from './partnerFunctionsApi';

describe('partnerFunctionsApi.listRefunds', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://example.invalid/api');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  it('posts the branch-scoped ledger read to /refunds/list without inventing fields', async () => {
    const serverRow = {
      id: 'refund_cancel_BUR_UPI_9001',
      orderId: 'BUR_UPI_9001',
      branchId: 'br_surat',
      status: 'PENDING',
      amountPaise: 35000,
      channel: 'counter_upi',
      settlementMethod: 'counter_upi',
      gatewayStatus: '',
      reason: 'ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT',
      createdAt: '2026-08-01T10:00:00.000Z',
    };
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ refunds: [serverRow] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await partnerFunctionsApi.listRefunds({ limit: 200 });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.invalid/api/refunds/list');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ limit: 200 });
    expect(result).toEqual({ refunds: [serverRow] });
    expect(JSON.stringify(result)).not.toMatch(/paymentId|razorpayPaymentId|gatewayId/);
  });

  it('sends cursor + actionable statuses and surfaces nextCursor', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ refunds: [], nextCursor: 'refund_9001' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await partnerFunctionsApi.listRefunds({
      limit: 50,
      cursor: 'refund_9000',
      statuses: ['PENDING', 'FAILED'],
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      limit: 50,
      cursor: 'refund_9000',
      statuses: ['PENDING', 'FAILED'],
    });
    expect(result.nextCursor).toBe('refund_9001');
  });

  it('refuses an out-of-range limit or an unsupported status before any request', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(partnerFunctionsApi.listRefunds({ limit: 201 })).rejects.toThrow(TypeError);
    await expect(partnerFunctionsApi.listRefunds({ status: 'UNKNOWN' as never })).rejects.toThrow(
      TypeError,
    );
    await expect(partnerFunctionsApi.listRefunds({ statuses: ['UNKNOWN'] as never })).rejects.toThrow(
      TypeError,
    );
    await expect(partnerFunctionsApi.listRefunds({ cursor: 42 as never })).rejects.toThrow(TypeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
