/**
 * usePorterLogistics role guard: the hook itself must fail closed for roles
 * the server /dispatch/* routes refuse, even if a caller bypasses the UI.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';

const h = vi.hoisted(() => ({
  role: 'support' as string,
}));

const api = vi.hoisted(() => ({
  dispatchQuote: vi.fn(),
  dispatchBook: vi.fn(),
  dispatchRebook: vi.fn(),
  dispatchCancel: vi.fn(),
  dispatchConfirmCancel: vi.fn(),
  savePorterManualBooking: vi.fn(),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    orders: [{ id: 'ord_1', branchId: 'b1', status: 'ready', orderType: 'delivery' }],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    updateOrderStatus: { mutateAsync: vi.fn() },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [] }) }));
vi.mock('@/stores/appStore', () => ({ useAppStore: () => ({ selectedBranchId: null }) }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({ user: { name: 'Test Staff', role: h.role } }),
}));
vi.mock('@/services/porterDelivery', () => ({ manualBranchDispatch: vi.fn() }));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/core/logging/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  ApiRequestError: class ApiRequestError extends Error {},
  dispatchProviderLabel: (provider: string) => provider,
  partnerFunctionsApi: api,
}));

import { usePorterLogistics } from './usePorterLogistics';
import { toast } from 'sonner';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const order = {
  id: 'ord_1',
  branchId: 'b1',
  orderType: 'delivery',
  status: 'ready',
  customerName: 'Asha',
  customerPhone: '9825055443',
  deliveryAddress: { full: '12 MG Road', lat: 12.9, lng: 77.6 },
  branchCoordinates: { lat: 12.91, lng: 77.61 },
} as unknown as Order;

let host: HTMLDivElement;
let root: Root;
let hook: ReturnType<typeof usePorterLogistics>;

function Harness() {
  hook = usePorterLogistics();
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('usePorterLogistics role guard', () => {
  it('fails closed for support on dispatch, cancel, rebook, confirm and manual save', async () => {
    h.role = 'support';
    await act(async () => root.render(<Harness />));

    expect(hook.canWriteDispatch).toBe(false);
    await act(async () => {
      await hook.dispatchPorter(order);
      await hook.cancelPorter(order.id);
      await hook.rebookPorter(order);
      await hook.rebookOverdue(order);
    });
    await expect(hook.savePorterManual(order.id, 'POR-1')).rejects.toThrow(/role cannot/i);
    await expect(hook.confirmDashboardCancel(order)).rejects.toThrow(/role cannot/i);

    expect(api.dispatchBook).not.toHaveBeenCalled();
    expect(api.dispatchCancel).not.toHaveBeenCalled();
    expect(api.dispatchRebook).not.toHaveBeenCalled();
    expect(api.dispatchConfirmCancel).not.toHaveBeenCalled();
    expect(api.savePorterManualBooking).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Your role cannot dispatch or cancel couriers.',
      expect.objectContaining({ description: expect.stringMatching(/branch owner/i) }),
    );
  });

  it('allows a write role (branch_staff) through the guard', async () => {
    h.role = 'branch_staff';
    api.dispatchCancel.mockResolvedValue({ provider: 'borzo', message: 'released' });
    await act(async () => root.render(<Harness />));

    expect(hook.canWriteDispatch).toBe(true);
    await act(async () => {
      await hook.cancelPorter(order.id);
    });
    expect(api.dispatchCancel).toHaveBeenCalledWith({ orderId: order.id, staffName: 'Test Staff' });
  });
});
