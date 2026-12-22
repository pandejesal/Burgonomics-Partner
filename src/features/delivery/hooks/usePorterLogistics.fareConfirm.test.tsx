/**
 * usePorterLogistics DR7 fare confirm, rebook origin: /dispatch/rebook now
 * returns needsFareConfirm instead of auto-confirming a drifted fare. The hook
 * must surface the gate, and the confirm tap must re-enter /dispatch/book with
 * quotedFare = the approved NEW fare + confirmFare so the two-step flow can
 * finish. The normal booking-origin gate keeps the same behaviour.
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
  dispatchRebook: vi.fn(),
  dispatchCancel: vi.fn(),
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
    dispatchRebook: api.dispatchRebook,
    dispatchCancel: api.dispatchCancel,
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

const rebookGate = {
  needsFareConfirm: true,
  provider: 'borzo',
  quotedFare: 100,
  newFare: 130,
  delta: 30,
  threshold: 20,
  message: 'Fare changed since the quote (₹30.00). Confirm to book at the new fare.',
};

beforeEach(async () => {
  api.dispatchQuote.mockReset();
  api.dispatchBook.mockReset();
  api.dispatchRebook.mockReset();
  api.dispatchCancel.mockReset();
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

describe('usePorterLogistics fare confirm from rebook', () => {
  it('stores the rebook fare gate with old/new fare and threshold', async () => {
    api.dispatchRebook.mockResolvedValue(rebookGate);

    await act(async () => {
      await hook.rebookPorter(order);
    });

    expect(api.dispatchRebook).toHaveBeenCalledWith({
      orderId: 'ord_1',
      staffName: 'Test Staff',
    });
    expect(hook.fareConfirms[order.id]).toMatchObject({
      provider: 'borzo',
      quotedFare: 100,
      newFare: 130,
      delta: 30,
      threshold: 20,
    });
  });

  it('keeps a null baseline when the server recorded no previous fare', async () => {
    api.dispatchRebook.mockResolvedValue({
      ...rebookGate,
      quotedFare: undefined,
      delta: undefined,
    });

    await act(async () => {
      await hook.rebookPorter(order);
    });

    expect(hook.fareConfirms[order.id]?.quotedFare).toBeNull();
  });

  it('confirming a rebook-origin gate re-enters /dispatch/book at the approved fare and clears the gate', async () => {
    api.dispatchRebook.mockResolvedValue(rebookGate);
    api.dispatchBook.mockResolvedValue({
      provider: 'borzo',
      providerOrderId: 'BZ-2',
      riderName: 'Vikram',
    });

    await act(async () => {
      await hook.rebookPorter(order);
    });
    await act(async () => {
      await hook.confirmFareDispatch(order);
    });

    expect(api.dispatchBook).toHaveBeenCalledWith({
      orderId: 'ord_1',
      staffName: 'Test Staff',
      quotedFare: 130,
      confirmFare: true,
    });
    expect(hook.fareConfirms[order.id]).toBeUndefined();
  });

  it('keeps the normal booking-origin gate: dispatch → confirm → book at the new fare', async () => {
    api.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 55,
      expiresAt: Date.now() + 60_000,
      winner: 'borzo',
    });
    api.dispatchBook.mockResolvedValueOnce({
      needsFareConfirm: true,
      provider: 'borzo',
      quotedFare: 55,
      newFare: 80,
      delta: 25,
      threshold: 20,
    });
    api.dispatchBook.mockResolvedValueOnce({ provider: 'borzo', providerOrderId: 'BZ-3' });

    await act(async () => {
      await hook.fetchOrderQuote(order);
    });
    await act(async () => {
      await hook.dispatchPorter(order);
    });
    expect(hook.fareConfirms[order.id]?.newFare).toBe(80);

    await act(async () => {
      await hook.confirmFareDispatch(order);
    });

    expect(api.dispatchBook).toHaveBeenLastCalledWith({
      orderId: 'ord_1',
      staffName: 'Test Staff',
      quotedFare: 80,
      confirmFare: true,
    });
    expect(hook.fareConfirms[order.id]).toBeUndefined();
  });

  it('does not call the booking endpoint when there is no pending gate', async () => {
    await act(async () => {
      await hook.confirmFareDispatch(order);
    });

    expect(api.dispatchBook).not.toHaveBeenCalled();
  });

  it('carries a rebook-overdue preferred provider into the confirm tap', async () => {
    api.dispatchCancel.mockResolvedValue({ success: true });
    api.dispatchRebook.mockResolvedValue({ ...rebookGate, provider: 'porter' });
    api.dispatchBook.mockResolvedValue({ provider: 'porter', providerOrderId: 'P-9' });

    await act(async () => {
      await hook.rebookOverdue(order, 'porter');
    });

    expect(api.dispatchRebook).toHaveBeenCalledWith({
      orderId: 'ord_1',
      staffName: 'Test Staff',
      preferredProvider: 'porter',
    });
    expect(hook.fareConfirms[order.id]?.preferredProvider).toBe('porter');

    await act(async () => {
      await hook.confirmFareDispatch(order);
    });

    expect(api.dispatchBook).toHaveBeenCalledWith({
      orderId: 'ord_1',
      staffName: 'Test Staff',
      quotedFare: 130,
      confirmFare: true,
      preferredProvider: 'porter',
    });
  });

  it('does not invent a preferred provider when the rebook had none', async () => {
    api.dispatchCancel.mockResolvedValue({ success: true });
    api.dispatchRebook.mockResolvedValue(rebookGate);
    api.dispatchBook.mockResolvedValue({ provider: 'borzo', providerOrderId: 'BZ-4' });

    await act(async () => {
      await hook.rebookOverdue(order);
    });
    await act(async () => {
      await hook.confirmFareDispatch(order);
    });

    expect(api.dispatchBook).toHaveBeenCalledWith({
      orderId: 'ord_1',
      staffName: 'Test Staff',
      quotedFare: 130,
      confirmFare: true,
    });
  });

  it('clears a pending fare gate when the confirmed dispatch lands in the manual lane', async () => {
    api.dispatchRebook.mockResolvedValue(rebookGate);
    api.dispatchBook.mockResolvedValue({
      manual_action_required: true,
      instructions: 'Book in the Porter app, then paste the id.',
      pasteEndpoint: '/dispatch/porter-manual',
    });

    await act(async () => {
      await hook.rebookPorter(order);
    });
    expect(hook.fareConfirms[order.id]).toBeDefined();

    await act(async () => {
      await hook.confirmFareDispatch(order);
    });

    expect(hook.fareConfirms[order.id]).toBeUndefined();
    expect(hook.manualLanes[order.id]?.instructions).toBe(
      'Book in the Porter app, then paste the id.'
    );
  });
});
