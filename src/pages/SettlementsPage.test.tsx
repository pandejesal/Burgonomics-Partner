/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Settlements screen (owner decision 2026-11-20; commission model confirmed
 * by Aditya Dave on 2026-12-07).
 *
 * Each branch statement shows: online money collected centrally, cash the
 * branch already holds, online commission + GST, the 2.36% gateway fee, cash
 * commission + GST, and the net payable — read from the stored statement, never
 * re-derived. The tests below pin that the new fee lines are display-only.
 */

vi.mock('@/config/firebase', () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
  getAppCheckToken: async () => null,
}));

vi.mock('@/core/config/firebase', () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));

const authState = vi.hoisted(() => ({
  user: { id: 'usr_owner', name: 'Owner', role: 'brand_owner' as const, branchIds: [] as string[], cityIds: [] as string[] },
}));

const branchState = vi.hoisted(() => ({
  branches: [
    { id: 'br_surat', name: 'Burgonomics - Surat', city: 'Surat' },
    { id: 'br_ahm', name: 'Burgonomics - Ahmedabad', city: 'Ahmedabad' },
  ] as Array<{ id: string; name: string; city: string }>,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
  isFetching: false,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => authState,
}));

// The branch list feeds the generate buttons; a real Firestore read would make
// the render network-dependent, so it is stubbed with two branches.
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: branchState.branches,
    isLoading: false,
    isFetching: branchState.isFetching,
    isError: branchState.isError,
    error: branchState.error,
    refetch: branchState.refetch,
  }),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: toastMocks }));

const apiMocks = vi.hoisted(() => ({
  generateSettlementStatement: vi.fn(async () => ({ id: 'br_a_2026-11_v002', version: 2 })),
  listSettlements: vi.fn(async () => ({ monthKey: '2026-11', statements: [] })),
  markSettlementPaid: vi.fn(async () => ({ statement: {}, reused: false })),
  exportSettlementsCsv: vi.fn(async () => ({ text: '"Statement ID"', filename: 'settlements-2026-11.csv' })),
}));

vi.mock('@/services/partnerFunctionsApi', async () => {
  const actual = await vi.importActual<any>('@/services/partnerFunctionsApi');
  return { ...actual, partnerFunctionsApi: { ...actual.partnerFunctionsApi, ...apiMocks } };
});

import { SettlementsPage } from './SettlementsPage';
import type { SettlementStatement } from '@/features/settlements';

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
    onlineOrders: 40,
    cashCollectedPaise: 500000,
    cashOrders: 12,
    cashPendingOrders: 1,
    platformFeePaise: 200000,
    netPayablePaise: 1080000,
    outstandingPaise: over.netPayablePaise ?? 1080000,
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

