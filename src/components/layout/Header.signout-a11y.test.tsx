/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u_test_op', role: 'branch_owner', name: 'Test Operator', branchIds: ['b1'] },
    signOut: vi.fn(),
  }),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({
    selectedBranchId: 'b1',
    toggleSidebar: vi.fn(),
    sidebarOpen: false,
  }),
}));

vi.mock('@/components/layout/Sidebar', () => ({
  NAV_TOGGLE_ID: 'app-nav-toggle',
  SIDEBAR_ID: 'app-sidebar',
  Sidebar: () => null,
}));
vi.mock('@/components/layout/BranchSwitcher', () => ({
  BranchSwitcher: () => <div data-testid="branch-switcher" />,
}));
vi.mock('@/components/layout/NotificationBell', () => ({
  NotificationBell: () => <div data-testid="notification-bell" />,
}));
vi.mock('@/components/ui/PetpoojaStatusBadge', () => ({
  PetpoojaStatusBadge: () => <div data-testid="petpooja-badge" />,
}));
vi.mock('@/components/ui/Logo', () => ({
  Logo: () => <div data-testid="logo" />,
}));

import { Header } from './Header';

let container: HTMLDivElement;
let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

/**
 * Lane 2 (1) sweep: the sign-out icon button had only a `title` — no
 * accessible name for AT.
 */
describe('Header sign-out accessible name', () => {
  it('gives the sign-out button an accessible name', async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <Header />
        </MemoryRouter>
      );
    });
    const signOut = container.querySelector('button[aria-label="Sign out"]');
    expect(signOut).not.toBeNull();
  });
});
