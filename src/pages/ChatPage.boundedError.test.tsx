/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'usr_op', role: 'branch_owner', branchIds: ['branch_1'] },
  }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [], isLoading: false }),
}));
vi.mock('@/components/chat/AttachReferenceModal', () => ({
  AttachReferenceModal: () => null,
}));
const chatState: Record<string, unknown> = {};
vi.mock('@/hooks/useChats', () => ({ useChats: () => chatState }));

const THREADS_RAW = 'permission-denied project-secret-threads C:\\secret\\threads';
const MESSAGES_RAW = 'unavailable project-secret-messages C:\\secret\\messages';
const timestamp = { toMillis: () => 0, toDate: () => new Date(0) };
const thread = {
  id: 'thread_a', type: 'branch_channel' as const, title: 'Surat Operations',
  participantIds: [], participantNames: {}, createdAt: timestamp,
};

const { ChatPage } = await import('./ChatPage');

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Object.assign(chatState, {
    threads: [thread], activeThreadId: 'thread_a', setActiveThreadId: vi.fn(),
    activeThread: thread, messages: [], loadingThreads: false, loadingMessages: false,
    messagesSynced: false, retryingThreads: false, retryingMessages: false,
    authorizationScopeKey: null, threadsError: THREADS_RAW, messagesError: MESSAGES_RAW,
    retryThreads: vi.fn(), retryMessages: vi.fn(),
    sendMessage: vi.fn(async () => ({ status: 'sent' as const, messageId: 'm1' })),
    createOrOpenBranchChannel: vi.fn(),
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('ChatPage bounded error copy', () => {
  it('renders generic copy, never raw errors, and console-logs the raw errors', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      root.render(<MemoryRouter><ChatPage /></MemoryRouter>);
    });
    const text = container.textContent ?? '';
    expect(text).not.toContain(THREADS_RAW);
    expect(text).not.toContain(MESSAGES_RAW);
    expect(text).not.toContain('project-secret-threads');
    expect(text).not.toContain('project-secret-messages');
    expect(text).toContain('You do not have permission to view rooms for this account. Ask an admin for access.');
    expect(text).toContain('Live updates for this room could not be refreshed. Check your connection and try again.');
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('threads load failed'), THREADS_RAW);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('messages load failed'), MESSAGES_RAW);
  });
});