function renderWithClient(statements: SettlementStatement[], role?: string) {
  if (role) authState.user = { ...authState.user, role: role as any };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SettlementsPage initialStatements={statements} initialMonthKey="2026-11" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('SettlementsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.user = { ...authState.user, role: 'brand_owner' };
    branchState.isError = false;
    branchState.error = null;
    branchState.isFetching = false;
  });

  it('shows the online money, the single fee line and the net payable per branch', () => {
    const html = renderWithClient([statement()]);

    expect(html).toContain('Burgonomics - Surat');
    // Online net ₹12,800, one fee line ₹2,000, net payable ₹10,800.
    expect(html).toContain('₹12,800');
    expect(html).toContain('₹2,000');
    expect(html).toContain('₹10,800');
    expect(html).toContain('Payable to branch');
    // The commission column is labelled as ONLINE commission.
    expect(html).toContain('Online commission');
    // Cash is shown as information and is NOT part of the payable.
    expect(html).toContain('₹5,000');
    expect(html).toContain('Cash');
    expect(html).not.toContain('₹15,800');
  });

  it('shows the branch owing the brand when the fee exceeds the online money', () => {
    const html = renderWithClient([
      statement({
        id: 'br_new_2026-11_v001',
        branchId: 'br_new',
        branchName: 'New outlet',
        onlineCollectedPaise: 0,
        onlineRefundedPaise: 0,
        onlineNetPaise: 0,
        onlineOrders: 0,
        cashCollectedPaise: 0,
        cashOrders: 0,
        netPayablePaise: -200000,
        branchOwes: true,
      }),
    ]);
    expect(html).toContain('New outlet');
    expect(html).toContain('-₹2,000');
    expect(html).toContain('Branch owes brand');
  });

  it('says so when there are no statements, and never fakes a zero', () => {
    const html = renderWithClient([]);
    expect(html).toContain('No settlement statements');
    // No branch totals are invented for an empty month.
    expect(html).not.toContain('All branches');
  });

  it('offers generation and mark-as-paid to a brand role', () => {
    const html = renderWithClient([statement()]);
    expect(html).toContain('Mark as paid');
    expect(html).toContain('Generate');
  });

  it.each([{ outstandingPaise: 0 }, { complete: false }, { current: false }, { ledgerSchema: 0 }])('no payout for %j', (fields) => {
    const html = renderWithClient([statement(fields)]);
    expect(html).not.toContain('Mark as paid');
    expect(html).not.toContain('Record additional payment');
  });

  it('treats a negative outstanding on a non-negative net as a collect-back', () => {
    // The brand already paid more than the revised net (regeneration/refund):
    // this is money to COLLECT BACK, not a branch debt (M6).
    const html = renderWithClient([
      statement({ netPayablePaise: 500000, outstandingPaise: -5000, branchOwes: false }),
    ]);
    expect(html).toContain('-₹50');
    expect(html).toContain('Collect-back');
    expect(html).not.toContain('brand owes');
    expect(html).not.toContain('Branch owes brand');
    expect(html).toContain('Mark as paid');
    expect(html).not.toContain('₹10,800');
  });

  it('keeps "Branch owes brand" when the server says the net payable is negative', () => {
    const html = renderWithClient([
      statement({ netPayablePaise: -200000, outstandingPaise: -200000, branchOwes: true }),
    ]);
    expect(html).toContain('Branch owes brand');
    expect(html).toContain('₹2,000');
    expect(html).not.toContain('Collect-back');
  });

  it('reports gross, refunds, payable and manual collection separately in the footer', () => {
    const html = renderWithClient([statement(), statement({ id: 'other', branchId: 'other', onlineCollectedPaise: 0, onlineRefundedPaise: 0, onlineNetPaise: 0, outstandingPaise: -600000 })]);
    const footer = html.split('<tfoot')[1].split('</tfoot>')[0];
    expect(footer).toContain('₹13,000');
    expect(footer).toContain('₹200');
    expect(footer).toContain('₹10,800');
    expect(footer).toContain('₹6,000');
    expect(footer).toContain('Owes brand');
  });

  it('names the blocking captures instead of only saying "Blocked"', () => {
    const html = renderWithClient([statement({ complete: false, unresolvedCaptures: 2 })]);
    expect(html).toContain('Blocked');
    expect(html).toContain('2 captures need brand review');
    // A blocked month is never offered for payment.
    expect(html).not.toContain('Mark as paid');
  });

  it('submits only the collection amount actually entered for a part payment', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const click = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text))?.click();
    const change = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => root.render(<QueryClientProvider client={queryClient}><MemoryRouter>
        <SettlementsPage initialStatements={[statement({ outstandingPaise: -200000 })]} initialMonthKey="2026-11" />
      </MemoryRouter></QueryClientProvider>));
      await act(async () => { click('Mark as paid'); });
      const amount = [...container.querySelectorAll('label')].find(l => l.textContent?.includes('Actual amount (₹)'))?.querySelector('input');
      expect(amount).toBeDefined();
      await act(async () => { change(amount!, '321.45'); change(container.querySelector('input[maxlength="120"]')!, 'UTR-PART'); });
      await act(async () => { click('Record payment'); });
      expect(apiMocks.markSettlementPaid).toHaveBeenCalledWith(expect.objectContaining({ reference: 'UTR-PART', settledNetPaise: -32145 }));
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });

  it('does not reopen a stale pending row after a fresh open supersedes it', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const markPaidButtons = () =>
      [...container.querySelectorAll('button')].filter((b) => b.textContent?.includes('Mark as paid'));
    const clickText = (text: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))?.click();
    const change = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const referenceInput = () => container.querySelector('input[maxlength="120"]') as HTMLInputElement;
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      const ahmedabad = statement({
        id: 'br_ahm_2026-11_v001',
        branchId: 'br_ahm',
        branchName: 'Burgonomics - Ahmedabad',
      });
      await act(async () => root.render(<QueryClientProvider client={queryClient}><MemoryRouter>
        <SettlementsPage initialStatements={[statement(), ahmedabad]} initialMonthKey="2026-11" />
      </MemoryRouter></QueryClientProvider>));
      // Rows sort Ahmedabad first. Open it, dirty it, then click Surat:
      // deferred as pending.
      await act(async () => { markPaidButtons()[0]?.click(); });
      await act(async () => { change(referenceInput(), 'UTR-1'); });
      await act(async () => { markPaidButtons()[1]?.click(); });
      expect(container.textContent).toContain('will be discarded');
      expect(container.textContent).toContain('Record payment · Burgonomics - Ahmedabad');
      // Clear back to pristine and open Ahmedabad again: this fresh open
      // must drop the stale pending Surat target.
      await act(async () => { change(referenceInput(), ''); });
      await act(async () => { markPaidButtons()[0]?.click(); });
      expect(container.textContent).toContain('Record payment · Burgonomics - Ahmedabad');
      expect(container.textContent).not.toContain('will be discarded');
      // Dirty again and discard: the form closes, Surat does not reopen.
      await act(async () => { change(referenceInput(), 'UTR-2'); });
      await act(async () => { clickText('Cancel'); });
      await act(async () => { clickText('Discard entry'); });
      expect(container.textContent).not.toContain('Record payment');
      expect(container.textContent).not.toContain('will be discarded');
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });

  it('shows only the load error, not the empty state, when listing fails', async () => {
    apiMocks.listSettlements.mockRejectedValueOnce(new Error('list boom'));
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => root.render(<QueryClientProvider client={queryClient}><MemoryRouter>
        <SettlementsPage initialMonthKey="2026-11" />
      </MemoryRouter></QueryClientProvider>));
      for (let i = 0; i < 20 && !container.textContent?.includes('could not be loaded'); i += 1) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      }
      const text = container.textContent ?? '';
      expect(text).toContain('Settlements could not be loaded');
      expect(text).toContain('list boom');
      expect(text).not.toContain('No settlement statements');
      expect(text).not.toContain('Generate statement');
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });

  it('never presents a failed outlet read as no branches: unavailable + Retry instead', () => {
    branchState.isError = true;
    branchState.error = new Error('branches down');

    const emptyMonth = renderWithClient([]);
    expect(emptyMonth).toContain('Outlet list unavailable');
    expect(emptyMonth).toContain('branches down');
    expect(emptyMonth).toContain('Retry');
    expect(emptyMonth).not.toContain('Generate statement ·');

    const withStatement = renderWithClient([statement()]);
    expect(withStatement).toContain('Outlet list unavailable');
    expect(withStatement).toContain('new statement version cannot be generated');
  });

  it('expands to the stored commission split and recovered cash courier, never double-deducting', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const click = (text: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))?.click();
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <MemoryRouter>
              <SettlementsPage
                initialStatements={[
                  statement({
                    brandCommissionPaise: 169492,
                    brandCommissionGstPaise: 30508,
                    courierFeePaise: 30000,
                    cashCourierFeePaise: 4500,
                    outstandingPaise: 1080000,
                  }),
                ]}
                initialMonthKey="2026-11"
              />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await act(async () => {
        click('Details');
      });
      const text = container.textContent ?? '';

      // platformFeePaise (200000 = commission + GST) is shown as its stored split.
      expect(text).toContain('Online commission (5%)');
      expect(text).toContain('GST on online commission (18%)');
      expect(text).toContain('₹1,694.92');
      expect(text).toContain('₹305.08');
      expect(text).not.toContain('Commission for this month');
      expect(text).not.toContain('Online commission + GST');

      // Both courier streams are visible; the cash one is informational.
      expect(text).toContain('Customer courier fee retained');
      expect(text).toContain('₹300');
      expect(text).toContain('Cash courier recovered');
      expect(text).toContain('₹45');

      // The payable is the stored outstanding — the ₹45 is NOT deducted again.
      expect(text).toContain('₹10,800');
      expect(text).not.toContain('₹10,755');
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });

  it('details show the gateway fee and the cash & counter UPI commission split, never re-deducting', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const click = (text: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))?.click();
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <MemoryRouter>
              <SettlementsPage
                initialStatements={[
                  statement({
                    // Confirmed 2026-12-07 model: the server already folded
                    // these into the stored outstanding.
                    gatewayFeePaise: 30272,
                    cashCommissionBasePaise: 450000,
                    cashCommissionPaise: 22500,
                    cashCommissionGstPaise: 4050,
                    cashCommissionTotalPaise: 26550,
                    outstandingPaise: 1080000,
                  }),
                ]}
                initialMonthKey="2026-11"
              />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await act(async () => {
        click('Details');
      });
      const text = container.textContent ?? '';

      expect(text).toContain('Gateway fee (2.36%)');
      expect(text).toContain('₹302.72');
      expect(text).toContain('Cash & counter UPI commission (5%)');
      expect(text).toContain('₹225');
      expect(text).toContain('GST on cash & counter UPI commission (18%)');
      expect(text).toContain('₹40.50');
      expect(text).toContain('billed on ₹4,500 of pre-GST');
      expect(text).toContain('completed cash and counter-UPI sales');

      // The payable is the stored outstanding: the new lines are not deducted again.
      expect(text).toContain('₹10,800');
      expect(text).not.toContain('₹10,231.78');
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });

  it('falls back to the stored cash-commission total when the split is absent', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const click = (text: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))?.click();
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <MemoryRouter>
              <SettlementsPage
                initialStatements={[
                  statement({ cashCommissionTotalPaise: 26550, outstandingPaise: 1080000 }),
                ]}
                initialMonthKey="2026-11"
              />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await act(async () => {
        click('Details');
      });
      const text = container.textContent ?? '';

      expect(text).toContain('Cash & counter UPI commission (5% + GST)');
      expect(text).toContain('₹265.50');
      expect(text).not.toContain('GST on cash & counter UPI commission');
      expect(text).toContain('₹10,800');
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });

  it('details name the branch as the one returning a collect-back amount', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const click = (text: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))?.click();
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <MemoryRouter>
              <SettlementsPage
                initialStatements={[
                  statement({ netPayablePaise: 500000, outstandingPaise: -5000, branchOwes: false }),
                ]}
                initialMonthKey="2026-11"
              />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await act(async () => {
        click('Details');
      });
      const text = container.textContent ?? '';

      expect(text).toContain('Collect-back: brand paid above the revised net');
      expect(text).toContain('branch returns this amount');
      expect(text).toContain('-₹50');
      expect(text).not.toContain('Branch owes brand');
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });

  it('hides generation and mark-as-paid from a branch owner (read-only view)', () => {
    const html = renderWithClient([statement()], 'branch_owner');
    expect(html).toContain('Burgonomics - Surat');
    expect(html).not.toContain('Mark as paid');
    expect(html).not.toContain('Generate statement');
  });

  it('refuses the screen outright for a support account', () => {
    const html = renderWithClient([statement()], 'support');
    expect(html).toContain('Not available');
    expect(html).not.toContain('Mark as paid');
  });
});
