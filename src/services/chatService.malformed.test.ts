/**
 * Malformed-doc sanitisation contract: rules pin participant identity only,
 * so a participant can store non-string text/createdAt/orderId. The read
 * path must neutralise those instead of crashing every viewer of /chat.
 * Only the Firebase boundary is faked; chatService runs for real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatThread, UserRole } from '@/types';

const firestore = vi.hoisted(() => ({
  collection: vi.fn((..._a: unknown[]) => ({ __ref: 'collection' })),
  doc: vi.fn((..._a: unknown[]) => ({ __ref: 'doc' })),
  query: vi.fn((..._a: unknown[]) => ({ __ref: 'query' })),
  where: vi.fn((..._a: unknown[]) => ({ __ref: 'where' })),
  orderBy: vi.fn((..._a: unknown[]) => ({ __ref: 'orderBy' })),
  limit: vi.fn((..._a: unknown[]) => ({ __ref: 'limit' })),
  onSnapshot: vi.fn(),
  addDoc: vi.fn((): void => { throw new Error('no writes in read test'); }),
  setDoc: vi.fn((): void => { throw new Error('no writes in read test'); }),
  updateDoc: vi.fn((): void => { throw new Error('no writes in read test'); }),
  getDoc: vi.fn((): void => { throw new Error('no writes in read test'); }),
  Timestamp: {
    now: () => ({ toMillis: () => 0, toDate: () => new Date(0) }),
    fromMillis: (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) }),
  },
}));
vi.mock('firebase/firestore', () => firestore);
vi.mock('@/config/firebase', () => ({ db: { __ref: 'db' }, app: {}, auth: {} }));

const { chatService, sanitizeChatMessage, sanitizeChatThread } = await import('./chatService');

const validTs = { toMillis: () => 1700000000000, toDate: () => new Date(1700000000000) };

function fireData(docs: Array<Record<string, unknown>>): void {
  const call = firestore.onSnapshot.mock.calls[firestore.onSnapshot.mock.calls.length - 1];
  (call[1] as (s: { docs: Array<{ id: string; data: () => unknown }> }) => void)({
    docs: docs.map((data, i) => ({ id: `doc_${i}`, data: () => data })),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  firestore.onSnapshot.mockImplementation(() => vi.fn());
});
afterEach(() => vi.restoreAllMocks());

describe('malformed messages via subscribeToMessages', () => {
  it('neutralises non-string text/sender, throwing createdAt, bad attachments and imageUrl', () => {
    const onMessages = vi.fn<(m: ChatMessage[]) => void>();
    chatService.subscribeToMessages('thread_a', onMessages, vi.fn());
    fireData([
      {
        text: { evil: true },
        senderId: 42,
        senderName: ['x'],
        senderRole: 'bogus',
        chatId: 7,
        createdAt: {
          toMillis: () => { throw new Error('boom'); },
          toDate: () => { throw new Error('boom'); },
        },
        imageUrl: 123,
        readBy: 'usr_1',
        orderReference: { orderId: 999, customerName: {}, total: '₹5', status: 1 },
        ticketReference: { ticketId: { id: 't' }, title: [], priority: null },
      },
    ]);
    const [m] = onMessages.mock.calls[0][0];
    expect(m.id).toBe('doc_0');
    expect(m.text).toBe('');
    expect(m.senderId).toBe('');
    expect(m.senderName).toBe('');
    expect(m.senderRole).toBe('branch_staff');
    expect(m.chatId).toBe('thread_a');
    expect(m.createdAt.toMillis()).toBe(0);
    expect(m.createdAt.toDate().getTime()).toBe(0);
    expect(m.orderReference).toBeUndefined();
    expect(m.ticketReference).toBeUndefined();
    expect(m.imageUrl).toBeUndefined();
    expect(m.readBy).toEqual([]);
  });

  it('keeps string-id attachments but neutralises their other bad fields', () => {
    const msg = sanitizeChatMessage('m1', {
      text: 'hi',
      senderId: 'u1',
      senderName: 'Asha',
      senderRole: 'brand_owner',
      createdAt: 'yesterday',
      orderReference: { orderId: 'ord_123456', customerName: { x: 1 }, total: 'lots', status: 9 },
      ticketReference: { ticketId: 'tkt_654321', title: 5, priority: {} },
      readBy: ['u1', 2, null, 'u2'],
    });
    expect(msg.createdAt.toDate().getTime()).toBe(0);
    expect(msg.orderReference).toEqual({ orderId: 'ord_123456', customerName: '', total: 0, status: '' });
    expect(msg.ticketReference).toEqual({ ticketId: 'tkt_654321', title: '', priority: '' });
    expect(msg.readBy).toEqual(['u1', 'u2']);
    expect(msg.text).toBe('hi');
    expect(msg.senderRole).toBe('brand_owner');
  });

  it('preserves a fully valid message untouched', () => {
    const msg = sanitizeChatMessage('m2', {
      text: 'ok',
      senderId: 'u1',
      senderName: 'Asha',
      senderRole: 'support',
      chatId: 'thread_a',
      createdAt: validTs,
      imageUrl: 'https://example.test/a.png',
      orderReference: { orderId: 'ord_1', customerName: 'Dee', total: 249, status: 'pending' },
    });
    expect(msg.text).toBe('ok');
    expect(msg.createdAt.toMillis()).toBe(1700000000000);
    expect(msg.imageUrl).toContain('example.test');
    expect(msg.orderReference?.total).toBe(249);
  });

  it('tolerates non-object doc data', () => {
    expect(sanitizeChatMessage('m3', null).text).toBe('');
    expect(sanitizeChatMessage('m4', 'nope').senderName).toBe('');
  });
});

describe('malformed threads via subscribeToThreads', () => {
  it('neutralises non-string title/preview/branch, mixed participants and bad timestamps', () => {
    const onThreads = vi.fn<(t: ChatThread[]) => void>();
    chatService.subscribeToThreads('usr_1', 'branch_staff' as UserRole, [], onThreads, vi.fn());
    fireData([
      {
        type: 'weird',
        title: 42,
        branchId: {},
        branchName: ['Surat'],
        participantIds: ['u1', 3, null, 'u2'],
        participantNames: { u1: 'Asha', u2: 5, u3: 'Raj' },
        lastMessageText: { body: 'hi' },
        lastMessageSender: 7,
        lastMessageAt: 'now-ish',
        unreadCount: '3',
        createdAt: 123,
        updatedAt: { toMillis: () => { throw new Error('x'); }, toDate: () => new Date(NaN) },
      },
    ]);
    const [t] = onThreads.mock.calls[0][0];
    expect(t.title).toBe('');
    expect(t.type).toBe('direct_dm');
    expect(t.branchId).toBeUndefined();
    expect(t.branchName).toBeUndefined();
    expect(t.participantIds).toEqual(['u1', 'u2']);
    expect(t.participantNames).toEqual({ u1: 'Asha', u3: 'Raj' });
    expect(t.lastMessageText).toBeUndefined();
    expect(t.lastMessageSender).toBeUndefined();
    expect(t.unreadCount).toBeUndefined();
    expect(t.lastMessageAt?.toMillis()).toBe(0);
    expect(t.createdAt.toDate().getTime()).toBe(0);
  });

  it('preserves a valid thread and its updatedAt', () => {
    const t = sanitizeChatThread('th1', {
      type: 'branch_channel',
      title: 'Surat Operations',
      branchId: 'branch_1',
      branchName: 'Surat',
      participantIds: ['u1'],
      participantNames: { u1: 'Asha' },
      lastMessageText: 'ready',
      lastMessageSender: 'Asha',
      lastMessageAt: validTs,
      unreadCount: 2,
      createdAt: validTs,
      updatedAt: validTs,
    });
    expect(t.title).toBe('Surat Operations');
    expect(t.lastMessageText).toBe('ready');
    // Client unread badge/mark-read is not implemented in rules or server;
    // unused unreadCount is intentionally not parsed onto ChatThread.
    expect(t.unreadCount).toBeUndefined();
    expect(t.createdAt.toMillis()).toBe(1700000000000);
    expect((t as ChatThread & { updatedAt?: { toMillis: () => number } }).updatedAt?.toMillis()).toBe(1700000000000);
  });
});

  it('refuses reference ids that would navigate somewhere other than the entity', () => {
    // The rules admit ANY reference payload from a participant, and the card
    // builds `/orders/{id}` / `/tickets/{id}` from it. A traversal/scheme id
    // must drop the card, not become a working in-app lure.
    const m = sanitizeChatMessage('m1', {
      chatId: 'c1',
      senderId: 'u1',
      text: 'look',
      orderReference: { orderId: '../../admin/refunds', customerName: 'A', total: 5, status: 'x' },
      ticketReference: { ticketId: 'javascript:alert(1)', title: 't', priority: 'p' },
    });
    expect(m.orderReference).toBeUndefined();
    expect(m.ticketReference).toBeUndefined();
  });
