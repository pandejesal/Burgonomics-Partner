import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock('@/core/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'usr_01', name: 'Support Operator', role: 'developer' } }),
}));

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMocks }));

const apiMocks = vi.hoisted(() => ({ escalateTicket: vi.fn(), resolveTicket: vi.fn() }));
vi.mock('@/services/partnerFunctionsApi', () => ({ partnerFunctionsApi: apiMocks }));

vi.mock('@/components/tickets/RaiseTicketModal', () => ({ RaiseTicketModal: () => null }));

type EscalateHandler = (ticket: Ticket) => Promise<void>;
let capturedOnQuickEscalate: EscalateHandler | null = null;
vi.mock('@/features/tickets', () => ({
  TicketQueueTable: (props: { onQuickEscalate: EscalateHandler }) => {
    capturedOnQuickEscalate = props.onQuickEscalate;
    return null;
  },
  TicketResolutionModal: () => null,
}));

import { TicketsPage } from './TicketsPage';
import { normalizeSupportTicketDoc, normalizeTicketDoc } from '@/utils/ticketContract';
import type { Ticket } from '@/types';

const tickets: Ticket[] = [
  normalizeSupportTicketDoc('tkt_l1', {
    title: 'Missing peri peri dip',
    status: 'open',
    category: 'wrong_item',
    assignedTo: { tier: 'branch' },
  }),
  normalizeSupportTicketDoc('tkt_l2', {
    title: 'Payment deducted twice',
    status: 'escalated',
    category: 'payment_issue',
    assignedTo: { tier: 'brand_support' },
  }),
  normalizeSupportTicketDoc('tkt_l3', {
    title: 'POS timeout',
    status: 'escalated',
    category: 'food_quality',
    assignedTo: { tier: 'developer_team' },
  }),
  normalizeTicketDoc('tkt_closed', {
    title: 'Resolved complaint',
    status: 'resolved',
    category: 'late_delivery',
    assignedTo: { tier: 'branch' },
  }),
];

function renderPage(): string {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TicketsPage initialTickets={tickets} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('TicketsPage queue UX defects', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedOnQuickEscalate = null;
    apiMocks.escalateTicket.mockResolvedValue({ success: true });
  });

  it('announces the filtered ticket count in a polite live region', () => {
    const html = renderPage();
    // Default "All Active" tab: 3 of 4 tickets are active.
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Showing 3 of 4 tickets');
  });

  it('ignores a duplicate in-flight escalation for the same ticket, then allows the next one', async () => {
    renderPage();
    expect(capturedOnQuickEscalate).toBeTypeOf('function');

    let release!: (value: { success: boolean }) => void;
    const gate = new Promise<{ success: boolean }>((resolve) => {
      release = resolve;
    });
    apiMocks.escalateTicket.mockImplementationOnce(() => gate);

    const l1Ticket = tickets[0];
    const first = capturedOnQuickEscalate!(l1Ticket);
    const duplicate = capturedOnQuickEscalate!(l1Ticket);
    expect(apiMocks.escalateTicket).toHaveBeenCalledTimes(1);

    release({ success: true });
    await Promise.all([first, duplicate]);
    expect(toastMocks.success).toHaveBeenCalledTimes(1);

    // Guard is released in finally: a later, deliberate escalation goes through.
    await capturedOnQuickEscalate!(l1Ticket);
    expect(apiMocks.escalateTicket).toHaveBeenCalledTimes(2);
  });
});
