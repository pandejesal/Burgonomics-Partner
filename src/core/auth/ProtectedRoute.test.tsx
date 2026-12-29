// @vitest-environment jsdom
/**
 * P-70 lock screen contract: staff PIN sign-in is retired (exchangePinForCustomToken
 * stays fail-closed), so ProtectedRoute must NOT render the dead 4-digit PIN form.
 * When locked, the only action offered is Sign out, wired to AuthContext.signOut.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = vi.hoisted(() => ({
  isSessionLocked: true,
  signOut: vi.fn(async () => {}),
  unlockSession: vi.fn(async () => ({ success: false, error: 'disabled' })),
}));

vi.mock('./AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 'owner_1', role: 'brand_owner' } as unknown as User,
    loading: false,
    isAuthenticated: true,
    isSessionLocked: session.isSessionLocked,
    unlockSession: session.unlockSession,
    signOut: session.signOut,
  }),
}));

import { ProtectedRoute } from './ProtectedRoute';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mountLocked() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <ProtectedRoute>
          <div>protected content</div>
        </ProtectedRoute>
      </MemoryRouter>,
    );
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
  session.isSessionLocked = true;
  session.signOut.mockClear();
  session.unlockSession.mockClear();
});

describe('ProtectedRoute locked terminal screen (P-70)', () => {
  it('renders no PIN input or unlock form, and offers Sign out only', async () => {
    await mountLocked();

    expect(container!.textContent).toContain('Terminal Locked');
    expect(container!.textContent).toContain('Sign out');
    expect(container!.textContent).not.toContain('protected content');
    expect(container!.querySelector('input')).toBeNull();
    expect(container!.querySelector('form')).toBeNull();
    expect(container!.textContent).not.toContain('Unlock Terminal');
    expect(container!.textContent).not.toContain('Enter 4-digit PIN');

    const buttons = Array.from(container!.querySelectorAll('button'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent?.trim()).toBe('Sign out');
  });

  it('calls signOut when the Sign out control is clicked, never unlockSession', async () => {
    await mountLocked();

    const button = container!.querySelector('button')!;
    await act(async () => {
      button.click();
    });

    expect(session.signOut).toHaveBeenCalledTimes(1);
    expect(session.unlockSession).not.toHaveBeenCalled();
  });
});
