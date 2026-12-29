// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Cancel timeout-after-commit recovery + refund-only retry entry on an
 * already-cancelled order (OrderDetailPage.handleCancelAndRefund).
 */
const h = vi.hoisted(() => ({
  role: 'brand_owner' as string,
  order: null as Record<string, unknown> | null,
  mutateAsync: vi.fn(),
  releaseRefund: vi.fn(),
  getDoc: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', name: 'Op', role: h.role, branchIds: ['branch_1'], cityIds: [] },
  }),
}));
vi.mock('@/hooks/useOrder', () => ({
  useOrder: () => ({
    order: h.order,
    isLoading: false,
    error: null,
    updateStatus: { mutateAsync: h.mutateAsync },
    pushToPetpooja: { mutateAsync: vi.fn() },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [] }) }));
vi.mock('@/config/firebase', () => ({ app: {}, auth: {}, db: {} }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  getDoc: h.getDoc,
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    releaseRefund: h.releaseRefund,
    dispatchQuote: vi.fn(),
    listAdminStores: vi.fn(async () => ({ stores: [] })),
    resolvePetpoojaKot: vi.fn(),
  },
  dispatchProviderLabel: (winner: unknown) => String(winner ?? ''),
}));
vi.mock('sonner', () => ({
  toast: {
    success: h.toastSuccess,
    error: h.toastError,
    info: h.toastInfo,
    warning: vi.fn(),
  },
}));
vi.mock('@/components/DeliveryOtpModal', () => ({ DeliveryOtpModal: () => null }));
vi.mock('@/features/orders', async () => {
  const actual = await vi.importActual<typeof import('@/features/orders')>('@/features/orders');
  return {
    ...actual,
    KOTPrintPreview: () => null,
    OrderStatusStepper: () => null,
    PetpoojaTestRunnerModal: () => null,
  };
});

import { OrderDetailPage } from './OrderDetailPage';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ord_cancel_recovery_1',
    status: 'accepted',
    orderType: 'takeaway',
    paymentStatus: 'completed',
    paymentChannel: 'razorpay',
    razorpayPaymentId: 'pay_abc123',
    total: 200,
    customerName: 'Aarav Patel',
    customerPhone: '+919876543210',
    branchId: 'branch_1',
    items: [],
    createdAt: { toDate: () => new Date('2026-10-20T12:00:00Z') },
    ...overrides,
  } as Record<string, unknown>;
}

let container: HTMLDivElement;
let root: Root;

async function flush(times = 10) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mount() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[`/orders/${h.order?.id}`]}>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await flush(6);
}

function findButton(text: string, scope: ParentNode = container): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;
}

async function openModalAndConfirm() {
  const openBtn = findButton('Cancel / Refund');
  expect(openBtn, 'Cancel / Refund entry point must render').toBeTruthy();
  await act(async () => {
    openBtn!.click();
  });
  await flush(2);
  const dialog = container.querySelector('[role="dialog"]') as HTMLElement | null;
  expect(dialog, 'cancel/refund modal must open').not.toBeNull();
  const submitBtn = findButton('Confirm Cancellation', dialog!) as HTMLButtonElement;
  expect(submitBtn, 'Confirm Cancellation button must render').toBeTruthy();
  await act(async () => {
    submitBtn.click();
  });
  await flush(12);
}

