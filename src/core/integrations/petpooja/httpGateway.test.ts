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

import { HttpPetpoojaGateway } from './httpGateway';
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
});
