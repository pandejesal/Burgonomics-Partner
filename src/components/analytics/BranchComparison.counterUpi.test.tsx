import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BranchComparison } from './BranchComparison';
import type { BranchStats } from '@/hooks/useAnalytics';

const branch = (overrides: Partial<BranchStats> = {}): BranchStats => ({
  branchId: 'br_surat',
  branchName: 'Burgonomics - Surat',
  city: 'Surat',
  orders: 4,
  revenue: 1000,
  razorpayRevenue: 600,
  razorpayOrders: 2,
  cashRevenue: 250,
  cashOrders: 1,
  cashPendingOrders: 0,
  counterUpiRevenue: 150,
  counterUpiOrders: 1,
  unpaidOrders: 0,
  averageOrderValue: 250,
  linkedAccountId: 'unlinked',
  linkedStatus: 'retired',
  deliveryOrders: 2,
  takeawayOrders: 1,
  dineinOrders: 1,
  ...overrides,
});

const render = (branches: BranchStats[]) => renderToStaticMarkup(<BranchComparison branches={branches} />);

describe('BranchComparison — counter-UPI channel reconciliation', () => {
  it('shows the counter-UPI column and reconciles it with the other channels', () => {
    const b = branch();
    const html = render([b]);

    expect(html).toContain('Counter UPI: ₹150');
    expect(html).toContain('Razorpay: ₹600');
    expect(html).toContain('Cash: ₹250');
    expect(html).toContain('Channels ₹1,000 / Net ₹1,000');
    expect(b.razorpayRevenue + b.cashRevenue + b.counterUpiRevenue).toBe(b.revenue);
  });

  it('keeps existing branch figures unchanged when there is no counter-UPI sale', () => {
    const b = branch({ revenue: 850, counterUpiRevenue: 0, counterUpiOrders: 0 });
    const html = render([b]);

    expect(html).toContain('Counter UPI: ₹0');
    expect(html).toContain('Razorpay: ₹600');
    expect(html).toContain('Cash: ₹250');
    expect(html).toContain('Channels ₹850 / Net ₹850');
  });

  it('says Not recorded instead of rendering a blank city', () => {
    const html = render([branch({ city: '' })]);

    expect(html).toContain('Not recorded');
  });
});
