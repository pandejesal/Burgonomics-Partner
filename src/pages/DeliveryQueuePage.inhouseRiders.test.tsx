import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

/**
 * In-house rider UI is configuration, not a code edit.
 *
 * `VITE_INHOUSE_RIDERS_ENABLED` feeds `appConfig.featureFlags.inHouseRidersEnabled`
 * (env.test.ts pins the parsing/defaults). Here the config module is mocked so
 * both gate states can be rendered without re-importing the page, and the
 * delivery dependencies are stubbed so this stays a focused server-render test
 * (the unit lane is `environment: 'node'` - no jsdom, no RTL).
 */

const envHolder = vi.hoisted(() => ({ inHouseRidersEnabled: false }));

vi.mock('@/core/config/env', () => ({
  appConfig: {
    featureFlags: {
      get inHouseRidersEnabled() {
        return envHolder.inHouseRidersEnabled;
      },
    },
  },
}));

vi.mock('@/features/delivery', () => ({
  deriveDeliveryFeedState: () => 'ready',
  usePorterLogistics: () => ({
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    quotes: {},
    loadingQuotes: {},
    dispatchingOrderIds: {},
    rebookingOrderIds: {},
    fareConfirms: {},
    manualLanes: {},
    pastingOrderIds: {},
    fetchOrderQuote: vi.fn(),
    dispatchPorter: vi.fn(),
    confirmFareDispatch: vi.fn(),
    dismissFareConfirm: vi.fn(),
    savePorterManual: vi.fn(),
    assignInHouseRider: vi.fn(),
    cancelPorter: vi.fn(),
    rebookPorter: vi.fn(),
    rebookOverdue: vi.fn(),
    confirmDashboardCancel: vi.fn(),
  }),
  PorterDispatchCard: ({ allowInHouse }: { allowInHouse?: boolean }) => (
    <div data-dispatch-card="true" data-allow-inhouse={String(allowInHouse)} />
  ),
  RiderAssignmentModal: () => <div data-inhouse-modal="true" />,
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: (selector: (state: { selectedBranchId: string | null }) => unknown) =>
    selector({ selectedBranchId: null }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({ user: { name: 'Test Owner', role: 'brand_owner' } }),
}));

vi.mock('@/hooks/useOrders', () => ({
  useOrders: () => ({
    orders: [
      {
        id: 'ord_1',
        branchId: 'demo',
        orderType: 'delivery',
        status: 'ready',
        paymentMethod: 'razorpay',
        paymentStatus: 'completed',
      },
    ],
  }),
}));

// Imported after the mocks (vi.mock is hoisted above imports by Vitest).
import { DeliveryQueuePage } from './DeliveryQueuePage';

const renderPage = (): string =>
  renderToStaticMarkup(
    <MemoryRouter>
      <DeliveryQueuePage />
    </MemoryRouter>,
  );

describe('DeliveryQueuePage in-house rider gate', () => {
  beforeEach(() => {
    envHolder.inHouseRidersEnabled = false;
  });

  it('keeps the queue behavior unchanged and hides in-house controls when disabled', () => {
    const html = renderPage();

    // The normal queue still renders: header, filters and the dispatch card.
    expect(html).toContain('Delivery Queue &amp; Courier Dispatch');
    expect(html).toContain('All Active (1)');
    expect(html).toContain('aria-label="Search deliveries by order number, customer, or rider"');
    expect(html).toContain('data-dispatch-card="true"');
    // ...but the card is told not to offer the in-house path, and the
    // assignment modal is not mounted at all.
    expect(html).toContain('data-allow-inhouse="false"');
    expect(html).not.toContain('data-inhouse-modal');
  });

  it('enables the in-house path only when configuration turns it on', () => {
    envHolder.inHouseRidersEnabled = true;

    const html = renderPage();

    expect(html).toContain('data-allow-inhouse="true"');
    expect(html).toContain('data-inhouse-modal');
  });
});
