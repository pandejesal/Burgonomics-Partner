/** @vitest-environment jsdom */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const makeTicket = (id: string) => ({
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
});

const state = vi.hoisted(() => ({
  ticketId: 'tkt_1',
  tickets: {} as Record<string, unknown>,
  sendMessage: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: state.ticketId }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <a href="#">{children}</a>,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', name: 'Operator', role: 'developer' } }),
}));
vi.mock('@/hooks/useTicket', () => ({
  useTicket: (tid: string) => ({
    ticket: state.tickets[tid] ?? null,
    isLoading: false,
    error: null,
    addMessage: { isPending: false, mutateAsync: state.sendMessage },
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
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (!setter) throw new Error('no value setter');
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('TicketDetailPage — double-submit & stale drafts', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  const renderPage = async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root?.render(
        <QueryClientProvider client={qc}>
          <TicketDetailPage />
        </QueryClientProvider>,
      );
    });
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    // clearAllMocks keeps implementations: the never-settling send installed
    // by the double-submit test would otherwise leak into later tests.
    state.sendMessage.mockResolvedValue(undefined);
    state.ticketId = 'tkt_1';
    state.tickets = { tkt_1: makeTicket('tkt_1'), tkt_2: makeTicket('tkt_2') };
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await renderPage();
  });

  afterEach(async () => {
    if (root) await act(async () => { root?.unmount(); });
    container.remove();
    root = null;
  });

  it('does not send a duplicate reply when Enter is pressed again while the first send is pending', async () => {
    // First send never settles: operator mashes Enter on the reply box.
    state.sendMessage.mockImplementation(() => new Promise(() => {}));
    const input = container.querySelector('input[aria-label="Reply to customer"]') as HTMLInputElement;
    await act(async () => { setValue(input, 'Working on it'); });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(state.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('clears drafts and banners when the route ticket id changes without remount', async () => {
    const notes = container.querySelector('#ticket-resolution-notes') as HTMLTextAreaElement;
    const reply = container.querySelector('input[aria-label="Reply to customer"]') as HTMLInputElement;
    await act(async () => {
      setValue(notes, 'notes meant for tkt_1 only');
      setValue(reply, 'reply meant for tkt_1 only');
    });
    expect(notes.value).toContain('tkt_1');

    state.ticketId = 'tkt_2';
    await renderPage();

    const notes2 = container.querySelector('#ticket-resolution-notes') as HTMLTextAreaElement;
    const reply2 = container.querySelector('input[aria-label="Reply to customer"]') as HTMLInputElement;
    expect(container.textContent).toContain('Incident tkt_2');
    expect(notes2.value).toBe('');
    expect(reply2.value).toBe('');
  });

  it('forwards the explicit composer mode: reply = customer, internal note = internal', async () => {
    const replyInput = () =>
      container.querySelector('input[aria-label="Reply to customer"]') as HTMLInputElement;

    await act(async () => { setValue(replyInput(), 'On it'); });
    await act(async () => {
      replyInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      // Let the send handler's await/finally settle so the in-flight ref is
      // released before the next send.
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ visibility: 'customer', text: 'On it' }),
    );

    const internalTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Internal note'),
    ) as HTMLButtonElement;
    await act(async () => { internalTab.click(); });

    expect(internalTab.getAttribute('aria-selected')).toBe('true');
    const internalInput = container.querySelector(
      'input[aria-label="Internal note (staff only)"]',
    ) as HTMLInputElement;
    expect(internalInput).toBeTruthy();
    await act(async () => { setValue(internalInput, 'Suspected fraud — do not tell customer'); });
    expect(internalInput.value).toBe('Suspected fraud — do not tell customer');
    await act(async () => {
      internalInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(state.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        visibility: 'internal',
        text: 'Suspected fraud — do not tell customer',
      }),
    );

    // After a successful send the composer resets to the customer-visible
    // default: the next message cannot silently go out as an internal note.
    const tabByLabel = (label: string) =>
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(label),
      ) as HTMLButtonElement;
    expect(tabByLabel('Reply to customer').getAttribute('aria-selected')).toBe('true');
    expect(tabByLabel('Internal note').getAttribute('aria-selected')).toBe('false');
    expect(container.querySelector('input[aria-label="Reply to customer"]')).toBeTruthy();
  });

  it('renders the ticket time in IST and says not recorded when absent', async () => {
    // The fixture has no createdAt: the header must say so, never "Recent".
    expect(container.textContent).not.toContain('Recent');
    expect(container.textContent).toContain('not recorded');

    const originalTz = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      state.tickets = {
        ...state.tickets,
        // 16:30Z is 22:00 IST: a device-clock formatter on UTC would print 16:30.
        tkt_1: {
          ...makeTicket('tkt_1'),
          createdAt: { toDate: () => new Date('2026-12-19T16:30:00.000Z') },
        },
      };
      await renderPage();
      expect(container.textContent).toContain('19 Dec 2026, 22:00');
      expect(container.textContent).not.toContain('16:30');
    } finally {
      process.env.TZ = originalTz;
    }
  });

  it('does not dispatch duplicate /tickets/resolve calls on same-frame double-click, and unlocks after settlement', async () => {
    let resolvePending!: (val: unknown) => void;
    vi.mocked(partnerFunctionsApi.resolveTicket).mockImplementationOnce(
      () => new Promise((r) => { resolvePending = r; }) as Promise<any>,
    );

    const submitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Execute Refund & Resolve'),
    ) as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();

    // Two synchronous clicks before React commits isResolving=true
    await act(async () => {
      submitBtn.click();
      submitBtn.click();
    });

    expect(partnerFunctionsApi.resolveTicket).toHaveBeenCalledTimes(1);

    // After settlement, lock is released in finally so a subsequent action works
    await act(async () => {
      resolvePending({ success: true, resolution: {} });
      await Promise.resolve();
      await Promise.resolve();
    });

    vi.mocked(partnerFunctionsApi.resolveTicket).mockResolvedValueOnce({ success: true } as any);
    await act(async () => {
      submitBtn.click();
    });
    expect(partnerFunctionsApi.resolveTicket).toHaveBeenCalledTimes(2);
  });
});
