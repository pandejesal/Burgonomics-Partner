/**
 * Lost-update precondition contract (client side).
 *
 * `POST /orders/bumpStatus` carries `expectedStatus` — the status the operator's
 * screen was showing when they tapped. `adminOrdersService` and the KDS already
 * pinned their own translation; two hops were unpinned:
 *
 *   1. the API client itself, which is where a "helpful" refactor would strip,
 *      rename or default the field before it reaches the wire;
 *   2. `useOrder.updateStatus`, the order-detail mutation, which must forward a
 *      caller-supplied precondition verbatim and send NO key at all when the
 *      caller cannot prove what the screen showed.
 *
 * Server-side 409 enforcement is a separate lane; this file pins only what the
 * client puts on the wire.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/firebase', () => ({
  db: {},
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

const detail = vi.hoisted(() => ({
  mutations: [] as any[],
  updateDoc: vi.fn(async (_ref: unknown, _data: unknown) => undefined),
}));

vi.mock('@tanstack/react-query', () => ({
  useEffect: () => undefined,
  useQuery: () => ({ data: null, isLoading: false, error: null }),
  useQueryClient: () => ({ setQueryData: vi.fn(), invalidateQueries: vi.fn() }),
  useMutation: (options: any) => {
    detail.mutations.push(options);
    return { mutateAsync: (vars: any) => options.mutationFn(vars), isPending: false };
  },
}));

vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, path: string, id: string) => ({ path: `${path}/${id}`, id }),
  getDoc: vi.fn(async () => ({ exists: () => false })),
  onSnapshot: vi.fn(() => () => undefined),
  updateDoc: detail.updateDoc,
  Timestamp: { now: () => ({}) },
}));

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  // useOrder opens a live onSnapshot listener in an effect; there is no renderer
  // here and the listener is not what this file pins.
  useEffect: () => undefined,
}));

vi.mock('@/core/logging/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';
import { useOrder } from '@/hooks/useOrder';
import { isStaleOrderConflict } from '@/utils/orderConflict';

const realFetch = globalThis.fetch;

beforeEach(() => {
  vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://example.invalid/api');
  detail.mutations.length = 0;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
});

/** One accepted-response fetch mock that records the POST body it received. */
function recordingFetch(response: () => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return response();
  }) as typeof fetch;
  return calls;
}

describe('partnerFunctionsApi.bumpOrderStatus — expectedStatus reaches the wire', () => {
  it('posts expectedStatus verbatim, alongside orderId and status', async () => {
    const calls = recordingFetch(
      () =>
        new Response(JSON.stringify({ orderId: 'ord_1', status: { code: 'READY' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    await partnerFunctionsApi.bumpOrderStatus({
      orderId: 'ord_1',
      status: 'ready',
      expectedStatus: 'preparing',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://example.invalid/api/orders/bumpStatus');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      orderId: 'ord_1',
      status: 'ready',
      expectedStatus: 'preparing',
    });
  });

  it('sends no expectedStatus key when the caller has no precondition', async () => {
    const calls = recordingFetch(
      () => new Response(JSON.stringify({ orderId: 'ord_2', status: {} }), { status: 200 }),
    );

    await partnerFunctionsApi.bumpOrderStatus({ orderId: 'ord_2', status: 'ready' });

    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(body, 'expectedStatus')).toBe(false);
    expect(body).toEqual({ orderId: 'ord_2', status: 'ready' });
  });

  it('keeps the precondition on the wire when the server answers 409, and does not swallow it', async () => {
    const calls = recordingFetch(
      () =>
        new Response(JSON.stringify({ code: 'STALE_ORDER_STATUS', error: 'STALE_ORDER_STATUS' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    await expect(
      partnerFunctionsApi.bumpOrderStatus({
        orderId: 'ord_3',
        status: 'ready',
        expectedStatus: 'preparing',
      }),
    ).rejects.toBeInstanceOf(Error);

    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({
      expectedStatus: 'preparing',
    });
  });

  it('keeps the 409 status/code under the mapped staff message, with no self-referential cause', async () => {
    // The server's stale message carries no "stale"/"conflict" keyword, so a
    // plain Error(mappedMessage) made isStaleOrderConflict() false: the board
    // toasted "order unchanged" instead of refreshing, and the offline outbox
    // retried a permanently stale row forever. status/code carry that verdict;
    // `cause` must NOT be the error itself (a cycle nothing can serialize).
    recordingFetch(
      () =>
        new Response(
          JSON.stringify({
            code: 'STALE_ORDER_STATUS',
            error: 'Order o moved to READY since the screen loaded; refresh before acting',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    const rejection = await partnerFunctionsApi
      .bumpOrderStatus({ orderId: 'ord_4', status: 'ready', expectedStatus: 'preparing' })
      .catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as { status?: unknown }).status).toBe(409);
    expect((rejection as { code?: unknown }).code).toBe('STALE_ORDER_STATUS');
    expect((rejection as { cause?: unknown }).cause).toBeUndefined();
    expect(isStaleOrderConflict(rejection)).toBe(true);
  });
});

describe('useOrder.updateStatus — the precondition is forwarded, never invented', () => {
  const bump = () => {
    detail.mutations.length = 0;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- test harness invokes the hook directly
    useOrder('ord_1');
    // Declaration order: 0 updateStatus, 1 pushToPetpooja, 2 autoDispatchPorter.
    expect(detail.mutations).toHaveLength(3);
    return detail.mutations[0].mutationFn as (vars: any) => Promise<void>;
  };

  beforeEach(() => {
    recordingFetch(
      () => new Response(JSON.stringify({ orderId: 'ord_1', status: {} }), { status: 200 }),
    );
    detail.updateDoc.mockClear();
  });

  it('forwards the screen-visible status verbatim', async () => {
    const calls = recordingFetch(
      () => new Response(JSON.stringify({ orderId: 'ord_1', status: {} }), { status: 200 }),
    );

    await bump()({ status: 'preparing', expectedStatus: 'pending' });

    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      orderId: 'ord_1',
      status: 'preparing',
      expectedStatus: 'pending',
    });
  });

  it('never fabricates a precondition when the screen could not prove one', async () => {
    const calls = recordingFetch(
      () => new Response(JSON.stringify({ orderId: 'ord_1', status: {} }), { status: 200 }),
    );

    await bump()({ status: 'ready' });

    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(body, 'expectedStatus')).toBe(false);
  });

  it('carries the cancellation reason as well, and writes nothing directly', async () => {
    const calls = recordingFetch(
      () => new Response(JSON.stringify({ orderId: 'ord_1', status: {} }), { status: 200 }),
    );

    await bump()({ status: 'cancelled', expectedStatus: 'pending', cancellationReason: 'out of stock' });

    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      orderId: 'ord_1',
      status: 'cancelled',
      expectedStatus: 'pending',
      cancellationReason: 'out of stock',
    });
    // The status change is server-routed; the client never flips it directly.
    expect(detail.updateDoc).not.toHaveBeenCalled();
  });

  it('propagates a 409 rejection instead of reporting success', async () => {
    recordingFetch(
      () =>
        new Response(JSON.stringify({ code: 'STALE_ORDER_STATUS', error: 'STALE_ORDER_STATUS' }), {
          status: 409,
        }),
    );

    await expect(
      bump()({ status: 'ready', expectedStatus: 'preparing' }),
    ).rejects.toBeInstanceOf(Error);
  });
});
