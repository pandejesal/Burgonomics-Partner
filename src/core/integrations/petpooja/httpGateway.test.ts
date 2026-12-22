import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock appConfig to return petpoojaEnabled: true so the gateway factory
// loads the live gateway instead of throwing. This must be hoisted so
// it runs before the gateway module is evaluated.
vi.mock('@/core/config/env', () => ({
  appConfig: {
    env: 'development',
    appName: 'Burgonomics Partner',
    appVersion: '1.0.0',
    api: { baseUrl: 'https://test', timeoutMs: 15000, retry: { attempts: 2, backoffMs: 500 } },
    featureFlags: { offlineMode: false, orderTracking: true, referrals: false, adminOps: true },
    analytics: { enabled: false, writeKey: '' },
    push: { enabled: true, vapidPublicKey: '' },
    integrations: {
      razorpayKeyId: '',
      paymentsApiBaseUrl: 'https://test',
      petpoojaEnabled: true,
      mapsApiKey: '',
      firebaseConfig: '',
    },
  },
  isDev: () => true,
  isProd: () => false,
}));

import {
  HttpPetpoojaGateway,
  PetpoojaOutboxFullError,
  gatewayStoreBranchId,
  toGatewayStore,
} from './httpGateway';
import { createPetpoojaGateway } from './gateway';
import { mapOrderToPetpoojaSaveOrder, PetpoojaValidationError } from './mapper';

