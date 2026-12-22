/**
 * usePorterLogistics: the dispatch action must re-check quote expiry itself,
 * not trust the card's render-time check, and must force a refresh instead of
 * booking a fare the provider no longer stands behind.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';
import { usePorterLogistics } from './usePorterLogistics';
import { toast } from 'sonner';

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
  id: 'ord_1',
  branchId: 'b1',
  orderType: 'delivery',
  status: 'ready',
  paymentStatus: 'completed',
  customerName: 'Asha',
  customerPhone: '9825055443',
  deliveryAddress: { full: '12 MG Road', lat: 12.9, lng: 77.6 },
} as unknown as Order;

beforeEach(async () => {
  api.dispatchQuote.mockReset();
  api.dispatchBook.mockReset();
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

describe('usePorterLogistics dispatch quote expiry', () => {
  it('refuses to book an expired quote and refreshes it instead', async () => {
    api.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 55,
      expiresAt: Date.now() - 1_000,
      winner: 'borzo',
    });
    await act(async () => {
      await hook.fetchOrderQuote(order);
    });
    expect(hook.quotes[order.id]?.estimatedFare).toBe(55);

    await act(async () => {
      await hook.dispatchPorter(order);
    });

    expect(api.dispatchBook).not.toHaveBeenCalled();
    expect(api.dispatchQuote).toHaveBeenCalledTimes(2); // initial fetch + forced refresh
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('expired'));
  });

  it('refuses to book with NO quote at all and refreshes instead of sending quotedFare undefined', async () => {
    api.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 55,
      expiresAt: Date.now() + 60_000,
      winner: 'borzo',
    });

    // dispatchPorter BEFORE any fetchOrderQuote: no cached quote exists.
    await act(async () => {
      await hook.dispatchPorter(order);
    });

    expect(api.dispatchBook).not.toHaveBeenCalled();
    expect(api.dispatchQuote).toHaveBeenCalledTimes(1); // forced refresh
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('No live courier quote'));
  });

  it('books a live quote at its quoted fare', async () => {
    api.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 55,
      expiresAt: Date.now() + 60_000,
      winner: 'borzo',
    });
    api.dispatchBook.mockResolvedValue({
      provider: 'borzo',
      providerOrderId: 'BZ1',
      riderName: 'Vikram',
    });

    await act(async () => {
      await hook.fetchOrderQuote(order);
    });
    await act(async () => {
      await hook.dispatchPorter(order);
    });

    expect(api.dispatchBook).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'ord_1', quotedFare: 55 }),
    );
  });
});
