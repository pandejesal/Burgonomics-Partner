/**
 * usePorterLogistics cancel in-flight guards: concurrent cancel taps issue one
 * request, rebook blocks manual cancel for the whole cancel+rebook window, and
 * 409 NOTHING_TO_CANCEL reconciles quietly without a false failure toast.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { Order } from '@/types';
import { ApiRequestError, type DispatchCancelResult } from '@/services/partnerFunctionsApi';
import { usePorterLogistics } from './usePorterLogistics';

const mocks = vi.hoisted(() => ({
  dispatchCancel: vi.fn(),
  dispatchRebook: vi.fn(),
  mutateAsyncStatus: vi.fn(),
  refetchOrders: vi.fn(),
  selectedBranchId: 'b1' as string | null,
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    orders: [
      { id: 'ord_1', status: 'out_for_delivery', orderType: 'delivery', branchId: 'b1' },
      { id: 'ord_2', status: 'out_for_delivery', orderType: 'delivery', branchId: 'b1' },
    ],
    isLoading: false,
    error: null,
    refetch: mocks.refetchOrders,
    updateOrderStatus: { mutateAsync: mocks.mutateAsyncStatus },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [] }) }));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: mocks.selectedBranchId }),
}));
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
  ApiRequestError: class ApiRequestError extends Error {
    readonly status: number;
    readonly code?: string;
    constructor(status: number, body: Record<string, any>, fallback: string) {
      super(typeof body.error === 'string' ? body.error : fallback);
      this.status = status;
      this.code = typeof body.code === 'string' ? body.code : undefined;
    }
  },
  dispatchProviderLabel: (provider: string) => provider,
  partnerFunctionsApi: {
    dispatchCancel: mocks.dispatchCancel,
    dispatchRebook: mocks.dispatchRebook,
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

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const order = { id: 'ord_1', branchId: 'b1' } as unknown as Order;

beforeEach(async () => {
  mocks.dispatchCancel.mockReset();
  mocks.dispatchRebook.mockReset();
  mocks.mutateAsyncStatus.mockReset();
  mocks.refetchOrders.mockReset();
  mocks.selectedBranchId = 'b1';
  mocks.mutateAsyncStatus.mockResolvedValue(undefined);
  mocks.refetchOrders.mockResolvedValue(undefined);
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

describe('usePorterLogistics cancelPorter concurrency and overlap guards', () => {
  it('issues only one cancel request for concurrent same-order calls and resets cancelling state', async () => {
    const pending = deferred<DispatchCancelResult>();
    mocks.dispatchCancel.mockReturnValueOnce(pending.promise);

    let first!: Promise<void>;
    let second!: Promise<void>;
    await act(async () => {
      first = hook.cancelPorter('ord_1');
      second = hook.cancelPorter('ord_1');
    });

    expect(mocks.dispatchCancel).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchCancel).toHaveBeenCalledWith({ orderId: 'ord_1', staffName: 'Test Staff' });
    expect(hook.cancellingOrderIds.ord_1).toBe(true);

    await act(async () => {
      pending.resolve({ provider: 'borzo', message: 'Borzo booking released' } as DispatchCancelResult);
      await Promise.all([first, second]);
    });

    expect(mocks.mutateAsyncStatus).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(hook.cancellingOrderIds.ord_1).toBeUndefined();

    // Completed cancel released the per-order guard for a later legitimate action.
    mocks.dispatchCancel.mockResolvedValueOnce({ provider: 'borzo', message: 'again' });
    await act(async () => {
      await hook.cancelPorter('ord_1');
    });
    expect(mocks.dispatchCancel).toHaveBeenCalledTimes(2);
  });

  it('keeps per-order guards independent so different orders can cancel concurrently', async () => {
    const first = deferred<DispatchCancelResult>();
    const second = deferred<DispatchCancelResult>();
    mocks.dispatchCancel.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    await act(async () => {
      p1 = hook.cancelPorter('ord_1');
      p2 = hook.cancelPorter('ord_2');
    });

    expect(mocks.dispatchCancel).toHaveBeenCalledTimes(2);
    expect(hook.cancellingOrderIds).toEqual({ ord_1: true, ord_2: true });

    await act(async () => {
      first.resolve({ provider: 'borzo', message: 'one' } as DispatchCancelResult);
      second.resolve({ provider: 'borzo', message: 'two' } as DispatchCancelResult);
      await Promise.all([p1, p2]);
    });
    expect(hook.cancellingOrderIds).toEqual({});
  });

  it('blocks cancelPorter while rebookPorter is in flight and allows cancel after rebook settles', async () => {
    const rebookPending = deferred<Record<string, unknown>>();
    mocks.dispatchRebook.mockReturnValueOnce(rebookPending.promise);

    let rebookPromise!: Promise<void>;
    await act(async () => {
      rebookPromise = hook.rebookPorter(order);
    });
    expect(hook.rebookingOrderIds.ord_1).toBe(true);

    await act(async () => {
      await hook.cancelPorter('ord_1');
    });
    expect(mocks.dispatchCancel).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();

    await act(async () => {
      rebookPending.resolve({ provider: 'borzo', riderName: 'Ravi' });
      await rebookPromise;
    });
    expect(hook.rebookingOrderIds.ord_1).toBeUndefined();

    mocks.dispatchCancel.mockResolvedValueOnce({ provider: 'borzo', message: 'released' });
    await act(async () => {
      await hook.cancelPorter('ord_1');
    });
    expect(mocks.dispatchCancel).toHaveBeenCalledTimes(1);
  });

  it('blocks cancelPorter across rebookOverdue cancel AND replacement booking phases', async () => {
    const overdueCancel = deferred<DispatchCancelResult>();
    const replacementBook = deferred<Record<string, unknown>>();
    let notifyRebookStarted!: () => void;
    const rebookStarted = new Promise<void>((resolve) => {
      notifyRebookStarted = resolve;
    });

    mocks.dispatchCancel.mockReturnValueOnce(overdueCancel.promise);
    mocks.dispatchRebook.mockImplementationOnce(() => {
      notifyRebookStarted();
      return replacementBook.promise;
    });

    let rebookOverduePromise!: Promise<void>;
    await act(async () => {
      rebookOverduePromise = hook.rebookOverdue(order, 'porter');
    });
    expect(mocks.dispatchCancel).toHaveBeenCalledTimes(1); // rebookOverdue's own cancel

    // While the old booking is being cancelled, a manual cancel must not race it.
    await act(async () => {
      await hook.cancelPorter('ord_1');
    });
    expect(mocks.dispatchCancel).toHaveBeenCalledTimes(1);

    // Once replacement booking starts, a manual cancel must not cancel the new rider.
    await act(async () => {
      overdueCancel.resolve({ provider: 'borzo', message: 'released' } as DispatchCancelResult);
      await rebookStarted;
    });
    expect(mocks.dispatchRebook).toHaveBeenCalledTimes(1);
    await act(async () => {
      await hook.cancelPorter('ord_1');
    });
    expect(mocks.dispatchCancel).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();

    await act(async () => {
      replacementBook.resolve({ provider: 'porter', riderName: 'New Rider' });
      await rebookOverduePromise;
    });
    expect(mocks.dispatchCancel).toHaveBeenCalledTimes(1);
  });

  it('treats only 409 NOTHING_TO_CANCEL as already cancelled, refreshes quietly, and still toasts 500s', async () => {
    mocks.dispatchCancel.mockRejectedValueOnce(
      new ApiRequestError(409, { code: 'NOTHING_TO_CANCEL', error: 'No active dispatch to cancel.' }, 'fallback'),
    );
    await act(async () => {
      await hook.cancelPorter('ord_1');
    });

    expect(toast.error).not.toHaveBeenCalled();
    expect(mocks.mutateAsyncStatus).not.toHaveBeenCalled();
    expect(mocks.refetchOrders).toHaveBeenCalledTimes(1);
    expect(hook.cancellingOrderIds.ord_1).toBeUndefined();

    // A different 409 is a real refusal and must remain visible.
    mocks.dispatchCancel.mockRejectedValueOnce(
      new ApiRequestError(409, { code: 'DISPATCH_CANCEL_UNCONFIRMED', error: 'Confirm in dashboard' }, 'fallback'),
    );
    await act(async () => {
      await hook.cancelPorter('ord_1');
    });
    expect(toast.error).toHaveBeenCalledTimes(1);

    // A 500 is never swallowed as "already cancelled", and busy state still resets.
    mocks.dispatchCancel.mockRejectedValueOnce(
      new ApiRequestError(500, { code: 'INTERNAL', error: 'dispatcher crashed' }, 'fallback'),
    );
    await act(async () => {
      await hook.cancelPorter('ord_1');
    });
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenLastCalledWith('Failed to cancel courier booking', {
      description: 'dispatcher crashed',
    });
    expect(hook.cancellingOrderIds.ord_1).toBeUndefined();
  });

  it('clears cancelling state and ref guard when branch scope changes', async () => {
    const pending = deferred<DispatchCancelResult>();
    mocks.dispatchCancel.mockReturnValueOnce(pending.promise);

    let oldScopeCancel!: Promise<void>;
    await act(async () => {
      oldScopeCancel = hook.cancelPorter('ord_1');
    });
    expect(hook.cancellingOrderIds.ord_1).toBe(true);

    mocks.selectedBranchId = 'b2';
    await act(async () => root.render(<Harness />));
    expect(hook.cancellingOrderIds.ord_1).toBeUndefined();

    // The old scope's late completion must not clobber a new scope cancel either.
    const newScopePending = deferred<DispatchCancelResult>();
    mocks.dispatchCancel.mockReturnValueOnce(newScopePending.promise);
    let newScopeCancel!: Promise<void>;
    await act(async () => {
      newScopeCancel = hook.cancelPorter('ord_1');
    });
    expect(hook.cancellingOrderIds.ord_1).toBe(true);

    await act(async () => {
      pending.resolve({ provider: 'borzo', message: 'old scope done' } as DispatchCancelResult);
      await oldScopeCancel;
    });
    expect(hook.cancellingOrderIds.ord_1).toBe(true);

    await act(async () => {
      newScopePending.resolve({ provider: 'borzo', message: 'new scope done' } as DispatchCancelResult);
      await newScopeCancel;
    });
    expect(hook.cancellingOrderIds.ord_1).toBeUndefined();
  });
});