const okFetch = (body: any = {}) =>
  (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

const failingFetch = ((_url: any, _init: any) => {
  throw new Error('proxy down');
}) as typeof fetch;

/** Fetch stub that records every request so headers can be asserted. */
const recordingFetch = (
  calls: Array<{ url: string; init: RequestInit | undefined }>,
  body: any = { success: true },
) =>
  (async (url: any, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

const headerOf = (init: RequestInit | undefined, name: string): string | null => {
  const headers = init?.headers;
  if (!headers) return null;
  return new Headers(headers as HeadersInit).get(name);
};

const createValidOrderAndStore = () => ({
  order: {
    id: 'ord_12345',
    customerName: 'Aarav Sharma',
    customerPhone: '+91 98765 43210',
    customerEmail: 'aarav@example.com',
    deliveryAddress: {
      street: '12 Brigade Road',
      formattedAddress: '12 Brigade Road, Bengaluru',
      contactName: 'Aarav Sharma',
      contactPhone: '+91 98765 43210',
    },
    items: [
      {
        id: 'item_classic_burger',
        name: 'Classic Smash Burger',
        price: 249,
        quantity: 2,
        modifiers: [
          {
            id: 'mod_cheddar',
            name: 'Aged Cheddar',
            groupName: 'Cheese',
            price: 40,
          },
        ],
      },
    ],
    pricing: {
      tax: 25,
      discount: 20,
    },
    couponCode: 'WELCOME20',
    paymentMethod: 'prepaid',
  },
  store: {
    petpoojaRestId: 'rest_bengaluru_01',
    name: 'Burgonomics Indiranagar',
    address: '100ft Road, Indiranagar, Bengaluru',
    phone: '+91 80 4123 4567',
  },
});

describe('petpooja gateway wiring', () => {
  beforeEach(() => {
    try {
      localStorage.clear();
    } catch {
      // non-DOM env — outbox storage is guarded
    }
  });

  it('returns the live gateway when petpoojaEnabled=true', () => {
    expect(createPetpoojaGateway().implementation).toBe('live');
  });

  it('live pushOrder acknowledges the real { success } response', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      // Exactly what functions/src/index.ts returns for /petpooja/pushOrder.
      fetchImpl: okFetch({ success: true }),
      outboxKey: 'test.outbox.ok',
    });
    expect(gw.implementation).toBe('live');
    const res = await gw.pushOrder('ord_12345', order, store);
    expect(res.acknowledged).toBe(true);
    // No KOT number exists on the wire, so none is reported.
    expect('kotNumber' in res).toBe(false);
    // no secrets leave the browser
    expect(res.payload.app_key).toBe('');
    expect(res.payload.app_secret).toBe('');
    expect(res.payload.res_name).toBe(store.name);
    expect(res.payload.address).toBe(store.address);
    expect(res.payload.Contact_information).toBe(store.phone);
    expect(res.payload.OrderInfo.Customer.name).toBe(order.customerName);
    expect(res.payload.OrderInfo.Customer.phone).toBe(order.customerPhone);
  });

  it('failed pushOrder is queued, visible, and replayable', async () => {
    const { order, store } = createValidOrderAndStore();
    order.id = 'ord_99999';
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.fail',
      breakerThreshold: 100,
    });
    const res = await gw.pushOrder('ord_99999', order, store);
    expect(res.acknowledged).toBe(false);

    const queues = await gw.getQueues();
    expect(queues.waitingJobsCount).toBe(1);

    // proxy recovers → replay drains the outbox
    (gw as unknown as { fetchImpl: typeof fetch }).fetchImpl = okFetch({ success: true });
    const replay = await gw.replayWebhook('any');
    expect(replay.acknowledged).toBe(true);
    expect((await gw.getQueues()).waitingJobsCount).toBe(0);
  });

  it('circuit breaker opens after the threshold and surfaces in metrics', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.breaker',
      breakerThreshold: 2,
      logWriteTimeoutMs: 50,
    });
    await gw.pushMenu('branch_x');
    await gw.pushMenu('branch_x');
    const metrics = await gw.getMetrics();
    expect(metrics.openBreakersCount).toBe(1);
    expect(metrics.simulated).toBe(false);
    const health = await gw.getHealth();
    expect(health.connected).toBe(false);
  });

  it('W11-R3-F1: the gateway status gauge is Standby after a failed health probe', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.gauge-fail',
    });
    const health = await gw.getHealth();
    expect(health.connected).toBe(false);
    const metrics = await gw.getMetrics();
    expect(metrics.prometheusText).toContain('petpooja_gateway_status 0');
    expect(metrics.prometheusText).not.toContain('petpooja_gateway_status 1');
  });

  it('W11-R3-F1: the gauge is Live only from a healthy measured probe', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({ status: 'healthy' }),
      outboxKey: 'test.outbox.gauge-ok',
    });
    // Nothing has been probed yet: Standby, never a pre-claimed Live.
    expect((await gw.getMetrics()).prometheusText).toContain('petpooja_gateway_status 0');
    expect((await gw.getHealth()).connected).toBe(true);
    expect((await gw.getMetrics()).prometheusText).toContain('petpooja_gateway_status 1');
  });

  it('a 200 with an empty body is NOT an acknowledgement — the push is queued', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({}),
      outboxKey: 'test.outbox.empty-body',
    });
    const res = await gw.pushOrder('ord_empty_body', order, store);
    expect(res.acknowledged).toBe(false);
    const queues = await gw.getQueues();
    expect(queues.waitingJobsCount).toBe(1);
    expect(queues.jobs[0].payload.orderId).toBe('ord_empty_body');
  });

  it('an explicit { success: true } is the only acknowledgement and leaves the outbox empty', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({ success: true }),
      outboxKey: 'test.outbox.proven',
    });
    const res = await gw.pushOrder('ord_proven', order, store);
    expect(res.acknowledged).toBe(true);
    expect((await gw.getQueues()).waitingJobsCount).toBe(0);
    expect(gw.implementation).toBe('live');
  });

  it('an explicit { success: false } is refused AND queued for replay', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({ success: false }),
      outboxKey: 'test.outbox.refused',
    });
    const res = await gw.pushOrder('ord_refused', order, store);
    expect(res.acknowledged).toBe(false);
    expect((await gw.getQueues()).waitingJobsCount).toBe(1);
  });

  it('replay keeps an entry whose 200 body never proves success', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.replay-undefined',
      breakerThreshold: 100,
    });
    const first = await gw.pushOrder('ord_replay', order, store);
    expect(first.acknowledged).toBe(false);
    expect((await gw.getQueues()).waitingJobsCount).toBe(1);

    // The proxy recovers but answers 200 with an empty body — that proves nothing.
    (gw as unknown as { fetchImpl: typeof fetch }).fetchImpl = okFetch({});
    const replay = await gw.replayWebhook('any');
    expect(replay.acknowledged).toBe(false);
    const queues = await gw.getQueues();
    expect(queues.waitingJobsCount).toBe(1);
    expect(queues.jobs[0].attempts).toBe(1);
  });

  it('persists the enqueue failure as the job error instead of "No error recorded" (W2-R3-F4)', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.enqueue-error',
      breakerThreshold: 100,
    });
    await gw.pushOrder('ord_enqueue_error', order, store);

    const queues = await gw.getQueues();
    expect(queues.jobs[0].errorMessage).toContain('proxy down');
    expect(queues.jobs[0].state).toBe('waiting');
    expect(queues.jobs[0].attempts).toBe(0);
    expect(queues.failedJobsCount).toBe(0);
  });

  it('bounds replay attempts at maxAttempts and reports the job failed, not "Attempt 30 of 10"', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.attempt-cap',
      breakerThreshold: 100,
    });
    await gw.pushOrder('ord_attempt_cap', order, store);

    // Replay far past the cap: the earlier code incremented unbounded.
    for (let i = 0; i < 12; i += 1) {
      const replay = await gw.replayWebhook('any');
      expect(replay.acknowledged).toBe(false);
    }

    const queues = await gw.getQueues();
    const job = queues.jobs[0];
    expect(job.attempts).toBe(job.maxAttempts);
    expect(job.maxAttempts).toBe(10);
    expect(job.state).toBe('failed');
    expect(job.errorMessage).toBeTruthy();
    expect(job.processedAt).toBeTruthy();
    expect(queues.failedJobsCount).toBe(1);
    expect(queues.waitingJobsCount).toBe(0);
  });

  it('a replayed entry that finally succeeds leaves no failed job behind', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.recover',
      breakerThreshold: 100,
    });
    await gw.pushOrder('ord_recover', order, store);
    await gw.replayWebhook('any');
    expect((await gw.getQueues()).failedJobsCount).toBe(0);

    (gw as unknown as { fetchImpl: typeof fetch }).fetchImpl = okFetch({ success: true });
    expect((await gw.replayWebhook('any')).acknowledged).toBe(true);
    const queues = await gw.getQueues();
    expect(queues.jobs).toHaveLength(0);
    expect(queues.failedJobsCount).toBe(0);
    expect(queues.waitingJobsCount).toBe(0);
  });

  it('sends the same X-Idempotency-Key on the original push and on replay', async () => {
    const { order, store } = createValidOrderAndStore();
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      // Empty body = not acknowledged, so the KOT is queued for replay.
      fetchImpl: recordingFetch(calls, {}),
      outboxKey: 'test.outbox.idempotency',
      breakerThreshold: 100,
    });
    const first = await gw.pushOrder('ord_idem', order, store);
    expect(first.acknowledged).toBe(false);
    expect(calls).toHaveLength(1);
    expect(headerOf(calls[0].init, 'X-Idempotency-Key')).toBe('kot-ord_idem');

    // Proxy recovers: the replay must repeat the same key, not mint a new one.
    (gw as unknown as { fetchImpl: typeof fetch }).fetchImpl = recordingFetch(calls, {
      success: true,
    });
    const replay = await gw.replayWebhook('any');
    expect(replay.acknowledged).toBe(true);
    expect(calls).toHaveLength(2);
    expect(headerOf(calls[1].init, 'X-Idempotency-Key')).toBe('kot-ord_idem');
    expect(headerOf(calls[1].init, 'X-Idempotency-Key')).toBe(
      headerOf(calls[0].init, 'X-Idempotency-Key'),
    );
  });

  it('refuses the 51st KOT instead of silently evicting the oldest ticket', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      // 200 with an empty body = not acknowledged, so every push queues.
      fetchImpl: okFetch({}),
      outboxKey: 'test.outbox.capacity',
      breakerThreshold: 100,
    });

    for (let i = 0; i < 50; i += 1) {
      const res = await gw.pushOrder(`ord_cap_${i}`, { ...order, id: `ord_cap_${i}` }, store);
      expect(res.acknowledged).toBe(false);
    }
    expect((await gw.getQueues()).waitingJobsCount).toBe(50);

    await expect(
      gw.pushOrder('ord_cap_51', { ...order, id: 'ord_cap_51' }, store),
    ).rejects.toThrowError(/Petpooja outbox full — oldest KOT would be dropped/);

    // Fail loud, drop nothing: all 50 are still queued, oldest included.
    const queues = await gw.getQueues();
    expect(queues.waitingJobsCount).toBe(50);
    const queuedIds = queues.jobs.map((job) => job.payload.orderId);
    expect(queuedIds).toContain('ord_cap_0');
    expect(queuedIds).toContain('ord_cap_49');
    expect(queuedIds).not.toContain('ord_cap_51');
  });

  it('surfaces a storage/quota failure instead of reporting a silent queue success', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({}),
      outboxKey: 'test.outbox.quota',
    });
    // Simulate localStorage.setItem throwing QuotaExceededError.
    (gw as unknown as { store: { get: () => null; set: () => never } }).store = {
      get: () => null,
      set: () => {
        throw new Error('QuotaExceededError: localStorage is full');
      },
    };

    await expect(gw.pushOrder('ord_quota', order, store)).rejects.toThrowError(
      /QuotaExceededError/,
    );
  });

  it('fails closed when localStorage is already full at construction time', async () => {
    const original = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError: already full at boot');
      },
      removeItem: () => undefined,
    };
    try {
      const { order, store } = createValidOrderAndStore();
      const gw = new HttpPetpoojaGateway({
        functionsBaseUrl: 'https://proxy.test/api',
        fetchImpl: okFetch({}),
        outboxKey: 'test.outbox.construction-quota',
      });
      await expect(gw.pushOrder('ord_boot_quota', order, store)).rejects.toThrowError(
        /QuotaExceededError: already full at boot/,
      );
    } finally {
      if (original === undefined) delete (globalThis as Record<string, unknown>).localStorage;
      else (globalThis as Record<string, unknown>).localStorage = original;
    }
  });

  it('clears an in-memory fallback outbox through the user-data reset registry on sign-out', async () => {
    const { runUserDataResetters } = await import(
      '@/core/session/userDataResetRegistry'
    );
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({}),
      outboxKey: 'test.outbox.memory-reset',
    });
    await gw.pushOrder('ord_memory_reset', order, store);
    expect((await gw.getQueues()).waitingJobsCount).toBe(1);
    runUserDataResetters();
    expect((await gw.getQueues()).waitingJobsCount).toBe(0);
  });

  it('getStoreStatus does not claim credentials or menu versions it never measured', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({ status: 'healthy' }),
      outboxKey: 'test.outbox.status',
    });
    const state = await gw.getStoreStatus('rest_bengaluru_01');
    expect(state.apiCredentialsLinked).toBe('unknown');
    expect(state.menuVersion).toBe('Unknown');
    expect(state.lastSuccessfulVersion).toBe('Unknown');
    expect(state.lastSyncTime).toBe('Never');
  });
});

