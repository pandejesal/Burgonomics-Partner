/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AnalyticsResult } from '@/hooks/useAnalytics';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  data: null as AnalyticsResult | null,
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
  exportToCsv: vi.fn(),
}));

vi.mock('@/hooks/useAnalytics', () => ({
  useAnalytics: () => ({ data: state.data, isLoading: state.isLoading, isError: state.isError, refetch: state.refetch }),
}));
vi.mock('@/utils/exportCsv', () => ({ exportToCsv: (...a: unknown[]) => state.exportToCsv(...a) }));

import { DailyReportsPage, filterDailyRows, validateReportRange, defaultReportRange } from './DailyReportsPage';

const base: AnalyticsResult = {
  period: 'year', totalRevenue: 0, totalOrders: 0, averageOrderValue: 0,
  razorpayRevenue: 0, razorpayOrders: 0, cashRevenue: 0, cashOrders: 0, cashPendingOrders: 0,
  counterUpiRevenue: 0, counterUpiOrders: 0, unpaidOrders: 0,
  dailyRevenue: [
    { date: '2026-12-01', revenue: 100, orders: 2 },
    { date: '2026-12-02T10:00:00.000Z', revenue: 200, orders: 3 },
    { date: '2026-12-05', revenue: 500, orders: 9 },
    { date: 'not-a-date', revenue: 999, orders: 99 },
  ],
  topItems: [], branchStats: [], hourlyRush: [], fulfillmentBreakdown: [],
  logistics: { deliveryFeesCollected: 0, porterIncurredCost: 0, netMargin: 0, totalDeliveryTrips: 0, avgDeliveryDistanceKm: 0 },
  warnings: ['Orders window truncated'], windowCapped: true,
};

let container: HTMLDivElement;
let root: Root;
function render(props?: React.ComponentProps<typeof DailyReportsPage>) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root.render(<DailyReportsPage {...props} />); });
}
const button = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Export daily report'));

beforeEach(() => {
  state.data = base; state.isLoading = false; state.isError = false;
  state.refetch.mockClear(); state.exportToCsv.mockClear();
});
afterEach(() => { act(() => root?.unmount()); container?.remove(); });

describe('DailyReportsPage range/export honesty', () => {
  it('defaults the range to the IST calendar day, not the device date', () => {
    const originalTz = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      // Mocked clock: 19:30Z on 5 Dec is 01:00 IST on 6 Dec. A device-date
      // default (UTC here) would end the range on 5 Dec and exclude the
      // current IST day, which is exactly where analytics.dailyRevenue rows live.
      const now = new Date('2026-12-05T19:30:00.000Z');
      expect(now.getUTCDate()).toBe(5);
      expect(defaultReportRange(now)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    } finally {
      process.env.TZ = originalTz;
    }
  });

  it('rejects an inverted range with an announced, described error and no export', () => {
    expect(validateReportRange('2026-12-10', '2026-12-01')).toBe('inverted');
    render({ initialFrom: '2026-12-10', initialTo: '2026-12-01' });
    expect(container.textContent).toContain('Start date must be on or before the end date.');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    const inputs = container.querySelectorAll('input');
    expect(inputs[0].getAttribute('aria-invalid')).toBe('true');
    expect(inputs[0].getAttribute('aria-describedby')).toBe(inputs[1].getAttribute('aria-describedby'));
    expect((button() as HTMLButtonElement).disabled).toBe(true);
    expect(container.textContent).not.toContain('₹500');
  });

  it('filters inclusively, drops malformed dates, labels controls, and exports only that range with warnings', () => {
    expect(filterDailyRows(base.dailyRevenue, '2026-12-02', '2026-12-05').map((r) => r.date)).toEqual(['2026-12-02T10:00:00.000Z', '2026-12-05']);
    render({ initialFrom: '2026-12-02', initialTo: '2026-12-05' });
    expect(container.querySelector('label[for="daily-report-from-"]') ?? container.querySelectorAll('label')[0]).toBeTruthy();
    expect(container.querySelectorAll('label')[1].textContent).toContain('End date');
    expect(container.querySelector('caption')?.textContent).toContain('2026-12-02 to 2026-12-05');
    expect(container.querySelectorAll('th[scope="col"]')).toHaveLength(3);
    expect(container.textContent).toContain('Window capped');
    act(() => { (button() as HTMLButtonElement).click(); });
    expect(state.exportToCsv).toHaveBeenCalledTimes(1);
    const [filename, rows] = state.exportToCsv.mock.calls[0];
    expect(filename).toContain('2026-12-02_to_2026-12-05');
    expect(rows).toHaveLength(2);
    expect(rows[0].warnings).toContain('Orders window truncated');
    expect(rows[0].windowCapped).toBe(true);
  });

  it('disables export and announces the empty state instead of exporting nothing', () => {
    state.data = { ...base, dailyRevenue: [], warnings: [], windowCapped: false };
    render({ initialFrom: '2026-12-02', initialTo: '2026-12-05' });
    expect(container.querySelector('[role="status"]')?.textContent).toContain('No daily rows');
    expect((button() as HTMLButtonElement).disabled).toBe(true);
    expect(button()?.getAttribute('aria-describedby')).toBeTruthy();
    act(() => { (button() as HTMLButtonElement).click(); });
    expect(state.exportToCsv).not.toHaveBeenCalled();
  });

  it('shows an honest error with retry and no figures/export on load failure', () => {
    state.data = null; state.isError = true;
    render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Daily report unavailable');
    expect(container.textContent).not.toContain('₹');
    expect((button() as HTMLButtonElement).disabled).toBe(true);
    const retry = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Retry');
    act(() => { retry?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });
});
