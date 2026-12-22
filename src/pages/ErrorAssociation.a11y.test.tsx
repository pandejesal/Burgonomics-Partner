/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/useTicket', () => ({
  useTicket: () => ({
    ticket: {
      id: 'ticket-1',
      status: 'open',
      category: 'refund',
      branchId: 'branch-1',
      orderId: 'order-1',
      title: 'Refund please',
      message: 'Wrong item delivered.',
      timeline: [],
    },
    isLoading: false,
    error: null,
    addMessage: { mutateAsync: vi.fn(), isPending: false },
  }),
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { name: 'Staff', role: 'branch_owner' } }),
}));
vi.mock('@/hooks/useRefundableBalance', () => ({
  useRefundableBalance: () => ({ balance: null, isLoading: false }),
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    resolveTicket: vi.fn(),
    escalateTicket: vi.fn(),
    resolveNote: vi.fn(),
    resolveTicketNote: vi.fn(),
  },
}));
vi.mock('@/components/tickets/TicketEvidence', () => ({
  TicketEvidence: () => null,
}));

import { RiderAssignmentModal } from '../features/delivery/components/RiderAssignmentModal';
import { TicketDetailPage } from './TicketDetailPage';

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function mount(ui: React.ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(ui));
  return host;
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('raw-input error associations (partner)', () => {
  it('ties the rider phone error to the phone input on an invalid submit', async () => {
    await mount(
      <RiderAssignmentModal
        order={{ id: 'order-123456' } as any}
        isOpen
        onClose={vi.fn()}
        onConfirmAssign={vi.fn()}
      />
    );
    const phone = host!.querySelector<HTMLInputElement>('#rider-phone')!;
    expect(phone.getAttribute('aria-invalid')).toBe('false');
    expect(phone.getAttribute('aria-describedby')).toBeNull();

    setInputValue(host!.querySelector<HTMLInputElement>('#rider-name')!, 'Rahul Dave');
    await act(async () => {
      host!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(phone.getAttribute('aria-invalid')).toBe('true');
    expect(phone.getAttribute('aria-describedby')).toBe('rider-phone-error');
    expect(document.getElementById('rider-phone-error')?.textContent).toContain('valid 10-digit');
  });

  it('ties the partial-refund error to the refund amount input', async () => {
    await mount(
      <MemoryRouter initialEntries={['/tickets/ticket-1']}>
        <Routes>
          <Route path="/tickets/:id" element={<TicketDetailPage />} />
        </Routes>
      </MemoryRouter>
    );
    const radios = host!.querySelectorAll<HTMLInputElement>('input[name="refundType"]');
    await act(async () => radios[1].click());

    const amount = host!.querySelector<HTMLInputElement>('input[aria-label="Partial refund amount in rupees"]')!;
    expect(amount).not.toBeNull();
    await act(async () => setInputValue(amount, 'abc'));

    expect(amount.getAttribute('aria-invalid')).toBe('true');
    expect(amount.getAttribute('aria-describedby')).toBe('partial-refund-error');
    expect(document.getElementById('partial-refund-error')?.textContent).toContain('whole-rupee');
  });
});
