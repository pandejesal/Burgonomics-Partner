/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * "Cash the branch holds" shows NET cash after COD hand-backs from the drawer:
 * gross `cashCollectedPaise` minus `cashRefundedTotalPaise` (clamped at zero),
 * with `cashRefundedTotalPaise` defaulting to 0 on legacy statements.
 */

vi.mock('@/config/firebase', () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
  getAppCheckToken: async () => null,
}));
vi.mock('@/core/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'usr_owner', name: 'Owner', role: 'brand_owner' as const, branchIds: [], cityIds: [] },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [{ id: 'br_surat', name: 'Burgonomics - Surat', city: 'Surat' }], isLoading: false }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/services/partnerFunctionsApi', async () => {
  const actual = await vi.importActual<any>('@/services/partnerFunctionsApi');
  return {
    ...actual,
    partnerFunctionsApi: {
      ...actual.partnerFunctionsApi,
      listSettlements: vi.fn(async () => ({ monthKey: '2026-11', statements: [] })),
    },
  };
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
    onlineCollectedPaise: 0,
    onlineRefundedPaise: 0,
    onlineNetPaise: 0,
    onlineOrders: 0,
    cashCollectedPaise: 43_200,
    cashOrders: 1,
    cashPendingOrders: 0,
    platformFeePaise: 0,
    netPayablePaise: 0,
    outstandingPaise: 0,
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

async function renderExpanded(statementData: SettlementStatement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SettlementsPage initialStatements={[statementData]} initialMonthKey="2026-11" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  const detailsButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Details');
  expect(detailsButton).toBeDefined();
  await act(async () => { detailsButton?.click(); });

  const summaryCell = [...container.querySelectorAll('td')].find(
    (td) => !td.querySelector('td') && (td.textContent ?? '').includes('Cash the branch holds:'),
  );
  const liValue = (label: string): string | null => {
    const li = [...container.querySelectorAll('li')].find((el) => {
      const span = el.querySelector('span');
      return span?.textContent === label;
    });
    return li?.querySelectorAll('span')[1]?.textContent ?? null;
  };

  return {
    summaryText: summaryCell?.textContent ?? '',
    liValue,
    cleanup: async () => {
      await act(async () => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = false;
      container.remove();
      queryClient.clear();
    },
  };
}

describe('SettlementsPage — net cash the branch holds', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows net Rs.332 on "Cash the branch holds" when Rs.100 of Rs.432 was handed back', async () => {
    const view = await renderExpanded(statement({ cashCollectedPaise: 43_200, cashRefundedTotalPaise: 10_000 }));
    try {
      expect(view.summaryText).toContain('Cash the branch holds: ₹332');
      expect(view.liValue('Cash collected (gross)')).toBe('₹432');
      expect(view.liValue('Cash handed back to customers')).toBe('-₹100');
      expect(view.liValue('Cash the branch holds')).toBe('₹332');
    } finally {
      await view.cleanup();
    }
  });

  it('falls back to legacy gross value Rs.432 when cashRefundedTotalPaise is missing', async () => {
    const legacy = statement({ cashCollectedPaise: 43_200 });
    delete legacy.cashRefundedTotalPaise;
    const view = await renderExpanded(legacy);
    try {
      expect(view.summaryText).toContain('Cash the branch holds: ₹432');
      expect(view.liValue('Cash the branch holds')).toBe('₹432');
      expect(view.liValue('Cash handed back to customers')).toBeNull();
    } finally {
      await view.cleanup();
    }
  });
});
