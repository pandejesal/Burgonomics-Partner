/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const gw = vi.hoisted(() => ({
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

vi.mock('@/core/integrations/petpooja', () => ({ petpoojaGateway: gw }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: 'brand_owner' } }),
}));
vi.mock('sonner', () => ({ toast: toastFns }));

import { PetpoojaStoresPage } from '@/admin/pages/petpooja/PetpoojaStoresPage';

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

describe('PetpoojaStoresPage stock pull and gateway ping honesty', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => { root?.unmount(); });
    container.remove();
    root = null;
  });

  async function mount() {
    gw.getStores.mockResolvedValue([storeRow]);
    gw.getStoreStatus.mockResolvedValue(statusRow);
    await act(async () => { root?.render(<PetpoojaStoresPage />); });
  }

  async function clickByText(text: string) {
    const target = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes(text),
    );
    expect(target, `button containing "${text}"`).toBeTruthy();
    await act(async () => {
      target!.click();
      await new Promise((r) => setTimeout(r, 0));
    });
  }

  it('an empty stock pull is degraded, never toasted as success', async () => {
    gw.runSync.mockResolvedValue({
      ...baseReport,
      errors: 0,
      warnings: 1,
      syncState: 'degraded',
      degradedReasons: ['no_stock_items'],
      catalogueReady: true,
      error: null,
    });
    await mount();
    await clickByText('Stock & Availability');
    await clickByText('Execute Command');

    expect(gw.runSync).toHaveBeenCalledWith('branch_9', 'stock');
    const warnings = vi.mocked(toastFns.warning).mock.calls.map((c) => String(c[0]));
    expect(warnings.some((m) => m.includes('no_stock_items'))).toBe(true);
    const successes = vi.mocked(toastFns.success).mock.calls.map((c) => String(c[0]));
    expect(successes.some((m) => m.includes('Success:'))).toBe(false);

    const text = container.textContent ?? '';
    expect(text).toContain('Last Stock & Availability Pull');
    expect(text).not.toContain('Last Synchronization Report');
    expect(text).not.toContain('Just now');
  });

  it('a failed stock pull toasts an error and keeps the last sync clock unchanged', async () => {
    gw.runSync.mockResolvedValue({
      ...baseReport,
      errors: 1,
      warnings: 0,
      syncState: 'failed',
      degradedReasons: ['sync_error'],
      error: 'Server error 503',
      catalogueReady: null,
    });
    await mount();
    await clickByText('Stock & Availability');
    await clickByText('Execute Command');

    const errors = vi.mocked(toastFns.error).mock.calls.map((c) => String(c[0]));
    expect(errors.some((m) => m.includes('Failed:') && m.includes('Server error 503'))).toBe(true);
    expect(container.textContent).not.toContain('Just now');
  });

  it('a clean stock pull (real items) is the only stock outcome toasted as success', async () => {
    gw.runSync.mockResolvedValue({
      ...baseReport,
      updated: 4,
      errors: 0,
      warnings: 0,
      syncState: 'ok',
      degradedReasons: [],
      catalogueReady: true,
      lastSuccessfulVersion: 'none',
      error: null,
    });
    await mount();
    await clickByText('Stock & Availability');
    await clickByText('Execute Command');

    const successes = vi.mocked(toastFns.success).mock.calls.map((c) => String(c[0]));
    expect(successes.some((m) => m.includes('Success:') && m.includes('Stock & Availability'))).toBe(true);
    expect(container.textContent).toContain('Last Stock & Availability Pull');
    expect(container.textContent).toContain('Updated');
  });

  it('Ping Gateway is a /health reachability check, not a synchronization', async () => {
    gw.runSync.mockResolvedValue({
      ...baseReport,
      currentVersion: 'gateway-ping-2026-12-16',
      lastSuccessfulVersion: 'none',
      errors: 0,
      warnings: 0,
      syncState: 'ok',
      degradedReasons: [],
      catalogueReady: null,
      error: null,
    });
    await mount();
    await clickByText('Ping Gateway');
    await clickByText('Execute Command');

    expect(gw.runSync).toHaveBeenCalledWith('branch_9', 'status');
    const successes = vi.mocked(toastFns.success).mock.calls.map((c) => String(c[0]));
    expect(successes.some((m) => m.includes('Ping Gateway'))).toBe(true);

    const text = container.textContent ?? '';
    expect(text).toContain('Last Gateway Ping');
    expect(text).toContain('reachability check only');
    expect(text).not.toContain('Last Synchronization Report');
    // A ping must not render catalogue/stock mutation counters or move the
    // last-sync clock.
    expect(text).not.toContain('Created');
    expect(text).not.toContain('Just now');
    expect(text).toContain('Awaiting sync');
  });
});