describe('mapOrderToPetpoojaSaveOrder validation & payload mapping', () => {
  it('maps realistic complete order and store accurately without fake literals', () => {
    const { order, store } = createValidOrderAndStore();
    const payload = mapOrderToPetpoojaSaveOrder(order, store);

    expect(payload.res_name).toBe('Burgonomics Indiranagar');
    expect(payload.address).toBe('100ft Road, Indiranagar, Bengaluru');
    expect(payload.Contact_information).toBe('+91 80 4123 4567');
    expect(payload.restID).toBe('rest_bengaluru_01');

    expect(payload.OrderInfo.Customer.name).toBe('Aarav Sharma');
    expect(payload.OrderInfo.Customer.phone).toBe('+91 98765 43210');
    expect(payload.OrderInfo.Customer.email).toBe('aarav@example.com');

    expect(payload.OrderInfo.Order.orderID).toBe('ord_12345');
    expect(payload.OrderInfo.OrderItem).toHaveLength(1);
    expect(payload.OrderInfo.OrderItem[0].name).toBe('Classic Smash Burger');
    expect(payload.OrderInfo.OrderItem[0].price).toBe('249');
    expect(payload.OrderInfo.OrderItem[0].qty).toBe('2');
    expect(payload.OrderInfo.Tax[0].price).toBe('25');

    // Prove fake production literals are never emitted
    const jsonStr = JSON.stringify(payload);
    expect(jsonStr).not.toContain('Burgonomics Express');
    expect(jsonStr).not.toContain('Connaught Place, New Delhi');
    expect(jsonStr).not.toContain('+91 11 4151 8899');
    expect(jsonStr).not.toContain('Walk-in Guest');
    expect(jsonStr).not.toContain('guest@burgonomics.local');
    expect(jsonStr).not.toContain('+91 99999 00000');
    expect(jsonStr).not.toContain('Special Burger');
  });

  it('throws PetpoojaValidationError when store phone is missing and does not emit fake literal', () => {
    const { order, store } = createValidOrderAndStore();
    delete (store as any).phone;

    expect(() => mapOrderToPetpoojaSaveOrder(order, store)).toThrowError(PetpoojaValidationError);
    try {
      mapOrderToPetpoojaSaveOrder(order, store);
    } catch (err: any) {
      expect(err).toBeInstanceOf(PetpoojaValidationError);
      expect(err.missingFields).toContain('store.phone');
      expect(err.message).toContain('store.phone');
      expect(JSON.stringify(err)).not.toContain('+91 11 4151 8899');
    }
  });

  it('throws PetpoojaValidationError when customer phone is missing and does not emit fake literal', () => {
    const { order, store } = createValidOrderAndStore();
    delete (order as any).customerPhone;
    delete (order.deliveryAddress as any).contactPhone;

    expect(() => mapOrderToPetpoojaSaveOrder(order, store)).toThrowError(PetpoojaValidationError);
    try {
      mapOrderToPetpoojaSaveOrder(order, store);
    } catch (err: any) {
      expect(err).toBeInstanceOf(PetpoojaValidationError);
      expect(err.missingFields).toContain('order.customer.phone');
      expect(err.message).toContain('order.customer.phone');
      expect(JSON.stringify(err)).not.toContain('+91 99999 00000');
    }
  });

  it('throws PetpoojaValidationError when item price is missing, non-positive or invalid', () => {
    const { order, store } = createValidOrderAndStore();
    delete (order.items[0] as any).price;

    expect(() => mapOrderToPetpoojaSaveOrder(order, store)).toThrowError(PetpoojaValidationError);
    try {
      mapOrderToPetpoojaSaveOrder(order, store);
    } catch (err: any) {
      expect(err).toBeInstanceOf(PetpoojaValidationError);
      expect(err.missingFields).toContain('order.items[0].price');
      expect(err.message).toContain('order.items[0].price');
      expect(JSON.stringify(err)).not.toContain('199');
    }

    // Also negative price
    order.items[0].price = -50;
    expect(() => mapOrderToPetpoojaSaveOrder(order, store)).toThrowError(PetpoojaValidationError);
  });

  it('throws PetpoojaValidationError when order ID or items array or tax is missing', () => {
    const { order, store } = createValidOrderAndStore();
    delete (order as any).id;
    delete (order as any).pricing;

    expect(() => mapOrderToPetpoojaSaveOrder(order, store)).toThrowError(PetpoojaValidationError);
    try {
      mapOrderToPetpoojaSaveOrder(order, store);
    } catch (err: any) {
      expect(err.missingFields).toContain('order.id');
      expect(err.missingFields).toContain('order.pricing.tax');
    }
  });

  it('accepts unitPrice-shaped lines and emits the same price, not undefined', () => {
    const { order, store } = createValidOrderAndStore();
    delete (order.items[0] as any).price;
    (order.items[0] as any).unitPrice = 249;

    const payload = mapOrderToPetpoojaSaveOrder(order, store);
    expect(payload.OrderInfo.OrderItem[0].price).toBe('249');
    expect(payload.OrderInfo.OrderItem[0].price).not.toBe('undefined');
  });

  it('maps a fully specified addon verbatim', () => {
    const { order, store } = createValidOrderAndStore();
    const payload = mapOrderToPetpoojaSaveOrder(order, store);
    const addons = payload.OrderInfo.OrderItem[0].addonitem;
    expect(addons).toHaveLength(1);
    expect(addons[0].id).toBe('mod_cheddar');
    expect(addons[0].name).toBe('Aged Cheddar');
    expect(addons[0].group_name).toBe('Cheese');
    expect(addons[0].price).toBe('40');
  });

  it('rejects an addon with no name and no price instead of inventing a name and 0', () => {
    const { order, store } = createValidOrderAndStore();
    (order.items[0] as any).modifiers = [{ id: 'mod_cheddar', groupName: 'Cheese' }];

    expect(() => mapOrderToPetpoojaSaveOrder(order, store)).toThrowError(PetpoojaValidationError);
    try {
      mapOrderToPetpoojaSaveOrder(order, store);
    } catch (err: any) {
      expect(err).toBeInstanceOf(PetpoojaValidationError);
      expect(err.missingFields).toContain('order.items[0].addons[0].name');
      expect(err.missingFields).toContain('order.items[0].addons[0].price');
      expect(JSON.stringify(err)).not.toContain('Addon');
    }
  });

  it('rejects an addon with a missing id and a negative price', () => {
    const { order, store } = createValidOrderAndStore();
    (order.items[0] as any).modifiers = [{ name: 'Aged Cheddar', price: -5 }];

    let thrown: any = null;
    try {
      mapOrderToPetpoojaSaveOrder(order, store);
    } catch (err: any) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(PetpoojaValidationError);
    expect(thrown.missingFields).toContain('order.items[0].addons[0].id');
    expect(thrown.missingFields).toContain('order.items[0].addons[0].price');
  });

  it('accepts a zero-priced addon priced by unitPrice', () => {
    const { order, store } = createValidOrderAndStore();
    (order.items[0] as any).modifiers = [
      { id: 'mod_free', name: 'Free Dip', groupName: 'Dips', unitPrice: 0 },
    ];
    const payload = mapOrderToPetpoojaSaveOrder(order, store);
    expect(payload.OrderInfo.OrderItem[0].addonitem[0].price).toBe('0');
  });
});

