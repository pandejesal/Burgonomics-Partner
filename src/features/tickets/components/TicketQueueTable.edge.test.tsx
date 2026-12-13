import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { TicketQueueTable } from './TicketQueueTable';
import type { Ticket } from '@/types';

const base = {
  branchId: 'b1',
  raisedById: 'u1',
  raisedByRole: 'customer',
  category: 'app_bug',
  priority: 'high',
  message: 'real message',
  status: 'open',
  createdAt: { toDate: () => new Date(), toMillis: () => Date.now() },
  updatedAt: { toDate: () => new Date(), toMillis: () => Date.now() },
} as unknown as Ticket;

function render(tickets: Ticket[]): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <TicketQueueTable
        tickets={tickets}
        onOpenResolveModal={() => {}}
        onQuickEscalate={() => {}}
      />
    </MemoryRouter>,
  );
}

describe('TicketQueueTable edge cases', () => {
  it('whitespace-only title falls back to subject/message, never a blank link', () => {
    const html = render([
      { ...base, id: 'tkt_blank1', title: '   ', message: '  Payment failed twice  ' } as Ticket,
      { ...base, id: 'tkt_blank2', title: ' ', message: '   ' } as Ticket,
    ]);
    expect(html).toContain('Payment failed twice');
    expect(html).toContain('>Support Ticket</a>');
    expect(html).not.toContain('href="/tickets/tkt_blank1">   <');
  });

  it('truncated huge title/customer name expose full text via title attribute', () => {
    const longTitle = 'Broken checkout '.repeat(30).trim();
    const html = render([
      { ...base, id: 'tkt_long1', title: longTitle, customerName: 'A '.repeat(60) } as Ticket,
    ]);
    expect(html).toContain(`title="${longTitle}"`);
  });

  it('icon-only detail link has an accessible name including the ticket code', () => {
    const html = render([{ ...base, id: 'tkt_abc123', title: 'Refund stuck' } as Ticket]);
    expect(html).toContain('aria-label="View details for ticket ABC123"');
  });

  it('empty queue still renders clear-filters affordance when provided', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <TicketQueueTable
          tickets={[]}
          onOpenResolveModal={() => {}}
          onQuickEscalate={() => {}}
          onClearFilters={() => {}}
        />
      </MemoryRouter>,
    );
    expect(html).toContain('Support Queue All Clear!');
    expect(html).toContain('Clear filters');
  });
});
