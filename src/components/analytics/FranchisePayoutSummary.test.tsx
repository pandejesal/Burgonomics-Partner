/** @vitest-environment jsdom */
/**
 * Franchise payout summary card (owner decision: franchise collection model).
 *
 * The card reads the stored month-end statements through `useSettlements` and
 * renders the totals `settlementTotals` derives from the STORED fields. These
 * tests drive the real card and the real hook with statement fixtures, so a
 * card that re-derives money (instead of summing stored fields) fails here.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SettlementStatement } from '@/features/settlements';

const authState = vi.hoisted(() => ({
  user: {
    id: 'usr_owner',
    name: 'Owner',
    role: 'brand_owner' as string,
    branchIds: [] as string[],
    cityIds: [] as string[],
  },
}));

vi.mock('@/stores/authStore', () => ({ useAuthStore: () => authState }));
vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock('@/services/partnerFunctionsApi', () => ({
  ApiRequestError: class ApiRequestError extends Error {},
  partnerFunctionsApi: {
    listSettlements: vi.fn(async () => ({ monthKey: '2026-11', statements: [] })),
  },
}));

import { FranchisePayoutSummary } from './FranchisePayoutSummary';
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';

function statement(over: Partial<SettlementStatement> = {}): SettlementStatement {
  return {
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
    cashCourierFeePaise: 4500,
    brandCommissionPaise: 60000,
    brandCommissionGstPaise: 10800,
    onlineOrders: 40,
    cashCollectedPaise: 500000,
    cashOrders: 12,
    cashPendingOrders: 0,
    // `platformFeePaise` already equals commission + GST; the card must not add
    // it to the split.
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
    ...over,
  };
}

function render(statements: SettlementStatement[], role = 'brand_owner') {
  authState.user = { ...authState.user, role };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <FranchisePayoutSummary monthKey="2026-11" initialStatements={statements} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('FranchisePayoutSummary', () => {
  it('sums the stored statement fields into the payout totals', () => {
    const html = render([
      statement(),
      statement({
        id: 'br_ahm_2026-11_v001',
        branchId: 'br_ahm',
        branchName: 'Burgonomics - Ahmedabad',
        onlineCollectedPaise: 520000,
        onlineRefundedPaise: 20000,
        onlineNetPaise: 500000,
        courierFeePaise: 0,
        cashCourierFeePaise: 0,
        brandCommissionPaise: 25000,
        brandCommissionGstPaise: 4500,
        platformFeePaise: 29500,
        outstandingPaise: 0,
        netPayablePaise: 470500,
        paidStatus: 'paid',
        paidAtMs: 1,
        paymentReference: 'UTR-1',
      }),
    ]);

    // online net: 12,800 + 5,000 = 17,800
    expect(html).toContain('₹17,800');
    // courier retained: 300 + 45 (online + recovered cash) = 345
    expect(html).toContain('₹345');
    // commission: 600 + 250 = 850; GST: 108 + 45 = 153
    expect(html).toContain('₹850');
    expect(html).toContain('₹153');
    // outstanding-based net: 11,717 + 0 = 11,717
    expect(html).toContain('₹11,717');
    expect(html).toContain('1 paid · 1 unpaid');
    expect(html).toContain('2 branch statements');
    expect(html).toContain('November 2026');
  });

  it('takes the payable from outstandingPaise, not from re-derived arithmetic', () => {
    // Stored net deliberately differs from online net - courier - commission -
    // GST: the card must render the stored figures unchanged.
    const html = render([
      statement({
        onlineNetPaise: 1000000,
        courierFeePaise: 0,
        cashCourierFeePaise: 0,
        brandCommissionPaise: 50000,
        brandCommissionGstPaise: 9000,
        platformFeePaise: 59000,
        outstandingPaise: 700000,
        netPayablePaise: 700000,
      }),
    ]);

    expect(html).toContain('₹7,000');
    // 10,000 - 500 - 90 = 9,410 would be the re-derived figure. It must not appear.
    expect(html).not.toContain('₹9,410');
  });

  it('does not add platformFeePaise on top of the commission split', () => {
    const html = render([statement()]);
    expect(html).toContain('Online commission (5%)');
    expect(html).toContain('GST on online commission (18%)');
    expect(html).not.toContain('Platform fee');
    expect(html).not.toContain('₹708');
  });

  it('shows the stored gateway fee and cash & counter UPI commission without re-deducting', () => {
    // Confirmed model (2026-12-07): the server folded the 2.36% gateway fee
    // and the 5% + 18% cash & counter UPI commission into the stored outstanding.
    const html = render([
      statement({
        gatewayFeePaise: 30272,
        cashCommissionBasePaise: 450000,
        cashCommissionPaise: 22500,
        cashCommissionGstPaise: 4050,
        cashCommissionTotalPaise: 26550,
        outstandingPaise: 1145150,
        netPayablePaise: 1145150,
      }),
    ]);

    expect(html).toContain('Gateway fee (2.36%)');
    expect(html).toContain('₹302.72');
    // renderToStaticMarkup escapes "&" — the visible label is
    // "Cash & counter UPI commission (5% + GST)".
    expect(html).toContain('Cash &amp; counter UPI commission (5% + GST)');
    expect(html).toContain('₹265.50');
    expect(html).toContain('₹225'); // 5% of ₹4,500 pre-GST branch-held food
    expect(html).toContain('₹40.50'); // 18% GST on it
    expect(html).toContain('₹4,500');
    expect(html).toContain('₹11,451.50');

    // Re-deriving would give 12,800 - 300 - 45 - 600 - 108 - 302.72 - 225 - 40.50.
    expect(html).not.toContain('₹11,178.78');
  });

  it('marks the gateway fee and cash & counter UPI commission as owner-confirmed', () => {
    const html = render([statement({ gatewayFeePaise: 30272, cashCommissionTotalPaise: 26550 })]);
    expect(html).toContain('Confirmed 2026-12-07');
    expect(html).toContain('charged to the branch');
    expect(html).toContain('online net after refunds');
    expect(html).toContain('billed on completed cash and counter-UPI sales at month end');
    expect(html).not.toContain('Provisional');
    expect(html).not.toContain('Pending Aditya confirmation');
  });

  it('says so instead of inventing a fee when the statement has no such fields', () => {
    const html = render([statement()]);
    expect(html).toContain('Gateway fee (2.36%)');
    expect(html).toContain('Not on these statements');
  });

  it('shows an honest empty state instead of invented totals', () => {
    const html = render([]);
    expect(html).toContain('Franchise payout summary');
    expect(html).toContain('No settlement statements for this month yet.');
    expect(html).not.toContain('Net payable to franchises');
    expect(html).not.toContain('₹0');
  });

  it('links to the settlements screen', () => {
    expect(render([statement()])).toContain('href="/settlements"');
  });

  it('renders nothing for a role the settlements hook refuses', () => {
    expect(render([statement()], 'support')).toBe('');
  });

  it('shows the list error instead of claiming the month is empty', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    authState.user = { ...authState.user, role: 'brand_owner' };
    vi.mocked(partnerFunctionsApi.listSettlements).mockRejectedValueOnce(
      new Error('functions not deployed'),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <FranchisePayoutSummary monthKey="2026-11" />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain('Settlement statements could not be loaded.');
    });
    expect(container.textContent).toContain('functions not deployed');
    expect(container.textContent).not.toContain('No settlement statements for this month yet.');
    expect(container.textContent).not.toContain('₹');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).toContain('Retry');

    await act(async () => root.unmount());
    container.remove();
    client.clear();
  });

  it('states BLOCKED money instead of dropping it from the headline', () => {
    const html = render([
      statement({
        // Complete=false → the outstanding is unknown; its stored net is a
        // floor, not a payable. The card used to omit it silently.
        complete: false,
        outstandingPaise: undefined,
        netPayablePaise: 1000000,
        paidStatus: 'paid',
      }),
    ]);
    expect(html).toContain('blocked (NOT included)');
    expect(html).toContain('₹10,000');
    // A blocked row is never "paid" even when a paidStatus was stamped.
    expect(html).toContain('0 paid');
    expect(html).toContain('1 unpaid');
  });

  it('shows a LEGACY combined platform fee instead of zero commission cards', () => {
    const html = render([
      statement({
        brandCommissionPaise: 0,
        brandCommissionGstPaise: 0,
        platformFeePaise: 200000,
      }),
    ]);
    expect(html).toContain('Legacy statement: combined platform fee');
    expect(html).toContain('2,000');
    expect(html).toContain('In platform fee');
  });

  it('keeps payables and collect-backs separate in the headline', () => {
    const html = render([
      statement({ outstandingPaise: 1000000, netPayablePaise: 1000000 }),
      statement({
        id: 'br_ahm_2026-11_v001',
        branchId: 'br_ahm',
        branchName: 'Burgonomics - Ahmedabad',
        outstandingPaise: -900000,
        netPayablePaise: -900000,
      }),
    ]);
    // 10,000 funded; 9,000 recovered - not a single net 1,000 headline.
    expect(html).toContain('10,000');
    expect(html).toContain('9,000 collect-back owed to the brand');
    expect(html).not.toContain('1,000 owed back');
  });
});