describe('distinct storefront vs partner branch ids (reviewer issue 2)', () => {
  beforeEach(() => {
    try {
      localStorage.clear();
    } catch {
      // non-DOM env
    }
  });

  it('toGatewayStore keeps the server partnerBranchId distinct from the storefront id', () => {
    const store = toGatewayStore('storefront_1', {
      name: 'Surat Adajan',
      partnerBranchId: 'branch_9',
      restId: 'PP-9',
    });
    expect(store.id).toBe('storefront_1');
    expect(store.partnerBranchId).toBe('branch_9');
    expect(gatewayStoreBranchId(store)).toBe('branch_9');
    const legacy = toGatewayStore('storefront_legacy', { name: 'Legacy' });
    expect(legacy.partnerBranchId).toBeNull();
    expect(gatewayStoreBranchId(legacy)).toBe('storefront_legacy');
  });

  it('pushMenu sends the partnerBranchId (not the storefront id) after getStores learns the mapping', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl = (async (url: any, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, init });
      const body = u.includes('/admin/stores')
        ? {
            stores: [
              {
                id: 'storefront_1',
                name: 'Surat Adajan',
                partnerBranchId: 'branch_9',
                restId: 'PP-9',
              },
            ],
            nextCursor: null,
          }
        : { itemCount: 12, categoriesCount: 3, syncState: 'ok', catalogueReady: true };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl,
      outboxKey: 'test.outbox.distinct-ids',
      breakerThreshold: 100,
    });
    const stores = await gw.getStores();
    expect(stores[0].partnerBranchId).toBe('branch_9');
    await gw.pushMenu('storefront_1');
    const syncCall = calls.find((c) => c.url.includes('/petpooja/syncMenu'));
    expect(syncCall).toBeTruthy();
    const sent = JSON.parse(String(syncCall?.init?.body)) as { branchId?: string };
    expect(sent.branchId).toBe('branch_9');
    expect(sent.branchId).not.toBe('storefront_1');
  });
});

