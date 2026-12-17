/** @vitest-environment jsdom */
/**
 * W2-R3-F3: account deletion is two irreversible phases, and the UI must
 * describe them truthfully.
 *
 *  1. reauthenticate + server erasure — a failure here deleted nothing.
 *  2. local sign-out — a failure here must NOT claim "nothing was deleted";
 *     the account is gone and the operator is told to close the app, with the
 *     local caches purged.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  signOut: vi.fn<() => Promise<void>>(),
  deleteOwnAccount: vi.fn<() => Promise<unknown>>(),
  reauthenticate: vi.fn<() => Promise<void>>(),
  credential: vi.fn(() => ({})),
  clearAppCaches: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: {
      id: 'usr_branch_owner',
      name: 'Chef Mario',
      role: 'branch_owner',
      email: 'mario.partner@burgonomics.test',
      branchIds: ['branch_flagship_01'],
    },
    signOut: h.signOut,
  }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [],
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    updateBranchSettings: {
      mutateAsync: vi.fn().mockResolvedValue({}),
      isPending: false,
    },
  }),
}));

vi.mock('@/components/admin/DevDiagnosticsModal', () => ({
  DevDiagnosticsModal: () => null,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: { uid: 'usr_branch_owner', email: 'mario.partner@burgonomics.test' } },
}));

vi.mock('firebase/auth', () => ({
  reauthenticateWithCredential: h.reauthenticate,
  EmailAuthProvider: { credential: h.credential },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { deleteOwnAccount: h.deleteOwnAccount },
}));

vi.mock('@/core/session/clearAppCaches', () => ({
  clearAppCaches: h.clearAppCaches,
}));

import { SettingsPage } from './SettingsPage';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.signOut.mockReset();
  h.deleteOwnAccount.mockReset();
  h.reauthenticate.mockReset();
  h.credential.mockClear();
  h.clearAppCaches.mockReset();
  h.reauthenticate.mockResolvedValue(undefined);
  h.deleteOwnAccount.mockResolvedValue({ success: true });
  h.signOut.mockResolvedValue(undefined);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

function text(): string {
  return container.textContent ?? '';
}

function buttonMatching(pattern: RegExp): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((b) =>
    pattern.test((b.textContent ?? '').trim()),
  );
}

async function openDeleteForm() {
  await act(async () => {
    root.render(<SettingsPage />);
  });
  const open = buttonMatching(/Delete my account/i);
  expect(open).toBeTruthy();
  await act(async () => {
    open!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  const password = container.querySelector<HTMLInputElement>('#delete-account-password');
  expect(password).not.toBeNull();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setValue?.call(password, 'correct horse battery staple');
    password!.dispatchEvent(new Event('input', { bubbles: true }));
  });

  const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(checkbox).not.toBeNull();
  await act(async () => {
    checkbox!.click();
  });
}

async function confirmDeletion() {
  const confirm = buttonMatching(/Permanently delete my account/i);
  expect(confirm).toBeTruthy();
  expect(confirm!.disabled).toBe(false);
  await act(async () => {
    confirm!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

describe('SettingsPage account deletion phases (W2-R3-F3)', () => {
  it('phase-1 failure says nothing was deleted and never signs out', async () => {
    h.deleteOwnAccount.mockRejectedValueOnce(new Error('server refused'));
    await openDeleteForm();
    await confirmDeletion();

    expect(text()).toContain('Account deletion did not complete — nothing was deleted.');
    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.clearAppCaches).not.toHaveBeenCalled();
  });

  it('phase-2 sign-out failure never claims nothing was deleted, and still purges caches', async () => {
    h.signOut.mockRejectedValueOnce(new Error('push detach failed'));
    await openDeleteForm();
    await confirmDeletion();

    // The irreversible erasure succeeded exactly once before the sign-out.
    expect(h.deleteOwnAccount).toHaveBeenCalledTimes(1);
    expect(h.signOut).toHaveBeenCalledTimes(1);
    expect(h.clearAppCaches).toHaveBeenCalledTimes(1);

    expect(text()).toContain('Account deleted. Sign-out failed — close the app.');
    expect(text()).not.toContain('nothing was deleted');
    // The destructive control cannot be retried against a deleted account.
    const confirm = buttonMatching(/Account deleted/i);
    expect(confirm).toBeTruthy();
    expect(confirm!.disabled).toBe(true);
  });

  it('successful deletion signs out and shows no failure copy', async () => {
    await openDeleteForm();
    await confirmDeletion();

    expect(h.deleteOwnAccount).toHaveBeenCalledTimes(1);
    expect(h.signOut).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain('nothing was deleted');
    expect(text()).not.toContain('Sign-out failed');
  });
});
