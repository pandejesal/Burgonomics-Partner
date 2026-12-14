// @vitest-environment jsdom
/**
 * F21 — the ticket reply path has NO client-side timeline fallback.
 *
 * The old fallback appended `message_added` to the ticket document's `timeline`
 * array whenever the server route failed. It re-derived `actorRole` from the
 * session store (still a client assertion, still spoofable in the sense that
 * nothing the server verifies backs it), skipped notifications, and for
 * support/regional_manager attempted a write the rules deny — turning one
 * failure into two, the second of them a permission error.
 *
 * The contract now: a rejected send stays rejected, nothing is written to either
 * collection, and the caller is told the draft is kept.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = vi.hoisted(() => ({
  role: 'support' as string,
  updateDoc: vi.fn(async (_ref: unknown, _data: unknown) => undefined),
  setDoc: vi.fn(async (_ref: unknown, _data: unknown, _opts?: unknown) => undefined),
  sendTicketMessage: vi.fn(async (_payload: unknown) => {
    throw new Error('permission-denied');
  }),
  errorToast: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
  // The ticket screen reads its ticket through this hook. The reply cases below
  // drive the REAL useTicket mutation, so they only need a renderable ticket.
  useQuery: (options: { queryKey?: unknown[] }) =>
    options?.queryKey?.[0] === 'ticket'
      ? {
          data: {
            id: 'tkt_1',
            ticketNumber: 'TICK-0001',
            status: 'open',
            title: 'Burger missing from delivery order',
            message: 'Customer says the burger was missing.',
            branchId: 'branch_1',
            branchName: 'Branch One',
            raisedById: 'cust_1',
            raisedByName: 'Customer',
            assignedTo: { tier: 'branch' },
            timeline: [],
            attachments: [],
          },
          isLoading: false,
          error: null,
        }
      : { data: null, isLoading: false, error: null },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: (options: any) => ({
    mutateAsync: (vars: any) => options.mutationFn(vars),
    isPending: false,
  }),
}));
vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, path: string, id: string) => ({ path, id }),
  getDoc: vi.fn(async () => ({ exists: () => false })),
  updateDoc: state.updateDoc,
  setDoc: state.setDoc,
  collection: (_db: unknown, path: string) => ({ path }),
  arrayUnion: (value: unknown) => value,
  Timestamp: { now: () => ({}) },
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { sendTicketMessage: state.sendTicketMessage },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign(() => ({ user: { role: state.role } }), {
    getState: () => ({ user: { role: state.role } }),
  }),
}));
vi.mock('sonner', () => ({
  toast: {
    error: state.errorToast,
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

import { canWriteTicketTimelineDirectly } from '@/core/auth/routePolicy';
import { useTicket } from '@/hooks/useTicket';
import { TicketDetailPage } from '@/pages/TicketDetailPage';

const DRAFT_KEPT = /draft is kept/i;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  state.role = 'support';
  state.updateDoc.mockClear();
  state.setDoc.mockClear();
  state.sendTicketMessage.mockClear();
  state.errorToast.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

describe('useTicket.addMessage — no direct-timeline fallback, for any role', () => {
  it('still documents which roles the RULES would admit a direct write for', () => {
    // The capability predicate stays pinned even though nothing exercises it:
    // if a future path reintroduces a direct write, it must not offer it to
    // support/regional_manager.
    expect(canWriteTicketTimelineDirectly('brand_owner')).toBe(true);
    expect(canWriteTicketTimelineDirectly('developer')).toBe(true);
    expect(canWriteTicketTimelineDirectly('branch_owner')).toBe(true);
    expect(canWriteTicketTimelineDirectly('branch_staff')).toBe(true);
    expect(canWriteTicketTimelineDirectly('support')).toBe(false);
    expect(canWriteTicketTimelineDirectly('regional_manager')).toBe(false);
  });

  for (const role of ['support', 'regional_manager', 'branch_staff', 'branch_owner']) {
    it(`rejects instead of writing a timeline entry when the server fails (${role})`, async () => {
      state.role = role;
      const { addMessage } = useTicket('tkt_1');

      await expect(
        addMessage.mutateAsync({ text: 'typed reply', authorName: 'Someone' })
      ).rejects.toThrow(DRAFT_KEPT);

      expect(state.sendTicketMessage).toHaveBeenCalledTimes(1);
      // Neither collection may receive a client-authored timeline entry.
      expect(state.updateDoc).not.toHaveBeenCalled();
      expect(state.setDoc).not.toHaveBeenCalled();
    });
  }

  it('keeps the server failure as the cause instead of swallowing it', async () => {
    const { addMessage } = useTicket('tkt_1');

    await expect(
      addMessage.mutateAsync({ text: 'typed reply', authorName: 'Support' })
    ).rejects.toMatchObject({
      message: expect.stringMatching(DRAFT_KEPT),
      cause: expect.objectContaining({ message: 'permission-denied' }),
    });
  });

  it('returns the server result untouched when the send succeeds', async () => {
    const serverEvent = { action: 'message_added', message: 'typed reply', actorRole: 'support' };
    state.sendTicketMessage.mockResolvedValueOnce(serverEvent);
    const { addMessage } = useTicket('tkt_1');

    await expect(
      addMessage.mutateAsync({ text: 'typed reply', authorName: 'Support' })
    ).resolves.toEqual(serverEvent);
    expect(state.updateDoc).not.toHaveBeenCalled();
    expect(state.setDoc).not.toHaveBeenCalled();
  });
});

describe('the ticket screen keeps the typed draft when a send rejects', () => {
  async function renderPage() {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/tickets/tkt_1']}>
          <Routes>
            <Route path="/tickets/:id" element={<TicketDetailPage />} />
          </Routes>
        </MemoryRouter>
      );
    });
  }

  function replyInput(): HTMLInputElement {
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Reply to customer"]'
    );
    expect(input).not.toBeNull();
    return input!;
  }

  async function typeDraft(value: string) {
    const input = replyInput();
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )!.set!;
    await act(async () => {
      setValue.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function sendDraft() {
    const send = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Send'
    );
    expect(send).toBeDefined();
    await act(async () => {
      send!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // Let the async handler (await + catch) settle before asserting.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('keeps the typed reply when the send rejects', async () => {
    await renderPage();
    await typeDraft('typed reply');

    await sendDraft();

    // The server refused: the draft is still in the box for a retry …
    expect(replyInput().value).toBe('typed reply');
    // … and the operator is told so, instead of a silent no-op.
    expect(state.errorToast).toHaveBeenCalledWith(
      'Reply NOT sent.',
      expect.objectContaining({ description: expect.stringMatching(DRAFT_KEPT) })
    );
  });

  it('clears the typed reply once the send resolves', async () => {
    state.sendTicketMessage.mockResolvedValueOnce({ action: 'message_added' });
    await renderPage();
    await typeDraft('typed reply');

    await sendDraft();

    expect(state.sendTicketMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ticketId: 'tkt_1', text: 'typed reply' })
    );
    expect(replyInput().value).toBe('');
    expect(state.errorToast).not.toHaveBeenCalled();
  });
});
