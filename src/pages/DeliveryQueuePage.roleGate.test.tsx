/**
 * DeliveryQueuePage role gate: /dispatch/* server routes admit
 * brand_owner/developer/branch_owner/branch_staff only. support and
 * regional_manager may read the queue but must not be offered dead dispatch /
 * cancel / rebook buttons; write roles keep the booking action.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  role: 'support' as string,
}));

const mocks = vi.hoisted(() => ({
  dispatchPorter: vi.fn(),
  cancelPorter: vi.fn(),
  rebookPorter: vi.fn(),
  rebookOverdue: vi.fn(),
  confirmFareDispatch: vi.fn(),
  savePorterManual: vi.fn(),
  assignInHouseRider: vi.fn(),
  confirmDashboardCancel: vi.fn(),
  fetchOrderQuote: vi.fn(),
  dismissFareConfirm: vi.fn(),
}));

const liveOrder = {
  id: 'ord_1',
  branchId: 'b1',
  orderType: 'delivery',
  status: 'ready',
  paymentMethod: 'razorpay',
  paymentStatus: 'completed',
  customerName: 'Asha',
  customerPhone: '+91 98765 43210',
  deliveryAddress: { full: '12 MG Road', lat: 12.9, lng: 77.6 },
  subtotal: 100,
  deliveryFee: 20,
  total: 120,
} as unknown as Order;

const liveQuote = {
  serviceable: true,
  estimatedFare: 45,
  estimatedPickupMinutes: 5,
  winner: 'porter',
  expiresAt: Date.now() + 60_000,
  providers: [{ provider: 'porter', outcome: 'ok', fare: 45 }],
};

vi.mock('@/core/config/env', () => ({
  appConfig: { featureFlags: { inHouseRidersEnabled: false } },
}));

vi.mock('@/utils/kdsAudio', () => ({ playKDSChime: vi.fn() }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({ user: { id: 'u1', name: 'Operator', role: state.role } }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: (selector: (state: { selectedBranchId: string | null }) => unknown) =>
    selector({ selectedBranchId: null }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({ orders: [liveOrder] }),
}));

vi.mock('@/features/delivery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/delivery')>();
  return {
    ...actual,
    usePorterLogistics: () => ({
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      accessibleBranchIds: ['b1'],
      branchDirectoryKey: 'b1:12.9:77.6',
      quotes: { ord_1: liveQuote },
      loadingQuotes: {},
      dispatchingOrderIds: {},
      rebookingOrderIds: {},
      fareConfirms: {},
      manualLanes: {},
      pastingOrderIds: {},
      fetchOrderQuote: mocks.fetchOrderQuote,
      dispatchPorter: mocks.dispatchPorter,
      confirmFareDispatch: mocks.confirmFareDispatch,
      dismissFareConfirm: mocks.dismissFareConfirm,
      savePorterManual: mocks.savePorterManual,
      assignInHouseRider: mocks.assignInHouseRider,
      cancelPorter: mocks.cancelPorter,
      rebookPorter: mocks.rebookPorter,
      rebookOverdue: mocks.rebookOverdue,
      confirmDashboardCancel: mocks.confirmDashboardCancel,
      canWriteDispatch: true,
    }),
  };
});

import { DeliveryQueuePage } from './DeliveryQueuePage';

let container: HTMLDivElement;
let root: Root | null = null;

async function mountPage(role: string) {
  state.role = role;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <DeliveryQueuePage />
      </MemoryRouter>,
    );
  });
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(text),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

describe('DeliveryQueuePage dispatch role gate', () => {
  it.each(['support', 'regional_manager'] as const)(
    'hides dispatch/cancel/rebook controls for read-only role %s',
    async (role) => {
      await mountPage(role);

      expect(container.querySelector(`[role="note"]`)?.textContent).toContain(
        'Read-only: your role can view delivery status but cannot dispatch, rebook, or cancel couriers.',
      );
      expect(buttonByText('Call Porter')).toBeUndefined();
      expect(buttonByText('Cancel')).toBeUndefined();
      expect(buttonByText('Rebook')).toBeUndefined();
      // No mutating controls; the filter tabs and links remain.
      expect(container.textContent).toContain('Delivery Queue & Courier Dispatch');
      expect(container.textContent).toContain('All Active (1)');
    },
  );

  it.each(['brand_owner', 'developer', 'branch_owner', 'branch_staff'] as const)(
    'keeps the live dispatch action for write role %s',
    async (role) => {
      await mountPage(role);

      expect(buttonByText('Call Porter (₹45)')).not.toBeUndefined();
      expect(container.textContent).not.toContain('Read-only');
    },
  );

  it('lets a write role open the confirm and dispatch the order', async () => {
    await mountPage('branch_owner');

    await act(async () => {
      buttonByText('Call Porter (₹45)')!.click();
    });
    const confirm = buttonByText('Book Courier');
    expect(confirm).not.toBeUndefined();
    await act(async () => {
      confirm!.click();
      await Promise.resolve();
    });
    expect(mocks.dispatchPorter).toHaveBeenCalledWith(liveOrder);
  });
});
