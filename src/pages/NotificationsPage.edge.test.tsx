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
}));

vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({
    notifications: state.notifications,
    unreadCount: state.unreadCount,
    isLoading: false,
    isReadError: false,
    readFailCopy: 'Notifications could not be read.',
    markAsRead: { mutate: vi.fn(), isPending: false },
    markAllAsRead: { mutate: vi.fn(), isPending: false, isError: false, error: null },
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
});
