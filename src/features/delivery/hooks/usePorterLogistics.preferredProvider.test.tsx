/**
 * usePorterLogistics initial dispatch (dispatchPorter) must send the quote
 * winner as preferredProvider so /dispatch/book tries the provider named on
 * the button first, and omit preferredProvider when the quote has no winner.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';
import { usePorterLogistics } from './usePorterLogistics';

const api = vi.hoisted(() => ({
  dispatchQuote: vi.fn(),
  dispatchBook: vi.fn(),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    orders: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    updateOrderStatus: { mutateAsync: vi.fn() },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [{ id: 'b1', coordinates: { lat: 12.91, lng: 77.61 } }],
  }),
}));
vi.mock('@/stores/appStore', () => ({ useAppStore: () => ({ selectedBranchId: null }) }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({ user: { name: 'Test Staff', role: 'branch_staff' } }),
}));
vi.mock('@/services/porterDelivery', () => ({ manualBranchDispatch: vi.fn() }));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  ApiRequestError: class ApiRequestError extends Error {},
  dispatchProviderLabel: (provider: string) => provider,
  partnerFunctionsApi: {
    dispatchQuote: api.dispatchQuote,
    dispatchBook: api.dispatchBook,
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let hook: ReturnType<typeof usePorterLogistics>;

function Harness() {
  hook = usePorterLogistics();
  return null;
}

const order = {
  id: 'ord_pref_1',
  branchId: 'b1',
  orderType: 'delivery',
  status: 'ready',
  paymentStatus: 'completed',
  customerName: 'Customer',
  customerPhone: '9825055443',
  deliveryAddress: { full: '12 MG Road', lat: 12.9, lng: 77.6 },
} as unknown as Order;

beforeEach(async () => {
  api.dispatchQuote.mockReset();
  api.dispatchBook.mockReset();
  api.dispatchBook.mockResolvedValue({
    provider: 'borzo',
    providerOrderId: 'BZ-PREF-1',
    riderName: 'Rider',
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe('usePorterLogistics initial book preferredProvider', () => {
  it('sends preferredProvider equal to quote.winner alongside quotedFare', async () => {
    api.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 68,
      expiresAt: Date.now() + 60_000,
      winner: 'shadowfax',
    });

    await act(async () => {
      await hook.fetchOrderQuote(order);
    });
    await act(async () => {
      await hook.dispatchPorter(order);
    });

    expect(api.dispatchBook).toHaveBeenCalledTimes(1);
    expect(api.dispatchBook).toHaveBeenCalledWith({
      orderId: 'ord_pref_1',
      staffName: 'Test Staff',
      quotedFare: 68,
      preferredProvider: 'shadowfax',
    });
  });

  it('omits preferredProvider when the quote has no winner', async () => {
    api.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 42,
      expiresAt: Date.now() + 60_000,
    });

    await act(async () => {
      await hook.fetchOrderQuote(order);
    });
    await act(async () => {
      await hook.dispatchPorter(order);
    });

    expect(api.dispatchBook).toHaveBeenCalledTimes(1);
    const arg = api.dispatchBook.mock.calls[0][0] as Record<string, unknown>;
    expect(arg).toEqual({
      orderId: 'ord_pref_1',
      staffName: 'Test Staff',
      quotedFare: 42,
    });
    expect('preferredProvider' in arg).toBe(false);
  });
});
