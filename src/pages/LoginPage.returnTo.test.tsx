/** @vitest-environment jsdom */
/**
 * Post-sign-in return path: ProtectedRoute sends the attempted location to
 * /login (`state.from`), and LoginPage must return there after a successful
 * sign-in instead of always dropping the operator on /dashboard. Only a
 * validated in-app path is followed; external/protocol-relative paths are not.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const signIn = vi.fn();

vi.mock('@/core/auth/AuthContext', () => ({
  useAuthContext: () => ({ signIn, loading: false }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { offlineNotice: string | null }) => unknown) =>
    selector({ offlineNotice: null }),
}));

vi.mock('@/features/auth/sessionSafety', () => ({
  failClosedStaleSession: vi.fn(async () => false),
  clearSessionScopedState: vi.fn(async () => {}),
}));

import { LoginPage } from './LoginPage';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function mountAt(state?: unknown) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state }]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/tickets/:id" element={<div>ticket route</div>} />
          <Route path="/orders/:id" element={<div>order route</div>} />
          <Route path="/dashboard" element={<div>dashboard route</div>} />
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

async function submitCredentials() {
  setInputValue(container!.querySelector('#operator-email') as HTMLInputElement, 'op@x.com');
  setInputValue(container!.querySelector('#operator-password') as HTMLInputElement, 'secret');
  await act(async () => {
    container!
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
  signIn.mockReset();
});

describe('LoginPage return path after sign-in', () => {
  it('returns to the location ProtectedRoute carried through /login', async () => {
    signIn.mockResolvedValue(undefined);
    await mountAt({
      from: { pathname: '/tickets/tkt_9', search: '?tab=notes', hash: '' },
    });
    await submitCredentials();
    expect(container!.textContent).toContain('ticket route');
    expect(container!.textContent).not.toContain('dashboard route');
  });

  it('accepts a plain string location', async () => {
    signIn.mockResolvedValue(undefined);
    await mountAt({ from: '/orders/ord_7' });
    await submitCredentials();
    expect(container!.textContent).toContain('order route');
  });

  it.each([
    ['absolute external URL', 'https://evil.example/orders/1'],
    ['protocol-relative path', '//evil.example/orders/1'],
    ['backslash variant', '/\\evil.example/orders/1'],
    ['dot segments', '/orders/../admin'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['login loop', '/login'],
  ])('rejects %s and falls back to /dashboard', async (_label, from) => {
    signIn.mockResolvedValue(undefined);
    await mountAt({ from });
    await submitCredentials();
    expect(container!.textContent).toContain('dashboard route');
    expect(container!.textContent).not.toContain('ticket route');
    expect(container!.textContent).not.toContain('order route');
  });

  it('rejects a Location-like object with a protocol-relative pathname', async () => {
    signIn.mockResolvedValue(undefined);
    await mountAt({ from: { pathname: '//evil.example', search: '', hash: '' } });
    await submitCredentials();
    expect(container!.textContent).toContain('dashboard route');
  });

  it('lands on /dashboard when there is no return state', async () => {
    signIn.mockResolvedValue(undefined);
    await mountAt(undefined);
    await submitCredentials();
    expect(container!.textContent).toContain('dashboard route');
  });
});
