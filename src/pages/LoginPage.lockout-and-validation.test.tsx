/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const signIn = vi.fn();
const renderCounter = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/core/auth/AuthContext', () => ({
  useAuthContext: () => ({ signIn, loading: false }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { offlineNotice: string | null }) => unknown) =>
    selector({ offlineNotice: null }),
}));

// Render counter: every LoginPage render re-renders this child.
vi.mock('@/components/LegalLinks', () => ({
  LegalLinks: () => {
    renderCounter.count += 1;
    return null;
  },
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
  container
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  signIn.mockReset();
  vi.useRealTimers();
});

describe('LoginPage validation ownership and lockout ticker', () => {
  it('disables native validation so the custom empty-field alert/focus path runs in browsers', async () => {
    await mountLogin();
    const form = container.querySelector('form') as HTMLFormElement;
    // Without noValidate, required/type=email block submission natively and
    // the handler's empty-field error + focus logic is unreachable.
    expect(form.noValidate).toBe(true);

    await act(async () => {
      submitForm();
    });
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector('#operator-email'));
  });

  it('stops the 1s lockout ticker once the lockout expires instead of re-rendering forever', async () => {
    vi.useFakeTimers();
    signIn.mockRejectedValue(new Error('bad credentials'));
    await mountLogin();

    setInputValue(container.querySelector('#operator-email') as HTMLInputElement, 'op@x.com');
    setInputValue(container.querySelector('#operator-password') as HTMLInputElement, 'wrong');

    // 5 failures -> 30s lockout (MAX_ATTEMPTS_BEFORE_LOCKOUT / BASE_LOCKOUT_MS).
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await act(async () => {
        submitForm();
      });
    }
    expect(container.querySelector('button[type="submit"]')?.textContent).toContain('Locked');

    await act(async () => {
      vi.advanceTimersByTime(31_000);
    });
    expect(container.querySelector('button[type="submit"]')?.textContent).toContain('Sign in');

    const rendersAfterExpiry = renderCounter.count;
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(renderCounter.count).toBe(rendersAfterExpiry);
  });
});
