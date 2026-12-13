/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Regression tests for two settlement defects:
 * 1. Stale payment target: an open "Record payment" form kept its snapshot
 *    amount and stayed open after the balance changed / settled to zero.
 * 2. Ledger totals: split-only statements (no stored cash-commission /
 *    platform-fee total) totalled to zero instead of commission + GST.
 */

vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {}, getAppCheckToken: async () => null }));
vi.mock('@/core/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));

const authState = vi.hoisted(() => ({
  user: { id: 'usr_owner', name: 'Owner', role: 'brand_owner' as const, branchIds: [] as string[], cityIds: [] as string[] },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => authState }));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [{ id: 'br_surat', name: 'Burgonomics - Surat', city: 'Surat' }], isLoading: false }),
}));
const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMocks }));
const apiMocks = vi.hoisted(() => ({
  generateSettlementStatement: vi.fn(async () => ({ id: 'x', version: 2 })),
  listSettlements: vi.fn(async () => ({ monthKey: '2026-11', statements: [] })),
  markSettlementPaid: vi.fn(async () => ({ statement: {}, reused: false })),
  exportSettlementsCsv: vi.fn(async () => ({ text: '"Statement ID"', filename: 'settlements-2026-11.csv' })),
}));
vi.mock('@/services/partnerFunctionsApi', async () => {
  const actual = await vi.importActual<any>('@/services/partnerFunctionsApi');
  return { ...actual, partnerFunctionsApi: { ...actual.partnerFunctionsApi, ...apiMocks } };
});

import { SettlementsPage } from '../../pages/SettlementsPage';
import { settlementTotals, type SettlementStatement } from './index';

function statement(over: Partial<SettlementStatement> = {}): SettlementStatement {
  return {
    id: 'br_surat_2026-11_v001', branchId: 'br_surat', branchName: 'Burgonomics - Surat',
    monthKey: '2026-11', version: 1, currency: 'INR',
    onlineCollectedPaise: 1300000, onlineRefundedPaise: 20000, onlineNetPaise: 1280000, onlineOrders: 40,
    cashCollectedPaise: 500000, cashOrders: 12, cashPendingOrders: 0,
    platformFeePaise: 200000, netPayablePaise: 1080000, outstandingPaise: 1080000,
    ledgerSchema: 1, complete: true, current: true, branchOwes: false,
    feeApplicable: true, paidStatus: 'unpaid', paidAtMs: null, paymentReference: null,
    payments: [], generatedAtMs: 0, ...over,
  };
}

describe('settlementTotals — split-only statements', () => {
  it('derives the cash-commission total from the split when no stored total exists', () => {
    const totals = settlementTotals([statement({
      cashCommissionPaise: 22500, cashCommissionGstPaise: 4050, cashCommissionTotalPaise: undefined,
    })]);
    expect(totals.cashCommissionTotalPaise).toBe(26550);
  });

  it('never double-counts when both the split and the stored total exist', () => {
    const totals = settlementTotals([statement({
      cashCommissionPaise: 22500, cashCommissionGstPaise: 4050, cashCommissionTotalPaise: 26550,
    })]);
    expect(totals.cashCommissionTotalPaise).toBe(26550);
  });

  it('derives the platform fee from the online split when no stored fee exists', () => {
    const totals = settlementTotals([statement({
      platformFeePaise: undefined as unknown as number,
      brandCommissionPaise: 169492, brandCommissionGstPaise: 30508,
    })]);
    expect(totals.feePaise).toBe(200000);
  });
});

describe('SettlementsPage — stale payment target', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.user = { ...authState.user, role: 'brand_owner' };
  });

  async function renderPage(container: HTMLDivElement, root: ReturnType<typeof createRoot>, queryClient: QueryClient, statements: SettlementStatement[]) {
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}><MemoryRouter>
        <SettlementsPage initialStatements={statements} initialMonthKey="2026-11" />
      </MemoryRouter></QueryClientProvider>,
    ));
    void container;
  }

  it('shows the current balance in the form and closes it once settled to zero', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await renderPage(container, root, queryClient, [statement()]);
      const open = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Mark as paid'));
      await act(async () => { open?.click(); });
      expect(container.querySelector('#record-payment-title')?.textContent).toContain('₹10,800');

      // Balance drops (e.g. part-paid elsewhere): title must follow, not the snapshot.
      await renderPage(container, root, queryClient, [statement({ outstandingPaise: 680000, paidStatus: 'unpaid' })]);
      expect(container.querySelector('#record-payment-title')?.textContent).toContain('₹6,800');
      expect(container.querySelector('#record-payment-title')?.textContent).not.toContain('₹10,800');

      // Fully settled elsewhere: the form must close, not linger at a stale amount.
      await renderPage(container, root, queryClient, [statement({ outstandingPaise: 0, paidStatus: 'paid', paymentReference: 'UTR-DONE' })]);
      expect(container.querySelector('#record-payment-title')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });
});
