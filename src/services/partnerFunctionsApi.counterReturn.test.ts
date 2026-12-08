import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

import {
  buildCounterReturnIdempotencyKey,
  partnerFunctionsApi,
} from './partnerFunctionsApi';

describe('partnerFunctionsApi.markCounterReturn (real client, mocked transport)', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://example.invalid/api');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  it('posts the entered amount with a deterministic refund-id+amount idempotency key', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          refundId: 'refund_cancel_BUR_UPI_9001',
          orderId: 'BUR_UPI_9001',
          returnedPaise: 12500,
          outstandingBeforePaise: 35000,
          outstandingPaise: 22500,
          fullyReturned: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await partnerFunctionsApi.markCounterReturn({
      refundId: 'refund_cancel_BUR_UPI_9001',
      outstandingBeforePaise: 35000,
      returnedPaise: 12500,
      note: 'cash handed at till',
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.invalid/api/refunds/markCounterReturn');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      refundId: 'refund_cancel_BUR_UPI_9001',
      expectedOutstandingPaise: 35000,
      returnedPaise: 12500,
      note: 'cash handed at till',
    });
    expect(new Headers(init.headers).get('X-Idempotency-Key')).toBe(
      await buildCounterReturnIdempotencyKey('refund_cancel_BUR_UPI_9001', 35000, 12500),
    );
    expect(result).toEqual({
      success: true,
      refundId: 'refund_cancel_BUR_UPI_9001',
      orderId: 'BUR_UPI_9001',
      returnedPaise: 12500,
      outstandingBeforePaise: 35000,
      outstandingPaise: 22500,
      fullyReturned: false,
    });
  });

  it('gives two equal-paise partial returns distinct keys, and reuses the key on a retry', async () => {
    const attempts: { key: string; body: any }[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const request = init ?? {};
      const body = JSON.parse(String(request.body));
      attempts.push({
        key: new Headers(request.headers).get('X-Idempotency-Key') ?? '',
        body,
      });
      const before = body.expectedOutstandingPaise;
      return new Response(
        JSON.stringify({
          success: true,
          refundId: body.refundId,
          orderId: 'BUR_UPI_9001',
          returnedPaise: body.returnedPaise,
          outstandingBeforePaise: before,
          outstandingPaise: before - body.returnedPaise,
          fullyReturned: before === body.returnedPaise,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const first = await partnerFunctionsApi.markCounterReturn({
      refundId: 'refund_cancel_BUR_UPI_9001',
      outstandingBeforePaise: 35000,
      returnedPaise: 12500,
      note: 'first counter handover',
    });
    const second = await partnerFunctionsApi.markCounterReturn({
      refundId: 'refund_cancel_BUR_UPI_9001',
      outstandingBeforePaise: first.outstandingPaise,
      returnedPaise: 12500,
      note: 'corrected note on second handover',
    });
    // Same attempt retried after an ambiguous network failure: same key.
    await partnerFunctionsApi.markCounterReturn({
      refundId: 'refund_cancel_BUR_UPI_9001',
      outstandingBeforePaise: first.outstandingPaise,
      returnedPaise: 12500,
      note: 'corrected note on second handover',
    });

    expect(first.outstandingPaise).toBe(22500);
    expect(second.outstandingPaise).toBe(10000);
    expect(attempts[0].key).toBe(
      await buildCounterReturnIdempotencyKey('refund_cancel_BUR_UPI_9001', 35000, 12500),
    );
    expect(attempts[1].key).toBe(
      await buildCounterReturnIdempotencyKey('refund_cancel_BUR_UPI_9001', 22500, 12500),
    );
    expect(attempts[2].key).toBe(attempts[1].key);
    expect(attempts[0].key).not.toBe(attempts[1].key);
    expect(attempts[1].body.note).toBe('corrected note on second handover');
  });

  it('distinguishes ids whose trailing numeric segments made the old joined key ambiguous', async () => {
    // Under the old `<id>_<before>_<returned>` encoding these id/balance pairs
    // differ only by where the id ends and the numbers begin.
    const first = await buildCounterReturnIdempotencyKey('refund_1', 23, 456);
    const second = await buildCounterReturnIdempotencyKey('refund', 123, 456);
    const third = await buildCounterReturnIdempotencyKey('refund_1_23', 456, 7);

    expect(first).not.toBe(second);
    expect(first).not.toBe(third);
    expect(second).not.toBe(third);
    expect(first).toMatch(/^counter_return_[0-9a-f]{64}$/);
    expect(await buildCounterReturnIdempotencyKey('refund_1', 23, 456)).toBe(first);
  });

  it('accepts a 110-character refund id with a bounded key', async () => {
    const longId = `refund_cancel_${'x'.repeat(96)}`;
    expect(longId.length).toBe(110);
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          success: true,
          refundId: longId,
          orderId: 'BUR_UPI_9001',
          returnedPaise: 100,
          outstandingBeforePaise: 200,
          outstandingPaise: 100,
          fullyReturned: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      partnerFunctionsApi.markCounterReturn({
        refundId: longId,
        outstandingBeforePaise: 200,
        returnedPaise: 100,
      }),
    ).resolves.toMatchObject({ success: true, refundId: longId });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const key = new Headers(init.headers).get('X-Idempotency-Key') ?? '';
    expect(key.length).toBeLessThanOrEqual(128);
    expect(JSON.parse(String(init.body)).refundId).toBe(longId);
  });

  it('refuses an unknown balance, invalid amounts and overlong notes before any network call', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      partnerFunctionsApi.markCounterReturn({
        refundId: 'refund_cancel_BUR_UPI_9001',
        outstandingBeforePaise: 35000,
        returnedPaise: 0,
      }),
    ).rejects.toThrow('positive whole number of paise');
    await expect(
      partnerFunctionsApi.markCounterReturn({
        refundId: 'refund_cancel_BUR_UPI_9001',
        outstandingBeforePaise: 35000,
        returnedPaise: 12.5,
      }),
    ).rejects.toThrow('positive whole number of paise');
    await expect(
      partnerFunctionsApi.markCounterReturn({
        refundId: 'refund_cancel_BUR_UPI_9001',
        outstandingBeforePaise: undefined as unknown as number,
        returnedPaise: 100,
      }),
    ).rejects.toThrow('Outstanding balance is unknown');
    await expect(
      partnerFunctionsApi.markCounterReturn({
        refundId: 'refund_cancel_BUR_UPI_9001',
        outstandingBeforePaise: 35000,
        returnedPaise: 100,
        note: 'x'.repeat(201),
      }),
    ).rejects.toThrow('at most 200 characters');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
