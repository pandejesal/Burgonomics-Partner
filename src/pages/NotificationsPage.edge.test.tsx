// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { id: string; title: string; message: string; type: string; read: boolean }

const state = vi.hoisted(() => ({
  notifications: [] as Row[],
  unreadCount: 0,
  unreadCountDegraded: false,
  inboxTotal: undefined as number | undefined,
  markAllIsError: false,
  markAllError: null as unknown,
}));

vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({
    notifications: state.notifications,
    unreadCount: state.unreadCount,
    unreadCountDegraded: state.unreadCountDegraded,
    inboxTotal: state.inboxTotal,
    inboxLimit: 50,
    inboxCapped:
      state.inboxTotal !== undefined && state.inboxTotal > state.notifications.length,
    isLoading: false,
    isReadError: false,
    readFailCopy: 'Notifications could not be read.',
    markAsRead: { mutate: vi.fn(), isPending: false },
    markAllAsRead: {
      mutate: vi.fn(),
      isPending: false,
      isError: state.markAllIsError,
      error: state.markAllError,
    },
  }),
}));

import { NotificationsPage } from './NotificationsPage';

let container: HTMLDivElement;
let root: Root;

function buttonByText(text: string): HTMLButtonElement {
  const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!btn) throw new Error(`button not found: ${text}`);
  return btn;
}

