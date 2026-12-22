/**
 * TicketDetailPage role gate: resolution tabs and submit follow the server
 * resolve/resolveNote vs escalate role matrices. branch_staff may escalate but
 * not resolve/refund; regional_manager gets no write controls; allowed roles
 * keep the full panel.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  role: 'developer' as string,
  ticketId: 'tkt_1',
}));

const makeTicket = (id: string) =>
  ({
    id,
    ticketNumber: id.toUpperCase(),
    title: `Incident ${id}`,
    status: 'open',
    category: 'wrong_item',
    branchId: 'branch_1',
    branchName: 'Surat',
    orderId: 'ord_1',
    message: 'Something went wrong',
    raisedById: 'cust_1',
    raisedByName: 'Customer',
    assignedTo: { tier: 'branch' },
    timeline: [],
    createdAt: undefined,
  }) as any;

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: state.ticketId }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <a href="#">{children}</a>,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', name: 'Operator', role: state.role } }),
}));
vi.mock('@/hooks/useTicket', () => ({
  useTicket: (tid: string) => ({
    ticket: makeTicket(tid),
    isLoading: false,
    error: null,
    addMessage: { isPending: false, mutateAsync: vi.fn() },
  }),
}));
vi.mock('@/hooks/useRefundableBalance', () => ({
  useRefundableBalance: () => ({ balance: null, isLoading: false, unavailable: true }),
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    resolveTicket: vi.fn(async () => ({ success: true })),
    escalateTicket: vi.fn(async () => ({ success: true })),
    resolveTicketNote: vi.fn(async () => ({ success: true })),
  },
}));
vi.mock('@/components/tickets/TicketEvidence', () => ({ TicketEvidence: () => null }));

import { TicketDetailPage } from './TicketDetailPage';

let container: HTMLDivElement;
let root: Root | null = null;

async function mountPage(role: string) {
  state.role = role;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <TicketDetailPage />
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  state.ticketId = 'tkt_1';
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

describe('TicketDetailPage role gate', () => {
  it.each(['brand_owner', 'developer', 'support', 'branch_owner'] as const)(
    'keeps the full resolution panel for allowed role %s',
    async (role) => {
      await mountPage(role);
      const text = container.textContent ?? '';
      expect(text).toContain('Refund & Settle');
      expect(text).toContain('Goodwill Voucher');
      expect(text).toContain('Escalate to Brand (Tier 2)');
      expect(text).toContain('Escalate to Dev (Tier 3)');
      expect(text).toContain('Standard Resolve');
      expect(text).toContain('Execute Refund & Resolve');
    },
  );

  it('offers escalation only (no refund/standard resolve) to branch_staff', async () => {
    await mountPage('branch_staff');
    const text = container.textContent ?? '';
    expect(text).not.toContain('Refund & Settle');
    expect(text).not.toContain('Goodwill Voucher');
    expect(text).not.toContain('Standard Resolve');
    expect(text).not.toContain('Execute Refund & Resolve');
    expect(text).toContain('Escalate to Brand (Tier 2)');
    expect(text).toContain('Escalate to Dev (Tier 3)');
    expect(text).toContain('Confirm Escalation to Brand Support');
  });

  it.each(['regional_manager', 'customer'])(
    'renders no ticket write actions for %s',
    async (role) => {
      await mountPage(role);
      const text = container.textContent ?? '';
      expect(text).toContain(
        'Read-only: your role can view this ticket but cannot resolve, refund, or escalate it.',
      );
      expect(text).not.toContain('Refund & Settle');
      expect(text).not.toContain('Standard Resolve');
      expect(text).not.toContain('Escalate to Brand (Tier 2)');
      expect(text).not.toContain('Ticket resolution');
      expect(container.querySelector('#ticket-resolution-notes')).toBeNull();
    },
  );
});