describe('runSync outcomes never fabricate success (reviewer issue 1)', () => {
  beforeEach(() => {
    try {
      localStorage.clear();
    } catch {
      // non-DOM env
    }
  });

  it('a failed menu push resolves errors:1 with syncState failed (not a clean report)', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.runsync-failed',
      breakerThreshold: 100,
    });
    const rep = await gw.runSync('branch_x', 'full');
    expect(rep.errors).toBe(1);
    expect(rep.syncState).toBe('failed');
    expect(rep.lastSuccessfulVersion).toBe('none');
    expect(rep.error).toContain('proxy down');
  });

  it('a degraded menu push resolves syncState degraded with warnings and no successful version', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({
        itemCount: 12,
        categoriesCount: 3,
        syncState: 'degraded',
        catalogueReady: false,
        degradedReasons: ['catalogue_not_ready'],
      }),
      outboxKey: 'test.outbox.runsync-degraded',
    });
    const rep = await gw.runSync('branch_x', 'full');
    expect(rep.syncState).toBe('degraded');
    expect(rep.errors).toBe(0);
    expect(rep.warnings).toBe(1);
    expect(rep.lastSuccessfulVersion).toBe('none');
    expect(rep.degradedReasons).toContain('catalogue_not_ready');
  });

  it('a clean menu push resolves syncState ok with errors:0', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: okFetch({
        itemCount: 12,
        categoriesCount: 3,
        syncState: 'ok',
        catalogueReady: true,
      }),
      outboxKey: 'test.outbox.runsync-ok',
    });
    const rep = await gw.runSync('branch_x', 'full');
    expect(rep.syncState).toBe('ok');
    expect(rep.errors).toBe(0);
    expect(rep.lastSuccessfulVersion).toBe('live');
  });
});