function click(text: string) {
  act(() => { buttonByText(text).dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

function row(id: string, type: string, read: boolean): Row {
  return { id, title: `Title ${id}`, message: `Body ${id}`, type, read };
}

beforeEach(() => {
  state.notifications = [row('n1', 'order', true)];
  state.unreadCount = 0;
  state.unreadCountDegraded = false;
  state.inboxTotal = undefined;
  state.markAllIsError = false;
  state.markAllError = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

describe('NotificationsPage edge cases', () => {
  it('uses the hook server unread count, not the capped displayed list', () => {
    // Displayed (capped) list is all read, but server reports 73 unread >
    // 50 limit; badge and Mark-all must reflect the server total.
    state.unreadCount = 73;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });
    expect(container.textContent).toContain('73 New');
    expect(buttonByText('Mark all as read')).toBeDefined();
  });

  it('labels the All tab with the whole-inbox total and discloses the window', () => {
    state.notifications = Array.from({ length: 50 }, (_, i) => row(`n${i}`, 'order', i % 2 === 0));
    state.inboxTotal = 51;
    state.unreadCount = 25;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });

    const allTab = buttonByText('All');
    expect(allTab.textContent).toContain('51');
    // The 50-row window must never be printed as the total.
    expect(allTab.textContent).not.toContain('(50)');
    expect(container.textContent).toContain('Showing the newest 50 of 51 notifications');
  });

  it('exposes the active filter tab via aria-pressed', () => {
    expect(buttonByText('All').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('Orders').getAttribute('aria-pressed')).toBe('false');
    click('Orders');
    expect(buttonByText('Orders').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('All').getAttribute('aria-pressed')).toBe('false');
  });

  it('filtered-empty does not claim all caught up and offers Show all recovery', () => {
    click('Tickets');
    expect(container.textContent).not.toContain('All Caught Up!');
    expect(container.textContent).toContain('No notifications in this category');
    click('Show all notifications');
    expect(container.textContent).toContain('Title n1');
  });

  it('truly empty inbox still shows All Caught Up with no recovery button', () => {
    state.notifications = [];
    state.unreadCount = 0;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });
    expect(container.textContent).toContain('All Caught Up!');
    expect(container.textContent).not.toContain('Show all notifications');
  });

  it('a partial mark-all failure says some rows may still be unread, not "nothing"', () => {
    state.markAllIsError = true;
    state.markAllError = new Error(
      'Partial failure: marked 2 of 3 notifications as read; 1 could not be marked read: permission-denied',
    );
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });
    expect(container.textContent).toContain('Partial failure');
    expect(container.textContent).toContain('Some notifications may still be unread.');
    expect(container.textContent).not.toContain('Nothing was marked read.');
  });

  it('a total mark-all failure keeps the plain "Nothing was marked read" sentence', () => {
    state.markAllIsError = true;
    state.markAllError = new Error('permission-denied');
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });
    expect(container.textContent).toContain('Nothing was marked read.');
    expect(container.textContent).not.toContain('Some notifications may still be unread.');
  });

  it('renders "Time not recorded" for a notification without createdAt', () => {
    state.notifications = [row('n_no_time', 'system', true)];
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });
    expect(container.textContent).toContain('Time not recorded');
    expect(container.textContent).not.toContain('Just now');
  });

  it('keeps "Recent" only when a timestamp existed but threw while formatting', () => {
    state.notifications = [
      {
        ...row('n_bad_time', 'system', true),
        createdAt: {
          toDate: () => {
            throw new Error('unreadable timestamp');
          },
        },
      } as unknown as Row,
    ];
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });
    expect(container.textContent).toContain('Recent');
  });

  it('marks the unread badge as a lower bound when the server count is degraded', () => {
    state.unreadCount = 7;
    state.unreadCountDegraded = true;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });
    expect(container.textContent).toContain('7+ New');
  });

  it('discloses a possible cap when the count aggregate failed and the window is full', () => {
    // W17-R3-02: inboxTotal undefined used to turn the cap notice off, so a
    // 50-row window was presented as the inbox with no disclosure.
    state.notifications = Array.from({ length: 50 }, (_, i) => row(`n${i}`, 'order', true));
    state.inboxTotal = undefined;
    state.unreadCount = 0;
    state.unreadCountDegraded = true;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });

    expect(container.textContent).toContain(
      'Showing the newest 50 notifications. The inbox may hold more',
    );
    expect(container.textContent).toContain('total unavailable');
    // The window is a lower bound, never printed as the total.
    expect(buttonByText('All').textContent).toContain('50+');
  });

  it('does not claim a cap when the count aggregate failed but the window is short', () => {
    state.notifications = Array.from({ length: 3 }, (_, i) => row(`n${i}`, 'order', true));
    state.inboxTotal = undefined;
    state.unreadCount = 0;
    state.unreadCountDegraded = true;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });

    expect(container.textContent).not.toContain('The inbox may hold more');
    expect(buttonByText('All').textContent).toContain('(3)');
  });

  it('keeps the existing cap notice (with the real total) when the count is available', () => {
    state.notifications = Array.from({ length: 50 }, (_, i) => row(`n${i}`, 'order', true));
    state.inboxTotal = 80;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });

    expect(container.textContent).toContain('Showing the newest 50 of 80 notifications');
    expect(container.textContent).not.toContain('total unavailable');
  });

  it('keeps a degraded unread indicator when a failed count falls back to zero', () => {
    // W17-R3-03: an all-read capped window + failed aggregate yields 0, which
    // used to render as "nothing unread" with no marker at all.
    state.unreadCount = 0;
    state.unreadCountDegraded = true;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });

    expect(container.textContent).toContain('Unread count unavailable');
    expect(container.textContent).not.toContain('0 New');
  });

  it('renders no unread indicator for a proven zero', () => {
    state.unreadCount = 0;
    state.unreadCountDegraded = false;
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });

    expect(container.textContent).not.toContain('Unread count unavailable');
    expect(container.textContent).not.toContain('0 New');
  });

  it('a fully-failed mark-all says nothing was marked, not that some may remain', () => {
    // W17-R3-04: 0 of 3 marked used to be reported through the "partial"
    // branch, telling staff some rows might be read when none were.
    state.markAllIsError = true;
    state.markAllError = new Error(
      'No notifications could be marked read: 0 of 3 were marked read; 3 failed: permission-denied',
    );
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });

    expect(container.textContent).toContain('Nothing was marked read.');
    expect(container.textContent).not.toContain('Some notifications may still be unread.');
  });

  it('treats a legacy "Partial failure: marked 0 of" message as a total failure too', () => {
    state.markAllIsError = true;
    state.markAllError = new Error(
      'Partial failure: marked 0 of 3 notifications as read; 3 could not be marked read: permission-denied',
    );
    act(() => { root.render(<MemoryRouter><NotificationsPage /></MemoryRouter>); });

    expect(container.textContent).toContain('Nothing was marked read.');
    expect(container.textContent).not.toContain('Some notifications may still be unread.');
  });
});
