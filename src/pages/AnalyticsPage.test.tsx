import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { AnalyticsResult } from '@/hooks/useAnalytics';
import type { SettlementStatement } from '@/features/settlements';

/**
 * Analytics composition: the retired fixed-fee statement is gone and the
 * franchise payout card (server statements) is in its place.
 */
const analytics: AnalyticsResult = {
  period: 'month',
  totalRevenue: 1000,
  totalOrders: 4,
  averageOrderValue: 250,
  razorpayRevenue: 800,
  razorpayOrders: 3,
  cashRevenue: 200,
  cashOrders: 1,
  cashPendingOrders: 0,
  counterUpiRevenue: 150,
  counterUpiOrders: 1,
  unpaidOrders: 0,
  dailyRevenue: [],
  topItems: [],
  branchStats: [],
  hourlyRush: [],
  fulfillmentBreakdown: [],
  logistics: {
    deliveryFeesCollected: 0,
    porterIncurredCost: 0,
    netMargin: 0,
    totalDeliveryTrips: 0,
    avgDeliveryDistanceKm: 0,
  },
  warnings: [],
  windowCapped: false,
};

const hookState = vi.hoisted(() => ({
  statements: [] as SettlementStatement[],
  error: false,
}));

vi.mock('@/hooks/useAnalytics', () => ({
  useAnalytics: () => ({
    data: hookState.error ? undefined : analytics,
    isLoading: false,
    isError: hookState.error,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/hooks/useSettlements', () => ({
  useSettlements: () => ({
    statements: hookState.statements,
    isLoading: false,
    forbidden: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));

// Charts are unrelated to this composition assertion and recharts does not
// render to static markup; keep the test on the cards that carry the claim.
vi.mock('@/components/analytics/RevenueChart', () => ({ RevenueChart: () => null }));
vi.mock('@/components/analytics/HourlyRushHeatmap', () => ({ HourlyRushHeatmap: () => null }));
vi.mock('@/components/analytics/FulfillmentDonut', () => ({ FulfillmentDonut: () => null }));
vi.mock('@/components/analytics/TopItems', () => ({ TopItems: () => null }));
vi.mock('@/components/analytics/BranchComparison', () => ({ BranchComparison: () => null }));

import { AnalyticsPage } from './AnalyticsPage';

const render = () =>
  renderToStaticMarkup(
    <MemoryRouter>
      <AnalyticsPage />
    </MemoryRouter>,
  );

describe('AnalyticsPage — franchise payout section', () => {
  it('renders the payout summary instead of the retired fixed-fee statement', () => {
    hookState.statements = [];
    const html = render();

    expect(html).toContain('Franchise payout summary');
    expect(html).toContain('No settlement statements for this month yet.');
    expect(html).not.toContain('Monthly Branch Statement');
    expect(html).not.toContain('Fixed monthly fee');
    expect(html).not.toContain('Monthly Fee');
  });

  it('shows counter-UPI as its own channel without changing the gateway or cash figures', () => {
    const html = render();

    expect(html).toContain('Counter UPI');
    expect(html).toContain('₹150');
    expect(html).toContain('1 completed till UPI order');
    expect(html).toContain('₹800');
    expect(html).toContain('₹200');
  });

  it('shows the stored statement totals when the month has been settled', () => {
    hookState.statements = [
      {
        id: 'br_surat_2026-11_v001',
        branchId: 'br_surat',
        branchName: 'Burgonomics - Surat',
        monthKey: '2026-11',
        version: 1,
        currency: 'INR',
        onlineCollectedPaise: 1300000,
        onlineRefundedPaise: 20000,
        onlineNetPaise: 1280000,
        courierFeePaise: 30000,
        brandCommissionPaise: 60000,
        brandCommissionGstPaise: 10800,
        onlineOrders: 40,
        cashCollectedPaise: 500000,
        cashOrders: 12,
        cashPendingOrders: 0,
        platformFeePaise: 70800,
        netPayablePaise: 1171700,
        outstandingPaise: 1171700,
        ledgerSchema: 1,
        complete: true,
        current: true,
        branchOwes: false,
        feeApplicable: true,
        paidStatus: 'unpaid',
        paidAtMs: null,
        paymentReference: null,
        payments: [],
        generatedAtMs: 0,
      },
    ];
    const html = render();

    expect(html).toContain('₹12,800');
    expect(html).toContain('₹11,717');
    expect(html).toContain('0 paid · 1 unpaid');
  });

  it('renders the error panel with Retry, and no KPI or CSV surface, when the read failed', () => {
    hookState.error = true;
    try {
      const html = render();

      expect(html).toContain('Analytics unavailable');
      expect(html).toContain('Retry');
      expect(html).not.toContain('Export Financial Report');
      expect(html).not.toContain('Total Net Revenue');
    } finally {
      hookState.error = false;
    }
  });
});
