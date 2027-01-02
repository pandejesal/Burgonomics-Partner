/**
 * OrderDetailPage courier dispatch: the initial /dispatch/book call must pass
 * preferredProvider from the quote winner, and a DR7 needsFareConfirm response
 * must update BOTH estimatedFare and winner on porterQuote so the button label
 * ("Dispatch via X"), the fare shown and the next retry all refer to the same
 * provider.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  quote: null as Record<string, unknown> | null,
  dispatchQuote: vi.fn(),
  dispatchBook: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', name: 'Owner', role: 'brand_owner', branchIds: ['branch_1'], cityIds: [] },
  }),
}));
vi.mock('@/hooks/useOrder', () => ({
  useOrder: () => ({
    order: {
      id: 'ord_dispatch_pref_1',
      status: 'ready',
      orderType: 'delivery',
      paymentStatus: 'completed',
      total: 250,
      customerName: 'Customer',
      customerPhone: '+919876543210',
      branchId: 'branch_1',
      deliveryAddress: { full: '22 MG Road', lat: 12.92, lng: 77.62 },
      items: [],
      createdAt: { toDate: () => new Date('2026-10-20T12:00:00Z') },
    },
    isLoading: false,
    error: null,
    updateStatus: { mutateAsync: vi.fn() },
    pushToPetpooja: { mutateAsync: vi.fn() },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [{ id: 'branch_1', coordinates: { lat: 12.91, lng: 77.61 } }],
  }),
}));
vi.mock('@/config/firebase', () => ({ app: {}, auth: {}, db: {} }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    dispatchQuote: h.dispatchQuote,
    dispatchBook: h.dispatchBook,
    listAdminStores: vi.fn(async () => ({ stores: [] })),
  },
  dispatchProviderLabel: (winner: unknown) => String(winner ?? ''),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/components/DeliveryOtpModal', () => ({ DeliveryOtpModal: () => null }));
vi.mock('@/features/orders', async () => {
  const actual = await vi.importActual<typeof import('@/features/orders')>('@/features/orders');
  return {
    ...actual,
    KOTPrintPreview: () => null,
    OrderStatusStepper: () => null,
    OrderCancelRefundModal: () => null,
    PetpoojaTestRunnerModal: () => null,
  };
});

import { OrderDetailPage } from './OrderDetailPage';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

function findButton(text: string, scope: ParentNode = container): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;
}

async function flush(times = 12) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mountPage() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/orders/ord_dispatch_pref_1']}>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(
    () => expect(h.dispatchQuote).toHaveBeenCalledTimes(1),
    { timeout: 10_000, interval: 20 },
  );
  await flush(6);
}

async function tapDispatchAndConfirm(expectedButtonLabel: string) {
  await vi.waitFor(() => expect(findButton(expectedButtonLabel)).toBeTruthy(), {
    timeout: 5_000,
    interval: 20,
  });
  await act(async () => {
    findButton(expectedButtonLabel)!.click();
  });
  await flush(2);
  const dialog = container.querySelector('[role="dialog"]') as HTMLElement | null;
  expect(dialog, 'dispatch confirm dialog opens').not.toBeNull();
  const confirmBtn = findButton('Dispatch Rider', dialog!) as HTMLButtonElement;
  expect(confirmBtn).toBeTruthy();
  await act(async () => {
    confirmBtn.click();
  });
  await flush(12);
}

beforeEach(() => {
  h.dispatchQuote.mockReset();
  h.dispatchBook.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe('OrderDetailPage initial dispatch preferredProvider + fare gate winner', () => {
  it('passes preferredProvider from quote.winner on initial book', async () => {
    h.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 64,
      winner: 'borzo',
      expiresAt: Date.now() + 60_000,
    });
    h.dispatchBook.mockResolvedValue({
      provider: 'borzo',
      providerOrderId: 'BZ-9',
      riderName: 'Rider',
    });

    await mountPage();
    await tapDispatchAndConfirm('Dispatch via borzo');

    expect(h.dispatchBook).toHaveBeenCalledTimes(1);
    expect(h.dispatchBook).toHaveBeenCalledWith({
      orderId: 'ord_dispatch_pref_1',
      staffName: 'Owner',
      quotedFare: 64,
      preferredProvider: 'borzo',
    });
  });

  it('omits preferredProvider when quote has no winner', async () => {
    h.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 64,
      expiresAt: Date.now() + 60_000,
    });
    h.dispatchBook.mockResolvedValue({
      provider: 'porter',
      providerOrderId: 'P-1',
    });

    await mountPage();
    await tapDispatchAndConfirm('Dispatch via Courier');

    expect(h.dispatchBook).toHaveBeenCalledTimes(1);
    const arg = h.dispatchBook.mock.calls[0][0] as Record<string, unknown>;
    expect(arg.quotedFare).toBe(64);
    expect('preferredProvider' in arg).toBe(false);
  });

  it('patches both estimatedFare and winner on needsFareConfirm and retries with them consistently', async () => {
    h.dispatchQuote.mockResolvedValue({
      serviceable: true,
      estimatedFare: 60,
      winner: 'borzo',
      expiresAt: Date.now() + 60_000,
    });
    h.dispatchBook
      .mockResolvedValueOnce({
        needsFareConfirm: true,
        provider: 'shadowfax',
        quotedFare: 60,
        newFare: 85,
        delta: 25,
        threshold: 20,
      })
      .mockResolvedValueOnce({
        provider: 'shadowfax',
        providerOrderId: 'SF-77',
        riderName: 'Rider Two',
      });

    await mountPage();
    await tapDispatchAndConfirm('Dispatch via borzo');

    expect(h.dispatchBook).toHaveBeenCalledTimes(1);
    expect(h.dispatchBook.mock.calls[0][0]).toMatchObject({
      quotedFare: 60,
      preferredProvider: 'borzo',
    });

    // Button and quote line now name shadowfax alongside ₹85, never borzo + ₹85.
    await vi.waitFor(() => expect(findButton('Dispatch via shadowfax')).toBeTruthy(), {
      timeout: 5_000,
      interval: 20,
    });
    expect(findButton('Dispatch via borzo')).toBeUndefined();
    expect(container.textContent).toContain('₹85 via shadowfax');

    // Retry sends the displayed fare, the displayed provider, AND confirmFare: true.
    await tapDispatchAndConfirm('Dispatch via shadowfax');
    expect(h.dispatchBook).toHaveBeenCalledTimes(2);
    expect(h.dispatchBook.mock.calls[1][0]).toEqual({
      orderId: 'ord_dispatch_pref_1',
      staffName: 'Owner',
      quotedFare: 85,
      confirmFare: true,
      preferredProvider: 'shadowfax',
    });
  });
});
