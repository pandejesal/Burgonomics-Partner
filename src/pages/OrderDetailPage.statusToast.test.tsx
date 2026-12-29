// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Bug 2: useOrder.updateStatus + OrderDetailPage.handleStatusChange must emit
 * AT MOST ONE error toast on failure, and invalidate order queries on a stale
 * 409 conflict (mirroring useOrders).
 */
const h = vi.hoisted(() => ({
  bumpOrderStatus: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  firestoreDocData: {} as Record<string, unknown>,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: {
      id: 'u1',
      name: 'Owner',
      role: 'brand_owner',
      branchIds: ['branch_1'],
      cityIds: [],
    },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [] }) }));
vi.mock('@/config/firebase', () => ({ app: {}, auth: {}, db: {} }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  doc: vi.fn((_db: unknown, _col: string, id: string) => ({ id })),
  getDoc: vi.fn(async () => ({
    exists: () => true,
    id: 'ord_status_toast_1',
    data: () => h.firestoreDocData,
  })),
  onSnapshot: vi.fn(() => () => undefined),
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    bumpOrderStatus: h.bumpOrderStatus,
    listAdminStores: vi.fn(async () => ({ stores: [] })),
    dispatchQuote: vi.fn(),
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
    OrderCancelRefundModal: () => null,
    PetpoojaTestRunnerModal: () => null,
    OrderStatusStepper: ({ onUpdateStatus }: { onUpdateStatus: (s: string) => void }) => (
      <button
        type="button"
        data-testid="trigger-status-advance"
        onClick={() => void onUpdateStatus('preparing')}
      >
        Simulate Status Advance
      </button>
    ),
  };
});

import { OrderDetailPage } from './OrderDetailPage';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let invalidateSpy: ReturnType<typeof vi.spyOn>;

async function flush(times = 12) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mountAndTriggerStatusBump() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/orders/ord_status_toast_1']}>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  // The barrel mock awaits `vi.importActual`, which can take real transform I/O
  // time on a cold CI cache — poll with real timers instead of fixed microtasks.
  await vi.waitFor(
    () => expect(container.querySelector('[data-testid="trigger-status-advance"]')).not.toBeNull(),
    { timeout: 10_000, interval: 25 },
  );
  const trigger = container.querySelector(
    '[data-testid="trigger-status-advance"]',
  ) as HTMLButtonElement | null;
  expect(trigger, 'stepper status trigger must render').not.toBeNull();
  await act(async () => {
    trigger!.click();
  });
  await vi.waitFor(() => expect(h.bumpOrderStatus).toHaveBeenCalledTimes(1), {
    timeout: 5_000,
    interval: 20,
  });
  // Let the rejection's onError + mutation catch microtask chain fully settle.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

beforeEach(() => {
  h.bumpOrderStatus.mockReset();
  h.toastSuccess.mockClear();
  h.toastError.mockClear();
  h.toastInfo.mockClear();
  h.firestoreDocData = {
    id: 'ord_status_toast_1',
    status: 'accepted',
    orderType: 'takeaway',
    paymentStatus: 'completed',
    total: 200,
    customerName: 'Aarav',
    customerPhone: '+919876543210',
    branchId: 'branch_1',
    items: [],
    createdAt: { toDate: () => new Date('2026-10-20T12:00:00Z') },
  };
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
});

describe('useOrder + OrderDetailPage status error handling', () => {
  it('emits AT MOST ONE error toast on stale 409 and invalidates both [order, orderId] and [orders]', async () => {
    const staleErr = Object.assign(new Error('STALE_ORDER_STATUS'), {
      status: 409,
      code: 'STALE_ORDER_STATUS',
    });
    h.bumpOrderStatus.mockRejectedValue(staleErr);

    await mountAndTriggerStatusBump();

    expect(h.bumpOrderStatus).toHaveBeenCalledTimes(1);
    expect(h.toastError).toHaveBeenCalledTimes(1);
    expect(h.toastSuccess).not.toHaveBeenCalled();

    const invalidatedKeys = invalidateSpy.mock.calls.map((c: any) => c[0]?.queryKey);
    expect(invalidatedKeys).toContainEqual(['order', 'ord_status_toast_1']);
    expect(invalidatedKeys).toContainEqual(['orders']);
  });

  it('emits exactly one error toast on non-stale failure without stale-409 invalidation', async () => {
    const refusal = Object.assign(new Error('DISPATCH_RIDER_REQUIRED'), {
      status: 409,
      code: 'DISPATCH_RIDER_REQUIRED',
    });
    h.bumpOrderStatus.mockRejectedValue(refusal);

    await mountAndTriggerStatusBump();

    expect(h.toastError).toHaveBeenCalledTimes(1);
    const invalidatedKeys = invalidateSpy.mock.calls.map((c: any) => c[0]?.queryKey);
    expect(invalidatedKeys).not.toContainEqual(['order', 'ord_status_toast_1']);
    expect(invalidatedKeys).not.toContainEqual(['orders']);
  });
});
