/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { subscribeWebhookLogs } = vi.hoisted(() => ({ subscribeWebhookLogs: vi.fn() }));

vi.mock('@/core/integrations/petpooja', () => ({
  petpoojaGateway: { subscribeWebhookLogs },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { PetpoojaWebhooksPage } from '@/admin/pages/petpooja/PetpoojaWebhooksPage';
import {
  PETPOOJA_INGRESS_ROUTES,
  petpoojaIngressUrl,
} from '@/core/integrations/petpooja/endpoints';
import type { WebhookRecord } from '@/core/integrations/petpooja/types';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const record = (id: string, storeName: string): WebhookRecord => ({
  id,
  timestamp: new Date('2026-12-16T10:00:00.000Z'),
  storeName,
  storeId: 'branch_9',
  type: 'order.update',
  status: 'success',
  executionTimeMs: 12,
  payload: { id },
});

describe('PetpoojaWebhooksPage real routes and live listener state', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let emit: ((records: WebhookRecord[]) => void) | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    subscribeWebhookLogs.mockReset();
    // Pin the display to the path form so the assertions do not depend on a
    // developer's local Functions host.
    vi.stubEnv('VITE_PETPOOJA_PROXY_URL', '');
    vi.stubEnv('VITE_FUNCTIONS_API_URL', '');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', '');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => { root?.unmount(); });
    container.remove();
    root = null;
    emit = null;
    vi.unstubAllEnvs();
  });

  async function mount() {
    subscribeWebhookLogs.mockImplementation((callback: (records: WebhookRecord[]) => void) => {
      emit = callback;
      return () => undefined;
    });
    await act(async () => { root?.render(<PetpoojaWebhooksPage />); });
    await act(async () => undefined);
  }

  it('renders the deployed /api/petpooja routes, not the invented /api/webhooks spellings', async () => {
    await mount();

    const text = container.textContent ?? '';
    expect(text).toContain('/api/petpooja/menu-sync');
    expect(text).toContain('/api/petpooja/webhook');
    expect(text).toContain('/api/petpooja/stockWebhook');
    expect(text).not.toContain('/api/webhooks/petpooja');
    expect(text).not.toContain('once live merchant credentials');
    expect(text).not.toContain('STANDBY');
    // The browser feed is labelled as a subscription, never as a live delivery
    // monitor: no server writer feeds petpooja_webhook_logs.
    expect(text).toContain('Listener: BROWSER FEED SUBSCRIBED');
    expect(text).not.toContain('LISTENING');

    // W8-R3-F9: every header cell names its column scope.
    const headers = [...container.querySelectorAll('thead th')];
    expect(headers.length).toBeGreaterThan(0);
    for (const header of headers) {
      expect(header.getAttribute('scope')).toBe('col');
    }

    // W9-R3-F7: the dead "Payload" column and its permanently empty cell are
    // gone — five real columns, no sixth header, exactly five cells per row.
    expect(headers.map((header) => (header.textContent ?? '').trim())).toEqual([
      'Timestamp',
      'Merchant Node',
      'Event Topic',
      'Status',
      'Latency',
    ]);
    await act(async () => {
      emit?.([record('wh_cols', 'Burgonomics Surat Adajan')]);
    });
    const dataCells = container.querySelectorAll('tbody tr td');
    expect(dataCells.length).toBe(5);
  });

  it('derives an absolute callback URL once a Functions base is configured', () => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://api.example.test/api');
    expect(petpoojaIngressUrl(PETPOOJA_INGRESS_ROUTES.orderEvents)).toBe(
      'https://api.example.test/api/petpooja/webhook',
    );
  });

  it('selecting a row does not resubscribe the webhook listener', async () => {
    await mount();
    expect(subscribeWebhookLogs).toHaveBeenCalledTimes(1);

    const first = record('wh_1', 'Burgonomics Surat Adajan');
    const second = record('wh_2', 'Burgonomics Indiranagar');
    await act(async () => { emit?.([first, second]); });

    const rows = container.querySelectorAll('tbody tr');
    expect(rows.length).toBe(2);
    await act(async () => { (rows[1] as HTMLElement).click(); });

    expect(subscribeWebhookLogs).toHaveBeenCalledTimes(1);
    // The selected row is the second one; AnimatePresence delays swapping the
    // JSON panel in mode="wait", so assert the selection marker itself.
    const selectedRow = Array.from(container.querySelectorAll('tbody tr')).find((row) =>
      (row.textContent ?? '').includes('Indiranagar'),
    );
    expect(selectedRow?.className).toContain('border-l-2');
  });

  /**
   * W8-R3-F4 — the old mapper filled a missing server timestamp with `new
   * Date()` and a missing duration with 0, and the detail panel stamped
   * "Verified: SSL Ingress" though this console checks neither TLS nor the
   * signature. Unrecorded fields must read "not recorded".
   */
  it('renders "not recorded" for absent timestamp/duration and makes no SSL claim', async () => {
    await mount();
    await act(async () => {
      emit?.([
        {
          id: 'wh_null',
          timestamp: null,
          storeName: 'Burgonomics Indiranagar',
          storeId: 'branch_9',
          type: 'order.update',
          status: 'success',
          executionTimeMs: null,
          payload: { id: 'wh_null' },
        },
      ]);
    });

    const text = (container.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('not recorded');
    expect(text).not.toContain('Verified: SSL Ingress');
    expect(text).toContain('not verified by this console');
    expect(text).not.toContain('0ms');
  });
});
