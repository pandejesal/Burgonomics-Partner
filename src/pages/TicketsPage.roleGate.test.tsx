import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ role: 'developer' as string }));

vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock('@/core/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'usr_01', name: 'Operator', role: h.role } }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { escalateTicket: vi.fn(), resolveTicket: vi.fn(), resolveTicketNote: vi.fn() },
}));
vi.mock('@/components/tickets/RaiseTicketModal', () => ({ RaiseTicketModal: () => null }));

import { TicketsPage } from './TicketsPage';
import { normalizeSupportTicketDoc } from '@/utils/ticketContract';
import type { Ticket } from '@/types';

const tickets: Ticket[] = [
  normalizeSupportTicketDoc('tkt_l1', {
    title: 'Missing dip',
    status: 'open',
    category: 'wrong_item',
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

describe('TicketsPage role gate', () => {
  it.each(['brand_owner', 'developer', 'support', 'branch_owner'] as const)(
    'shows Resolve and Escalate actions for allowed role %s',
    (role) => {
      h.role = role;
      const html = renderPage();
      expect(html).toContain('>Resolve</button>');
      expect(html).toContain('>Escalate</button>');
    },
  );

  it('shows Escalate but no Resolve/refund action for branch_staff', () => {
    h.role = 'branch_staff';
    const html = renderPage();
    expect(html).not.toContain('>Resolve</button>');
    expect(html).toContain('>Escalate</button>');
  });

  it.each(['regional_manager', 'customer'])(
    'shows neither ticket write action for %s',
    (role) => {
      h.role = role;
      const html = renderPage();
      expect(html).not.toContain('>Resolve</button>');
      expect(html).not.toContain('>Escalate</button>');
    },
  );
});
