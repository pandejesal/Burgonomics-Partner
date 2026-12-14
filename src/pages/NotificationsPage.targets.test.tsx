// @vitest-environment jsdom
/**
 * Inbox row contract: a row with a resolvable target marks read then lands on
 * the record; the tick marks read without navigating; a row with no target is
 * not interactive at all (the old rows were plain divs with only a tick, so a
 * tap did nothing even when the notification carried a targetId).
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row {
  id: string;
  title: string;
  message: string;
  type: string;
  read: boolean;
  targetId?: string;
}

const state = vi.hoisted(() => ({
  notifications: [] as Row[],
  unreadCount: 0,
  markAsRead: vi.fn(),
}));

vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({
    notifications: state.notifications,
    unreadCount: state.unreadCount,
    isLoading: false,
    isReadError: false,
    readFailCopy: 'Notifications could not be read.',
    markAsRead: { mutate: state.markAsRead, isPending: false },
    markAllAsRead: { mutate: vi.fn(), isPending: false, isError: false, error: null },
  }),
}));

import { NotificationsPage } from './NotificationsPage';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function row(overrides: Partial<Row> & Pick<Row, 'id'>): Row {
  return {
    title: `Title ${overrides.id}`,
    message: `Body ${overrides.id}`,
    type: 'system',
    read: true,
    ...overrides,
  };
}

async function mountInbox() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/notifications']}>
        <Routes>
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/orders/:id" element={<div>order route</div>} />
          <Route path="/tickets/:id" element={<div>ticket route</div>} />
        </Routes>
      </MemoryRouter>,
    );
  });
}

function rowEl(id: string): HTMLElement | null {
  return container!.querySelector(`[data-notification-id="${id}"]`);
}

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

beforeEach(() => {
  state.notifications = [
    row({ id: 'n_order', type: 'order', targetId: 'ord_1', read: false }),
    row({ id: 'n_ticket', type: 'ticket', targetId: 'tkt_1', read: true }),
    row({ id: 'n_system', type: 'system', read: false }),
  ];
  state.unreadCount = 2;
  state.markAsRead.mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe('NotificationsPage row targets', () => {
  it('marks an unread targeted row read and navigates to its record', async () => {
    await mountInbox();
    await click(rowEl('n_order'));
    expect(state.markAsRead).toHaveBeenCalledWith('n_order');
    expect(container!.textContent).toContain('order route');
  });

  it('navigates an already-read targeted row without re-marking it', async () => {
    await mountInbox();
    await click(rowEl('n_ticket'));
    expect(state.markAsRead).not.toHaveBeenCalled();
    expect(container!.textContent).toContain('ticket route');
  });

  it('the tick button marks read and stops the row navigation', async () => {
    await mountInbox();
    await click(rowEl('n_order')!.querySelector('button'));
    expect(state.markAsRead).toHaveBeenCalledWith('n_order');
    expect(container!.textContent).toContain('Notifications & Operational Alerts');
    expect(container!.textContent).not.toContain('order route');
  });

  it('renders a targetless row non-interactive: no button role, no navigation, no mark-read', async () => {
    await mountInbox();
    const targetless = rowEl('n_system');
    expect(targetless).not.toBeNull();
    expect(targetless!.getAttribute('role')).toBeNull();
    expect(targetless!.getAttribute('tabindex')).toBeNull();
    await click(targetless);
    expect(state.markAsRead).not.toHaveBeenCalled();
    expect(container!.textContent).toContain('Notifications & Operational Alerts');
  });

  it('only targeted rows are keyboard/pointer activatable', async () => {
    await mountInbox();
    const interactive = [...container!.querySelectorAll('[data-notification-id][role="button"]')].map(
      (el) => el.getAttribute('data-notification-id'),
    );
    expect(interactive.sort()).toEqual(['n_order', 'n_ticket']);
  });
});
