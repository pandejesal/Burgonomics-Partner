/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const hoisted = vi.hoisted(() => ({
  ctx: {
    signIn: vi.fn(),
    loading: false,
    user: null as any,
    firebaseUser: null as any,
    signOut: vi.fn(async () => undefined),
    error: null as string | null,
  },
}));

vi.mock('@/core/auth/AuthContext', () => ({
  useAuthContext: () => hoisted.ctx,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { offlineNotice: string | null }) => unknown) =>
    selector({ offlineNotice: null }),
}));

vi.mock('@/components/LegalLinks', () => ({ LegalLinks: () => null }));

import { LoginPage } from './LoginPage';

let container: HTMLDivElement;
let root: Root | null = null;

async function mountLogin() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/dashboard" element={<div>Dashboard Landing</div>} />
        </Routes>
      </MemoryRouter>,
    );
  });
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function submitForm() {
  await act(async () => {
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  hoisted.ctx.signIn.mockReset();
  hoisted.ctx.user = null;
  hoisted.ctx.firebaseUser = null;
  hoisted.ctx.error = null;
  hoisted.ctx.loading = false;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

describe('LoginPage mobile-audit fixes', () => {
  it('redirects a live verified session away from /login (guest-only)', async () => {
    hoisted.ctx.user = { id: 'u1', role: 'branch_owner' };
    hoisted.ctx.firebaseUser = { uid: 'u1' };
    await mountLogin();
    expect(container.textContent).toContain('Dashboard Landing');
  });

  it('shows honest network copy for transient failures without lockout strikes', async () => {
    hoisted.ctx.signIn.mockRejectedValue(
      Object.assign(new Error('fetch failed'), { code: 'auth/network-request-failed' }),
    );
    await mountLogin();
    setInputValue(container.querySelector('#operator-email') as HTMLInputElement, 'op@x.com');
    setInputValue(container.querySelector('#operator-password') as HTMLInputElement, 'secret');

    await submitForm();
    expect(container.textContent).toContain('Network unavailable');
    const submit = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submit.textContent).toContain('Sign in');
    expect(submit.textContent).not.toContain('Locked');

    // A second transient failure still does not lock the form.
    await submitForm();
    expect(hoisted.ctx.signIn).toHaveBeenCalledTimes(2);
    expect(container.querySelector('button[type="submit"]')?.textContent).toContain('Sign in');
  });

  it('renders the session-expired banner from the auth error', async () => {
    hoisted.ctx.error = 'Session expired — please sign in again.';
    await mountLogin();
    const alert = [...container.querySelectorAll('[role="alert"]')].find((el) =>
      el.textContent?.includes('session expired'),
    );
    expect(alert).toBeDefined();
  });
});
