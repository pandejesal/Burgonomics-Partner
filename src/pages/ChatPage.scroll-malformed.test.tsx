/** @vitest-environment jsdom */
/**
 * Regression tests for two ChatPage defects:
 *  1. Auto-scroll yanked the log to the bottom (smoothly, even on a room
 *     switch) on every messages snapshot, destroying the reading position of
 *     an operator scrolled up in history.
 *  2. Non-array `threads`/`messages` from the hook boundary crashed render
 *     at the unguarded `.length` reads, despite the per-item malformed guards.
 * Only the hook boundary is faked; the page renders for real.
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
const scrollSpy = vi.fn();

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

const msg = (id: string, senderId: string, text: string) => ({
  id, chatId: 'thread_a', senderId, senderName: 'Raj', senderRole: 'support',
  text, createdAt: 'just-a-string',
});

async function renderPage(): Promise<void> {
  await act(async () => {
    root.render(<MemoryRouter><ChatPage /></MemoryRouter>);
  });
}

function logElement(): HTMLElement {
  const el = container.querySelector<HTMLElement>('[role="log"]');
  if (!el) throw new Error('message log not rendered');
  return el;
}

/** Park the log far from / at its tail and fire the scroll event React listens to. */
async function setScrollPosition(scrollTop: number): Promise<void> {
  const el = logElement();
  Object.defineProperties(el, {
    scrollHeight: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 200 },
  });
  el.scrollTop = scrollTop;
  await act(async () => {
    el.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
}

beforeEach(() => {
  scrollSpy.mockClear();
  Element.prototype.scrollIntoView = scrollSpy;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('ChatPage scroll position', () => {
  it('jumps instantly on room load, preserves a scrolled-up position, then follows the tail again', async () => {
    const first = msg('m1', 'usr_other', 'first');
    setState({ messages: [first] });
    await renderPage();
    // First load of a room: instant jump, not a smooth scroll through history.
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'auto' });
    scrollSpy.mockClear();

    // Operator scrolls up to read history; an incoming message must not yank them down.
    await setScrollPosition(0);
    setState({ messages: [first, msg('m2', 'usr_other', 'second')] });
    await renderPage();
    expect(scrollSpy).not.toHaveBeenCalled();

    // Their own message lands: reveal it even from the scrolled-up position.
    setState({ messages: [first, msg('m2', 'usr_other', 'second'), msg('m3', 'usr_op', 'mine')] });
    await renderPage();
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth' });
    scrollSpy.mockClear();

    // Back near the tail: incoming messages follow again.
    await setScrollPosition(800);
    setState({
      messages: [first, msg('m2', 'usr_other', 'second'), msg('m3', 'usr_op', 'mine'), msg('m4', 'usr_other', 'fourth')],
    });
    await renderPage();
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth' });
    scrollSpy.mockClear();

    // Switching rooms jumps instantly again.
    setState({ activeThreadId: 'thread_b', messages: [msg('m9', 'usr_other', 'other room')] });
    await renderPage();
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'auto' });
  });
});

describe('ChatPage malformed collections', () => {
  it('renders instead of crashing when threads/messages are not arrays', async () => {
    setState({ threads: null, messages: null });
    await renderPage();
    const text = container.textContent ?? '';
    expect(text).toContain('No active conversations found.');
    expect(text).toContain('Welcome to Direct message');
  });
});
