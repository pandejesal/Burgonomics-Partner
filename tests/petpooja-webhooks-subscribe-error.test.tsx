import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * subscribeWebhookLogs() throws when the gateway flag is off (P0-2). The page
 * previously swallowed that (`.catch(() => undefined)`), so a failed
 * subscription rendered the generic empty-feed copy — indistinguishable from a
 * genuinely empty feed. The copy now also states the collection has no writer.
 */
const { subscribeWebhookLogs } = vi.hoisted(() => ({
  subscribeWebhookLogs: vi.fn(),
}));

vi.mock('@/core/integrations/petpooja', () => ({
  petpoojaGateway: { subscribeWebhookLogs },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { PetpoojaWebhooksPage } from '../src/admin/pages/petpooja/PetpoojaWebhooksPage';

import { JSDOM } from 'jsdom';

describe('petpooja webhooks page subscribe error honesty', () => {
  let root: Root;
  let container: HTMLDivElement;
  const originalGlobals = new Map<string, PropertyDescriptor | undefined>();

  beforeAll(() => {
    const { window } = new JSDOM('<!doctype html><html><body></body></html>');
    const globals: Record<string, unknown> = {
      window,
      document: window.document,
      HTMLElement: window.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    container?.remove();
    vi.clearAllMocks();
  });

  afterAll(() => {
    for (const [key, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  async function mount() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<PetpoojaWebhooksPage />));
    // Flush the deferred Promise.resolve().then(subscribe) chain.
    await act(async () => undefined);
  }

  it('shows the subscription failure instead of claiming no deliveries', async () => {
    subscribeWebhookLogs.mockImplementation(() => {
      throw new Error('Petpooja gateway is disabled.');
    });

    await mount();

    const text = container.textContent ?? '';
    expect(text).toContain('Webhook deliveries could not be loaded.');
    expect(text).toContain('Petpooja gateway is disabled.');
    expect(text).not.toContain('No rows in petpooja_webhook_logs');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Petpooja gateway is disabled.',
    );
  });

  it('keeps the empty claim when the subscription succeeds with no records', async () => {
    subscribeWebhookLogs.mockImplementation((callback: (records: never[]) => void) => {
      callback([]);
      return () => undefined;
    });

    await mount();

    const text = container.textContent ?? '';
    expect(text).toContain('No rows in petpooja_webhook_logs');
    expect(text).not.toContain('Webhook deliveries could not be loaded.');
  });

  it('surfaces async onSnapshot errors even when previously loaded rows exist', async () => {
    subscribeWebhookLogs.mockImplementation(
      (
        onLogs: (records: Array<Record<string, unknown>>) => void,
        onError?: (err: Error) => void,
      ) => {
        onLogs([
          {
            id: 'wh_1',
            timestamp: '2026-12-27T10:00:00Z',
            storeName: 'Burgonomics HL Road',
            type: 'order_status',
            status: '200',
            latency: 42,
            payload: {},
          },
        ]);
        onError?.(new Error('permission-denied'));
        return () => undefined;
      },
    );

    await mount();

    const text = container.textContent ?? '';
    expect(text).toContain('BROWSER FEED FAILED — subscription error');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('permission-denied');
    expect(text).toContain('order_status');
  });
});
