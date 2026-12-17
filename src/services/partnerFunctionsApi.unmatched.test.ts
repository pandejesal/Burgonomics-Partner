import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

import { partnerFunctionsApi, UNMATCHED_REVIEW_NOTE_MAX } from './partnerFunctionsApi';

async function captureRejection(fn: () => Promise<unknown>): Promise<Record<string, any>> {
  try {
    await fn();
  } catch (error) {
    return error as Record<string, any>;
  }
  throw new Error('expected the call to reject');
}

/**
 * GET /petpooja/unmatched + both POST .../review routes
 * (functions/src/index.ts:2204-2291, helpers in item86ingSync.ts:5060-5378).
 *
 * The queue read is a plain apiGet (auth/attestation headers, JSON-only 200);
 * each review is an ACK-only transactional write that is idempotent server-side,
 * so the default single transient replay is safe and asserted here.
 */
describe('partnerFunctionsApi Petpooja unmatched queues', () => {
  const realFetch = globalThis.fetch;

  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  beforeEach(() => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://example.invalid/api');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  it('lists the open queue by default with the server-shaped { id, data } rows', async () => {
    const serverRow = {
      id: 'upo_bgx_variation_tax_1792168825392',
      data: {
        orderId: 'ord_1',
        rawStatus: 'DELIVERED',
        status: 'needs_review',
        reason: 'no local order matched',
        history: [{ type: 'status_update' }],
      },
    };
    const fetchMock = vi.fn(async () => jsonResponse({ orders: [serverRow], stock: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await partnerFunctionsApi.listUnmatchedPetpooja();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.invalid/api/petpooja/unmatched?status=open');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(result).toEqual({ orders: [serverRow], stock: [] });
  });

  it('asks for the whole queue with status=all', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ orders: [], stock: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(partnerFunctionsApi.listUnmatchedPetpooja('all')).resolves.toEqual({
      orders: [],
      stock: [],
    });

    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.invalid/api/petpooja/unmatched?status=all');
  });

  it('refuses an unsupported filter before any request', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      partnerFunctionsApi.listUnmatchedPetpooja('reviewed' as never),
    ).rejects.toThrow(TypeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces a role refusal and a malformed success body as errors', async () => {
    const forbidden = vi.fn(async () =>
      jsonResponse({ error: 'Forbidden', code: 'ROLE_FORBIDDEN' }, 403),
    );
    globalThis.fetch = forbidden as unknown as typeof fetch;
    const refusal = await captureRejection(() => partnerFunctionsApi.listUnmatchedPetpooja());
    expect(refusal.status).toBe(403);
    expect(refusal.code).toBe('ROLE_FORBIDDEN');
    expect(refusal.message).toBe('Forbidden');

    const html = vi.fn(async () => new Response('<html>proxy</html>', { status: 200 }));
    globalThis.fetch = html as unknown as typeof fetch;
    const malformed = await captureRejection(() => partnerFunctionsApi.listUnmatchedPetpooja());
    expect(malformed.message).toMatch(/Invalid response from server/);
  });

  it('posts an order review to the encoded park id with only status+note', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        kind: 'order',
        id: 'upo_ref 1#',
        status: 'reviewed',
        reviewedBy: 'uid_1',
        reviewNote: 'checked printer',
        reviewedAt: null,
        reviewedAtMs: 1765900000000,
        alreadyReviewed: false,
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await partnerFunctionsApi.reviewUnmatchedPetpoojaOrder('upo_ref 1#', {
      status: 'reviewed',
      note: '  checked printer  ',
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://example.invalid/api/petpooja/unmatched/orders/upo_ref%201%23/review',
    );
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      status: 'reviewed',
      note: 'checked printer',
    });
    expect((init.headers as Record<string, string>)['X-Idempotency-Key']).toBeTruthy();
    expect(result).toMatchObject({ kind: 'order', status: 'reviewed', alreadyReviewed: false });
  });

  it('posts a stock review and omits an empty note', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ kind: 'stock', id: 'q_item_1', status: 'ignored', alreadyReviewed: true }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await partnerFunctionsApi.reviewUnmatchedPetpoojaStock('q_item_1', {
      status: 'ignored',
      note: '   ',
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://example.invalid/api/petpooja/unmatched/stock/q_item_1/review',
    );
    expect(JSON.parse(String(init.body))).toEqual({ status: 'ignored' });
  });

  it('sends an empty body for a plain acknowledge', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'upo_1', status: 'reviewed' }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await partnerFunctionsApi.reviewUnmatchedPetpoojaOrder('upo_1');

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it('refuses an invalid id, verdict or over-long note before any request', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(partnerFunctionsApi.reviewUnmatchedPetpoojaOrder('')).rejects.toThrow(TypeError);
    await expect(partnerFunctionsApi.reviewUnmatchedPetpoojaOrder('a/b')).rejects.toThrow(
      TypeError,
    );
    await expect(partnerFunctionsApi.reviewUnmatchedPetpoojaOrder('..')).rejects.toThrow(
      TypeError,
    );
    await expect(
      partnerFunctionsApi.reviewUnmatchedPetpoojaStock('q_1', { status: 'dismissed' as never }),
    ).rejects.toThrow(TypeError);
    await expect(
      partnerFunctionsApi.reviewUnmatchedPetpoojaOrder('upo_1', {
        note: 'x'.repeat(UNMATCHED_REVIEW_NOTE_MAX + 1),
      }),
    ).rejects.toThrow(TypeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces a missing park row as a typed 404', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { error: 'Review item not found', code: 'PETPOOJA_UNMATCHED_NOT_FOUND' },
        404,
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const missing = await captureRejection(() =>
      partnerFunctionsApi.reviewUnmatchedPetpoojaOrder('upo_missing'),
    );
    expect(missing.status).toBe(404);
    expect(missing.code).toBe('PETPOOJA_UNMATCHED_NOT_FOUND');
    expect(missing.message).toBe('Review item not found');
  });

  it('replays one transient failure safely: the idempotent review answers alreadyReviewed', async () => {
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return jsonResponse({ error: 'upstream unavailable' }, 503);
      }
      return jsonResponse({
        kind: 'order',
        id: 'upo_1',
        status: 'reviewed',
        reviewedBy: 'uid_1',
        reviewedAt: null,
        reviewedAtMs: 1765900000000,
        alreadyReviewed: true,
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await partnerFunctionsApi.reviewUnmatchedPetpoojaOrder('upo_1', {
      status: 'reviewed',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.alreadyReviewed).toBe(true);
    const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ status: 'reviewed' });
  });
});
