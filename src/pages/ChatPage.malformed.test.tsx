/** @vitest-environment jsdom */
/**
 * ChatPage must not crash on malformed stored docs (rules pin identity only):
 * non-string text/title/sender, throwing/string createdAt, and attachments
 * with non-string ids must render as safe fallbacks. Only the hook boundary
 * is faked; the page renders for real.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'usr_op', name: 'Op', email: 'op@x.test', role: 'branch_owner', branchIds: ['b1'], cityIds: [] },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [], isLoading: false }) }));
vi.mock('@/components/chat/AttachReferenceModal', () => ({ AttachReferenceModal: () => null }));
const chatState: Record<string, unknown> = {};
vi.mock('@/hooks/useChats', () => ({ useChats: () => chatState }));

const { ChatPage } = await import('./ChatPage');

let root: Root;
let container: HTMLDivElement;

function setState(overrides: Record<string, unknown>): void {
  for (const k of Object.keys(chatState)) delete chatState[k];
  Object.assign(chatState, {
    threads: [], activeThreadId: 'thread_a', setActiveThreadId: vi.fn(),
    activeThread: undefined, messages: [], loadingThreads: false, loadingMessages: false,
    messagesSynced: true, retryingThreads: false, retryingMessages: false,
    authorizationScopeKey: null, threadsError: null, messagesError: null,
    retryThreads: vi.fn(), retryMessages: vi.fn(),
    sendMessage: vi.fn(async () => ({ status: 'sent', messageId: 'm' })),
    createOrOpenBranchChannel: vi.fn(), ...overrides,
  });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('ChatPage with malformed docs', () => {
  it('renders fallbacks instead of crashing on object text, throwing timestamps and bad attachments', async () => {
    const badThread = {
      id: 'thread_a', type: 'branch_channel', title: { x: 1 }, branchName: ['Surat'],
      participantIds: [], participantNames: {},
      lastMessageText: { body: 'hi' }, lastMessageSender: 9,
      lastMessageAt: { toDate: () => { throw new Error('boom'); } },
      createdAt: 'never',
    };
    const badMessage = {
      id: 'msg_bad', chatId: 'thread_a', senderId: 'usr_other', senderName: ['Eve'],
      senderRole: 'brand_owner', text: { html: '<b>x</b>' },
      createdAt: { toDate: () => { throw new Error('boom'); } },
      imageUrl: 42,
      orderReference: { orderId: 12345, customerName: {}, total: 'lots', status: 1 },
      ticketReference: { ticketId: { id: 't' }, title: [], priority: null },
    };
    const goodIdBadFields = {
      id: 'msg_mixed', chatId: 'thread_a', senderId: 'usr_other', senderName: 'Raj',
      senderRole: 'support', text: 'see attached',
      createdAt: 'just-a-string',
      orderReference: { orderId: 'ord_987654', customerName: { x: 1 }, total: 'lots', status: 5 },
      ticketReference: { ticketId: 'tkt_111222', title: 3, priority: {} },
    };
    setState({ threads: [badThread], activeThread: badThread, messages: [badMessage, goodIdBadFields] });
    await act(async () => {
      root.render(<MemoryRouter><ChatPage /></MemoryRouter>);
    });
    const text = container.textContent ?? '';
    // Thread fallback label + message fallback, no crash, no object children.
    expect(text).toContain('Branch channel');
    expect(text).toContain('Unknown sender');
    expect(text).toContain('Just now');
    expect(text).toContain('see attached');
    // String-id attachments render safely with neutralised fields.
    expect(text).toContain('Order #987654');
    expect(text).toContain('Ticket #111222');
    expect(text).toContain('₹0');
    // Bad-id attachments are dropped entirely: no links to bogus ids.
    expect(container.querySelector('a[href="/orders/12345"]')).toBeNull();
    expect(container.querySelectorAll('img')).toHaveLength(0);
  });
});
