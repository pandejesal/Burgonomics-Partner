/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const LINK = 'https://example.test/reset?secret=abc123';
const STAFF_EMAIL = 'ramesh.kitchen@burgonomics.in';

const inviteController = vi.hoisted(() => ({
  impl: null as null | ((data: Record<string, unknown>) => Promise<Record<string, unknown>>),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'brand-1', role: 'brand_owner' } }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [{ id: 'br_test', name: 'Test Outlet', city: 'Surat' }] }),
}));

vi.mock('@/hooks/useUsers', () => ({
  useUsers: () => ({
    users: [],
    isLoading: false,
    error: null,
    inviteUser: {
      isPending: false,
      mutateAsync: (data: Record<string, unknown>) => {
        if (!inviteController.impl) throw new Error('invite impl not set');
        return inviteController.impl(data);
      },
    },
    updateUser: { mutateAsync: vi.fn(), isPending: false },
    toggleUserStatus: { mutate: vi.fn(), isPending: false },
    revokeUser: { mutateAsync: vi.fn(), isPending: false },
  }),
}));

import { UsersPage } from './UsersPage';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(element: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('no value setter');
  setter.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function dispatchKey(key: string, shiftKey = false): void {
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
    );
  });
}

describe('UsersPage invite-link dialog focus trap', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<UsersPage />);
    });
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    container.remove();
    root = null;
    inviteController.impl = null;
    vi.restoreAllMocks();
  });

  it('moves focus in, wraps Tab both ways, closes on Escape and returns focus', async () => {
    inviteController.impl = async () => ({
      uid: 'uid-ramesh', email: STAFF_EMAIL, role: 'branch_staff', invited: false,
      passwordResetLink: LINK,
    });

    const trigger = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Onboard Team Member'),
    ) as HTMLButtonElement;
    trigger.focus();
    await act(async () => { trigger.click(); });

    const nameInput = container.querySelector('input[placeholder="e.g. Ramesh Patel"]') as HTMLInputElement;
    const emailInput = container.querySelector('input[placeholder="staff@burgonomics.in"]') as HTMLInputElement;
    setInputValue(nameInput, 'Ramesh Patel');
    setInputValue(emailInput, STAFF_EMAIL);
    const branchSelect = container.querySelector('select') as HTMLSelectElement;
    branchSelect.value = 'br_test';
    branchSelect.dispatchEvent(new Event('change', { bubbles: true }));

    await act(async () => {
      container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });

    const dialog = container.querySelector('[aria-labelledby="invite-link-title"]') as HTMLElement;
    expect(dialog).toBeTruthy();
    const linkInput = dialog.querySelector('#invite-link-value') as HTMLInputElement;
    // Focus entry: first focusable element receives focus on open.
    expect(document.activeElement).toBe(linkInput);

    const doneButton = Array.from(dialog.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Done'),
    ) as HTMLButtonElement;
    // Tab from the last control wraps to the first.
    doneButton.focus();
    dispatchKey('Tab');
    expect(document.activeElement).toBe(linkInput);
    // Shift+Tab from the first control wraps to the last.
    dispatchKey('Tab', true);
    expect(document.activeElement).toBe(doneButton);

    // Escape closes (and clears the secret) and focus returns to the trigger.
    dispatchKey('Escape');
    expect(container.querySelector('[aria-labelledby="invite-link-title"]')).toBeNull();
    expect(container.textContent).not.toContain(LINK);
    expect(document.activeElement).toBe(trigger);
  });
});
