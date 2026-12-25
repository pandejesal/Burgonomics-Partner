// @vitest-environment jsdom
/**
 * W17-R3-03: the bell used to gate its marker on `unreadCount > 0`, so a
 * FAILED count aggregate that fell back to 0 rendered nothing at all — an
 * all-read capped window then made the bell claim "nothing unread" while the
 * inbox could still hold unread rows. The degraded state must keep a marker.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  unreadCount: 0,
  unreadCountDegraded: false,
  role: 'brand_owner' as string,
  useNotifications: vi.fn(() => ({
    unreadCount: h.unreadCount,
    unreadCountDegraded: h.unreadCountDegraded,
  })),
}));

vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => h.useNotifications(),
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: h.role } }),
}));

import { NotificationBell } from './NotificationBell';

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>,
    );
  });
}

function link(): HTMLAnchorElement {
  const anchor = container.querySelector('a');
  if (!anchor) throw new Error('bell link not rendered');
  return anchor;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.unreadCount = 0;
  h.unreadCountDegraded = false;
  h.role = 'brand_owner';
  h.useNotifications.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('NotificationBell unread marker', () => {
  it('renders no marker for a proven zero', () => {
    render();
    expect(link().getAttribute('aria-label')).toBe('Notifications');
    expect(link().querySelectorAll('span')).toHaveLength(0);
  });

  it('keeps a degraded marker when the unread count is unavailable', () => {
    h.unreadCountDegraded = true;
    render();

    expect(link().getAttribute('aria-label')).toBe(
      'Notifications, unread count unavailable',
    );
    expect(
      link().querySelector('[data-testid="notification-unread-unavailable"]'),
    ).not.toBeNull();
  });

  it('renders the numeric lower-bound badge when degraded but rows are unread', () => {
    h.unreadCount = 7;
    h.unreadCountDegraded = true;
    render();

    expect(link().getAttribute('aria-label')).toBe('Notifications, 7+ unread');
    expect(link().textContent).toContain('7+');
  });

  it('caps a large count at 9+', () => {
    h.unreadCount = 12;
    render();
    expect(link().textContent).toContain('9+');
  });

  it('hides the bell for a role denied the notifications route without querying notifications', () => {
    h.role = 'branch_staff';
    render();
    expect(container.querySelector('a')).toBeNull();
    expect(h.useNotifications).not.toHaveBeenCalled();
  });
});
