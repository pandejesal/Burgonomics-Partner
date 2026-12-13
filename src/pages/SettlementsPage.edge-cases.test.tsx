/** @vitest-environment jsdom */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {}, getAppCheckToken: async () => null }));
vi.mock('@/core/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
const authState = vi.hoisted(() => ({ user: { id: 'u1', name: 'Owner', role: 'brand_owner' as const, branchIds: [] as string[], cityIds: [] as string[] } }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => authState }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [], isLoading: false }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const apiMocks = vi.hoisted(() => ({
  generateSettlementStatement: vi.fn(async () => null),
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
    id: 'br1_2026-11_v001', branchId: 'br1', branchName: 'Outlet One', monthKey: '2026-11', version: 1,
    currency: 'INR', onlineCollectedPaise: 1300000, onlineRefundedPaise: 20000, onlineNetPaise: 1280000,
    onlineOrders: 40, cashCollectedPaise: 0, cashOrders: 0, cashPendingOrders: 0, platformFeePaise: 200000,
    netPayablePaise: 1080000, outstandingPaise: 1080000, ledgerSchema: 1, current: true, complete: true,
    branchOwes: false, feeApplicable: true, paidStatus: 'unpaid', paidAtMs: null, paymentReference: null,
    payments: [], generatedAtMs: 0, ...over,
  };
}

function render(statements: SettlementStatement[]): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}><MemoryRouter>
      <SettlementsPage initialStatements={statements} initialMonthKey="2026-11" />
    </MemoryRouter></QueryClientProvider>,
  );
}

describe('SettlementsPage edge cases', () => {
  beforeEach(() => vi.clearAllMocks());

  it('names a truncated scan as the reason a statement is blocked', () => {
    const html = render([statement({ ordersTruncated: true })]);
    expect(html).toContain('Blocked');
    expect(html).toContain('Order scan truncated — amount unknown');
    expect(html).not.toContain('Mark as paid');
  });

  it('distinguishes blocked payable from blocked owed-to-brand in the footer', () => {
    const html = render([
      statement(),
      statement({ id: 'br2_2026-11_v001', branchId: 'br2', branchName: 'Outlet Two', netPayablePaise: 500000, outstandingPaise: 500000, complete: false }),
      statement({ id: 'br3_2026-11_v001', branchId: 'br3', branchName: 'Outlet Three', netPayablePaise: -700000, outstandingPaise: -700000, branchOwes: true, complete: false }),
    ]);
    const footer = html.split('<tfoot')[1].split('</tfoot>')[0];
    expect(footer).toContain('₹5,000 payable blocked / unknown');
    expect(footer).toContain('₹7,000 owed to brand blocked / unknown');
  });
});