describe('stock mode pulls real stock data, never a health ping', () => {
  beforeEach(() => {
    try {
      localStorage.clear();
    } catch {
      // non-DOM env
    }
  });

  it('calls the syncMenu pull route with the branch id and never GET /health', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: any) => {
      calls.push(String(url));
      return new Response(
        JSON.stringify({
          itemCount: 6,
          categoriesCount: 2,
          syncState: 'ok',
          catalogueReady: true,
          availabilityWarning: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl,
      outboxKey: 'test.outbox.stock-real',
    });

    const rep = await gw.runSync('branch_x', 'stock');

    expect(calls).toEqual(['https://proxy.test/api/petpooja/syncMenu']);
    expect(calls.some((u) => u.includes('/health'))).toBe(false);
    expect(rep.updated).toBe(6);
    expect(rep.syncState).toBe('ok');
    expect(rep.errors).toBe(0);
    expect(rep.warnings).toBe(0);
    expect(rep.lastSuccessfulVersion).toBe('live');
  });

  it('an empty stock pull is degraded (no_stock_items), never ok', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: any) => {
      calls.push(String(url));
      return new Response(
        JSON.stringify({
          itemCount: 0,
          categoriesCount: 0,
          syncState: 'ok',
          catalogueReady: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl,
      outboxKey: 'test.outbox.stock-empty',
    });

    const rep = await gw.runSync('branch_x', 'stock');

    expect(rep.syncState).not.toBe('ok');
    expect(rep.syncState).toBe('degraded');
    expect(rep.warnings).toBe(1);
    expect(rep.degradedReasons).toContain('no_stock_items');
    expect(rep.lastSuccessfulVersion).toBe('none');
    expect(calls.some((u) => u.includes('/health'))).toBe(false);
  });

  it('a failed stock pull resolves failed with the server error text', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.stock-failed',
      breakerThreshold: 100,
    });
    const rep = await gw.runSync('branch_x', 'stock');
    expect(rep.syncState).toBe('failed');
    expect(rep.errors).toBe(1);
    expect(rep.error).toContain('proxy down');
    expect(rep.lastSuccessfulVersion).toBe('none');
  });

  it('status mode pings /health only and never claims a successful sync version', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: any) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ status: 'healthy' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl,
      outboxKey: 'test.outbox.status-ping',
    });

    const rep = await gw.runSync('branch_x', 'status');

    expect(calls).toEqual(['https://proxy.test/api/health']);
    expect(calls.some((u) => u.includes('/petpooja/syncMenu'))).toBe(false);
    expect(rep.syncState).toBe('ok');
    expect(rep.lastSuccessfulVersion).toBe('none');
    expect(rep.updated).toBe(0);
  });
});

