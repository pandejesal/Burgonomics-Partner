/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {}, getAppCheckToken: async () => null }));
vi.mock('@/core/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));

const authState = vi.hoisted(() => ({
  user: { id: 'usr_owner', name: 'Owner', role: 'brand_owner' as const, branchIds: [] as string[], cityIds: [] as string[] },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => authState }));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [{ id: 'br_surat', name: 'Burgonomics - Surat' }], isLoading: false }),
}));

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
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
    id: 'br_surat_2026-11_v001', branchId: 'br_surat', branchName: 'Burgonomics - Surat',
    monthKey: '2026-11', version: 1, currency: 'INR',
    onlineCollectedPaise: 1300000, onlineRefundedPaise: 20000, onlineNetPaise: 1280000, onlineOrders: 40,
    cashCollectedPaise: 500000, cashOrders: 12, cashPendingOrders: 0, platformFeePaise: 200000,
    netPayablePaise: 1080000, outstandingPaise: 1080000, ledgerSchema: 1, complete: true, current: true,
    branchOwes: false, feeApplicable: true, paidStatus: 'unpaid', paidAtMs: null, paymentReference: null,
    payments: [], generatedAtMs: 0, ...over,
  };
}

async function mountForm(container: HTMLDivElement, over: Partial<SettlementStatement> = {}) {
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => root.render(
    <QueryClientProvider client={queryClient}><MemoryRouter>
      <SettlementsPage initialStatements={[statement(over)]} initialMonthKey="2026-11" />
    </MemoryRouter></QueryClientProvider>,
  ));
  const click = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))?.click();
  const change = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await act(async () => { click('Mark as paid'); });
  return { root, queryClient, env, click, change };
}

describe('SettlementsPage finance validation', () => {
  beforeEach(() => { vi.clearAllMocks(); authState.user = { ...authState.user, role: 'brand_owner' }; });

  it('refuses an amount above the outstanding balance without calling the API', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const { root, queryClient, env, click, change } = await mountForm(container);
    try {
      const amount = container.querySelector('input[type="number"]') as HTMLInputElement;
      expect(amount.getAttribute('max')).toBe('10800.00');
      await act(async () => {
        change(amount, '99999');
        change(container.querySelector('input[maxlength="120"]') as HTMLInputElement, 'UTR-OVER');
      });
      await act(async () => { click('Record payment'); });
      expect(apiMocks.markSettlementPaid).not.toHaveBeenCalled();
      expect(toastMocks.error).toHaveBeenCalledWith(
        expect.stringContaining('more than the ₹10,800 outstanding'),
        expect.objectContaining({ description: expect.stringContaining('up to the outstanding balance') }),
      );
      // The form stays open so the operator can correct the amount.
      expect(container.textContent).toContain('Record payment');
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });

  it('refuses a future paid date without calling the API', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const { root, queryClient, env, click, change } = await mountForm(container, { outstandingPaise: -200000, branchOwes: true });
    try {
      const date = container.querySelector('input[type="date"]') as HTMLInputElement;
      expect(date.getAttribute('max')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      await act(async () => {
        change(date, '2999-01-01');
        change(container.querySelector('input[maxlength="120"]') as HTMLInputElement, 'UTR-FUTURE');
      });
      await act(async () => { click('Record payment'); });
      expect(apiMocks.markSettlementPaid).not.toHaveBeenCalled();
      expect(toastMocks.error).toHaveBeenCalledWith(
        'Enter a real paid date — today or earlier.',
        expect.objectContaining({ description: expect.stringContaining('Nothing was recorded') }),
      );
    } finally {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    }
  });
});