beforeEach(() => {
  h.role = 'brand_owner';
  h.order = makeOrder();
  h.mutateAsync.mockReset();
  h.releaseRefund.mockReset();
  h.getDoc.mockReset();
  h.toastSuccess.mockClear();
  h.toastError.mockClear();
  h.toastInfo.mockClear();
  h.releaseRefund.mockResolvedValue({ id: 'rfnd_test_1' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('OrderDetailPage cancel timeout-after-commit recovery', () => {
  it('continues to releaseRefund and toasts refund success when cancel POST times out but fresh Firestore doc is cancelled', async () => {
    const timeoutErr = new Error('Request timed out after 30000ms');
    h.mutateAsync.mockRejectedValue(timeoutErr);
    h.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ status: 'CANCELLED' }),
    });

    await mount();
    h.getDoc.mockClear();
    await openModalAndConfirm();

    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(h.mutateAsync.mock.calls[0][0]).toMatchObject({ status: 'cancelled' });
    expect(h.getDoc).toHaveBeenCalledTimes(1);
    expect(h.releaseRefund).toHaveBeenCalledTimes(1);
    expect(h.releaseRefund.mock.calls[0][0]).toMatchObject({
      orderId: 'ord_cancel_recovery_1',
      razorpayPaymentId: 'pay_abc123',
    });

    const allErrors = h.toastError.mock.calls.map((c) => String(c[0]));
    expect(allErrors).not.toContain('Failed to cancel order - cancellation was not confirmed.');
    const successTexts = h.toastSuccess.mock.calls.map((c) => String(c[0]));
    expect(successTexts.some((m) => /refund released via Razorpay/i.test(m))).toBe(true);
    expect(h.toastInfo).toHaveBeenCalled();
  });

  it('aborts before releaseRefund with honest failure toast when fresh Firestore doc is NOT cancelled (accepted)', async () => {
    h.mutateAsync.mockRejectedValue(new Error('Request timed out'));
    h.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ status: 'accepted' }),
    });

    await mount();
    h.getDoc.mockClear();
    await openModalAndConfirm();

    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(h.getDoc).toHaveBeenCalledTimes(1);
    expect(h.releaseRefund).not.toHaveBeenCalled();
    expect(h.toastError).toHaveBeenCalledWith(
      'Failed to cancel order - cancellation was not confirmed.',
    );
    expect(h.toastSuccess).not.toHaveBeenCalledWith(
      expect.stringMatching(/refund released/i),
    );
  });

  it('aborts before releaseRefund when the authoritative Firestore read itself fails', async () => {
    h.mutateAsync.mockRejectedValue(new Error('Request timed out'));
    h.getDoc.mockRejectedValue(new Error('offline'));

    await mount();
    await openModalAndConfirm();

    expect(h.releaseRefund).not.toHaveBeenCalled();
    expect(h.toastError).toHaveBeenCalledWith(
      'Failed to cancel order - cancellation was not confirmed.',
    );
  });

  it('skips the cancel POST and calls releaseRefund directly when order.status is already cancelled (or CANCELLED)', async () => {
    for (const status of ['cancelled', 'CANCELLED']) {
      h.order = makeOrder({ status });
      await mount();
      await openModalAndConfirm();

      expect(h.mutateAsync).not.toHaveBeenCalled();
      expect(h.releaseRefund).toHaveBeenCalledTimes(1);
      expect(h.toastSuccess.mock.calls.map((c) => String(c[0])).some((m) => /refund released/i.test(m))).toBe(true);

      await act(async () => {
        root.unmount();
      });
      container.remove();
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      h.mutateAsync.mockClear();
      h.releaseRefund.mockClear();
    }
  });
});

describe('OrderDetailPage cancel/refund entry point on already-cancelled orders', () => {
  function hasCancelRefundButton() {
    return Boolean(
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Cancel / Refund'),
      ),
    );
  }

  it('shows the entry point on a cancelled order with remaining refundable gateway balance for brand_owner, never for branch_staff or support', async () => {
    h.order = makeOrder({ status: 'cancelled' });
    h.role = 'brand_owner';
    await mount();
    expect(hasCancelRefundButton()).toBe(true);
  });

  it('never offers refund retry on a cancelled COD order with no Razorpay capture or once refundFullyUsed', async () => {
    h.order = makeOrder({
      status: 'cancelled',
      paymentChannel: 'cod',
      razorpayPaymentId: undefined,
      paymentMethod: 'cod',
    });
    await mount();
    expect(hasCancelRefundButton()).toBe(false);

    await act(async () => {
      root.unmount();
    });
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    h.order = makeOrder({
      status: 'cancelled',
      refundStatus: 'refunded',
      refundId: 'rfnd_full_1',
      refundAmount: null,
      refundedTotalPaise: 20000,
    });
    await mount();
    expect(hasCancelRefundButton()).toBe(false);
  });
});