describe('O4 — replay merges into the current outbox instead of overwriting concurrent enqueues', () => {
  beforeEach(() => {
    try {
      localStorage.clear();
    } catch {
      // non-DOM env — in-memory outbox
    }
  });

  it('keeps a KOT enqueued during an acknowledged replay', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.replay-concurrent-ack',
      breakerThreshold: 100,
    });
    const first = await gw.pushOrder('ord_before', order, store);
    expect(first.acknowledged).toBe(false);
    expect((await gw.getQueues()).waitingJobsCount).toBe(1);

    let started!: () => void;
    let release!: () => void;
    const replayStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const allowReplay = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fetchCalls = 0;
    const concurrentFetch = (async (_url: any, init?: RequestInit) => {
      fetchCalls += 1;
      const body = JSON.parse(String(init?.body)) as { orderId?: string };
      if (body.orderId === 'ord_during') {
        throw new Error('proxy down for the concurrent order');
      }
      started();
      await allowReplay;
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    (gw as unknown as { fetchImpl: typeof fetch }).fetchImpl = concurrentFetch;

    const replayPromise = gw.replayWebhook('any');
    await replayStarted;

    // A new KOT is queued while the replay POST for ord_before is in flight.
    const during = await gw.pushOrder('ord_during', { ...order, id: 'ord_during' }, store);
    expect(during.acknowledged).toBe(false);
    expect(
      (await gw.getQueues()).jobs.map((job) => job.payload.orderId).sort(),
    ).toEqual(['ord_before', 'ord_during']);

    release();
    const replay = await replayPromise;

    expect(replay).toEqual({ acknowledged: true, replayed: 1, remaining: 1 });
    const queues = await gw.getQueues();
    expect(queues.jobs.map((job) => job.payload.orderId)).toEqual(['ord_during']);
    expect(fetchCalls).toBe(2);
  });

  it('keeps a KOT enqueued during a failed replay alongside the updated failed row', async () => {
    const { order, store } = createValidOrderAndStore();
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: failingFetch,
      outboxKey: 'test.outbox.replay-concurrent-fail',
      breakerThreshold: 100,
    });
    await gw.pushOrder('ord_before', order, store);

    let started!: () => void;
    let release!: () => void;
    const replayStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const allowReplay = new Promise<void>((resolve) => {
      release = resolve;
    });
    const concurrentFetch = (async (_url: any, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { orderId?: string };
      if (body.orderId === 'ord_during') {
        throw new Error('proxy down for the concurrent order');
      }
      started();
      await allowReplay;
      throw new Error('replay network failure');
    }) as typeof fetch;
    (gw as unknown as { fetchImpl: typeof fetch }).fetchImpl = concurrentFetch;

    const replayPromise = gw.replayWebhook('any');
    await replayStarted;
    const during = await gw.pushOrder('ord_during', { ...order, id: 'ord_during' }, store);
    expect(during.acknowledged).toBe(false);

    release();
    const replay = await replayPromise;

    expect(replay.acknowledged).toBe(false);
    expect(replay.replayed).toBe(0);
    expect(replay.remaining).toBe(2);
    const queues = await gw.getQueues();
    const byOrder = new Map(queues.jobs.map((job) => [job.payload.orderId, job]));
    expect(byOrder.has('ord_before')).toBe(true);
    expect(byOrder.has('ord_during')).toBe(true);
    expect(byOrder.get('ord_before')?.attempts).toBe(1);
    expect(byOrder.get('ord_before')?.errorMessage).toContain('replay network failure');
    expect(byOrder.get('ord_during')?.attempts).toBe(0);
  });
});
