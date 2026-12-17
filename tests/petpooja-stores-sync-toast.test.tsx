import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Reviewer issue 1: runSync RESOLVES with errors/degraded reports — the
 * Stores page must toast an error/warning (never "Success") and must not
 * stamp lastSyncTime/lastSuccessfulVersion for non-ok outcomes. It must
 * also render syncReport.errors in the report panel.
 */
const { getStores, getStoreStatus, runSync } = vi.hoisted(() => ({
  getStores: vi.fn(),
  getStoreStatus: vi.fn(),
  runSync: vi.fn(),
}));
const toastFns = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('@/core/integrations/petpooja', () => ({
  petpoojaGateway: { getStores, getStoreStatus, runSync },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: 'brand_owner' } }),
}));
vi.mock('sonner', () => ({ toast: toastFns }));

import { PetpoojaStoresPage } from '../src/admin/pages/petpooja/PetpoojaStoresPage';
import { JSDOM } from 'jsdom';

const storeRow = {
  id: 'storefront_1',
  partnerBranchId: 'branch_9',
  name: 'Burgonomics Surat Adajan',
  address: 'Shop 4',
  city: 'Surat',
  area: 'Adajan',
  lat: 21.1,
  lng: 72.8,
  isOpen: true,
  petpoojaRestId: 'PP-9',
};

const statusRow = {
  storeId: 'storefront_1',
  menuVersion: 'Standby',
  lastSuccessfulVersion: 'Standby',
  lastSyncTime: 'Awaiting sync',
  webhookStatus: 'standby' as const,
  circuitBreaker: 'closed' as const,
  queueState: 'idle' as const,
  retryCount: 0,
  apiCredentialsLinked: false as const,
  webhookSecretLinked: false,
  posTerminalOnline: false,
};

const baseReport = {
  currentVersion: 'live-2026-12-16',
  lastSuccessfulVersion: 'none',
  started: '2026-12-16T00:00:00.000Z',
  finished: '2026-12-16T00:00:01.000Z',
  duration: '1.0s',
  created: 0,
  updated: 0,
  deleted: 0,
  categories: 0,
  modifiers: 0,
  conflicts: 0,
  simulated: false,
};

describe('petpooja stores page sync outcome toasts (issue 1)', () => {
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
    getStores.mockResolvedValue([storeRow]);
    getStoreStatus.mockResolvedValue(statusRow);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<PetpoojaStoresPage />));
  }

  async function clickByText(text: string) {
    const buttons = Array.from(container.querySelectorAll('button'));
    const target = buttons.find((b) => (b.textContent ?? '').includes(text));
    expect(target, `button containing "${text}"`).toBeTruthy();
    await act(async () => {
      target!.click();
      await new Promise((r) => setTimeout(r, 0));
    });
  }

  it('failed runSync: error toast (never Success), no Just-now stamp, errors rendered, branch id used', async () => {
    runSync.mockResolvedValue({
      ...baseReport,
      errors: 1,
      warnings: 0,
      syncState: 'failed',
      error: 'Server error 503',
      degradedReasons: ['sync_error'],
      catalogueReady: null,
    });
    await mount();
    await clickByText('Full Menu Sync');
    await clickByText('Execute Command');

    expect(runSync).toHaveBeenCalledWith('branch_9', 'full');
    const errorCalls = toastFns.error.mock.calls.map((c) => String(c[0]));
    expect(errorCalls.some((m) => m.includes('Failed:') && m.includes('did not sync'))).toBe(true);
    const successCalls = toastFns.success.mock.calls.map((c) => String(c[0]));
    expect(successCalls.some((m) => m.includes('Success:'))).toBe(false);
    const text = container.textContent ?? '';
    expect(text).toContain('Sync Errors');
    expect(text).toContain('Sync failed');
    expect(text).not.toContain('Just now');
  });

  it('degraded runSync: warning toast (never Success), no Just-now stamp', async () => {
    runSync.mockResolvedValue({
      ...baseReport,
      errors: 0,
      warnings: 1,
      syncState: 'degraded',
      degradedReasons: ['catalogue_not_ready'],
      catalogueReady: false,
      error: null,
    });
    await mount();
    await clickByText('Full Menu Sync');
    await clickByText('Execute Command');

    expect(runSync).toHaveBeenCalledWith('branch_9', 'full');
    const warningCalls = toastFns.warning.mock.calls.map((c) => String(c[0]));
    expect(warningCalls.some((m) => m.includes('Completed with warnings'))).toBe(true);
    const successCalls = toastFns.success.mock.calls.map((c) => String(c[0]));
    expect(successCalls.some((m) => m.includes('Success:'))).toBe(false);
    const text = container.textContent ?? '';
    expect(text).toContain('Sync completed with warnings');
    expect(text).toContain('catalogue_not_ready');
    expect(text).not.toContain('Just now');
  });
});
