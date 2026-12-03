/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const signIn = vi.fn();

vi.mock('@/core/auth/AuthContext', () => ({
  useAuthContext: () => ({ signIn, loading: false }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { offlineNotice: string | null }) => unknown) =>
    selector({ offlineNotice: null }),
}));

import { LoginPage } from './LoginPage';

let container: HTMLDivElement;
let root: Root | null = null;

async function mountLogin() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    );
  });
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function submitForm() {
  const form = container.querySelector('form')!;
  // dispatchEvent (not requestSubmit) bypasses native required-validation so
  // the React handler runs exactly as it does for a completed form.
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  signIn.mockReset();
});

/**
 * Lane 2 (5): login errors were a detached banner — inputs stayed valid to
 * AT and focus stayed on the submit button. Errors must tie to the fields.
 */
describe('LoginPage credential errors tie to the fields', () => {
  it('marks both fields invalid, links them to the alert, and focuses the first field', async () => {
    signIn.mockRejectedValue(new Error('bad credentials'));
    await mountLogin();

    setInputValue(container.querySelector('#operator-email') as HTMLInputElement, 'op@x.com');
    setInputValue(container.querySelector('#operator-password') as HTMLInputElement, 'wrong');
    await act(async () => {
      submitForm();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.getAttribute('id')).toBe('operator-login-error');

    const email = container.querySelector('#operator-email')!;
    const password = container.querySelector('#operator-password')!;
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(password.getAttribute('aria-invalid')).toBe('true');
    expect(email.getAttribute('aria-describedby')).toBe('operator-login-error');
    expect(password.getAttribute('aria-describedby')).toBe('operator-login-error');
    expect(document.activeElement).toBe(email);
  });

  it('focuses the email field when submitted empty', async () => {
    await mountLogin();
    await act(async () => {
      submitForm();
    });
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector('#operator-email'));
  });
});
