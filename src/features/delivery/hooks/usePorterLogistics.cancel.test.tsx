/**
 * usePorterLogistics.cancelPorter: a confirmed courier cancellation and the
 * local order-status reset are separate outcomes. When the reset is rejected
 * (409 stale, offline, rules…) the UI must say the BOOKING WAS CANCELLED and
 * the status may be stale, never "Failed to cancel courier booking", and it
 * must refresh the board instead of leaving a dispatched card with no courier.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePorterLogistics } from './usePorterLogistics';
import { toast } from 'sonner';

const mocks = vi.hoisted(() => ({
  dispatchCancel: vi.fn(),
  mutateAsyncStatus: vi.fn(),
  refetchOrders: vi.fn(),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    // The stale screen still shows the order as dispatched.
    orders: [{ id: 'ord_1', status: 'out_for_delivery', orderType: 'delivery' }],
    isLoading: false,
    error: null,
    refetch: mocks.refetchOrders,
    updateOrderStatus: { mutateAsync: mocks.mutateAsyncStatus },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [] }),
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
vi.mock('@/core/logging/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  ApiRequestError: class ApiRequestError extends Error {},
  dispatchProviderLabel: (provider: string) => provider,
  partnerFunctionsApi: { dispatchCancel: mocks.dispatchCancel },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let hook: ReturnType<typeof usePorterLogistics>;

function Harness() {
  hook = usePorterLogistics();
  return null;
}

beforeEach(async () => {
  mocks.dispatchCancel.mockReset();
  mocks.mutateAsyncStatus.mockReset();
  mocks.refetchOrders.mockReset();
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

describe('usePorterLogistics cancelPorter', () => {
  it('reports a CONFIRMED cancellation honestly when the status reset fails, and refreshes the board', async () => {
    mocks.dispatchCancel.mockResolvedValue({ provider: 'borzo', message: 'Borzo booking released' });
    mocks.mutateAsyncStatus.mockRejectedValue(new Error('409 stale status: expected ready'));

    await act(async () => {
      await hook.cancelPorter('ord_1');
    });

    expect(mocks.dispatchCancel).toHaveBeenCalledWith({ orderId: 'ord_1', staffName: 'Test Staff' });
    expect(mocks.mutateAsyncStatus).toHaveBeenCalledWith({
      orderId: 'ord_1',
      status: 'ready',
      expectedStatus: 'out_for_delivery',
    });

    // The booking IS cancelled: never claim the cancellation failed.
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    // One honest partial-success message: booking cancelled, status stale.
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringMatching(/Courier booking cancelled/),
      expect.objectContaining({
        description: expect.stringMatching(/not reset|dispatched|refresh/i),
      }),
    );
    // The server error detail is preserved for the staff member / logs.
    expect(toast.warning).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ description: expect.stringContaining('409 stale status') }),
    );
    // Board refresh is triggered instead of leaving the stale dispatched card.
    expect(mocks.refetchOrders).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing success toast on a full success (cancel + status reset)', async () => {
    mocks.dispatchCancel.mockResolvedValue({ provider: 'borzo', message: 'Borzo booking released' });
    mocks.mutateAsyncStatus.mockResolvedValue(undefined);

    await act(async () => {
      await hook.cancelPorter('ord_1');
    });

    expect(mocks.mutateAsyncStatus).toHaveBeenCalledWith({
      orderId: 'ord_1',
      status: 'ready',
      expectedStatus: 'out_for_delivery',
    });
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining('booking cancelled for order #ORD_1'),
      { description: 'Borzo booking released' },
    );
    expect(toast.warning).not.toHaveBeenCalled();
    expect(mocks.refetchOrders).not.toHaveBeenCalled();
  });

  it('still reports a real cancellation failure when dispatchCancel rejects', async () => {
    mocks.dispatchCancel.mockRejectedValue(new Error('provider unreachable'));

    await act(async () => {
      await hook.cancelPorter('ord_1');
    });

    expect(toast.error).toHaveBeenCalledWith('Failed to cancel courier booking', {
      description: 'provider unreachable',
    });
    expect(mocks.mutateAsyncStatus).not.toHaveBeenCalled();
    expect(mocks.refetchOrders).not.toHaveBeenCalled();
  });
});
