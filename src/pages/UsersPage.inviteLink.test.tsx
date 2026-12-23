/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

declare global {
  // Matches the pattern used by the other jsdom suites in this app.
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Staff-invite credential handoff (backend `/staff/invite` additive change):
 * when the server reuses an existing account it returns a `passwordResetLink`
 * that the partner UI currently discards, so the new staff member never
 * receives credentials. These suites pin the UI contract:
 *
 * - WITH link: a one-time dialog shows the link + Copy button + the secure
 *   channel/expiry instruction, and clears the secret on close;
 * - WITHOUT link: the existing success copy is unchanged;
 * - 409 STAFF_INVITE_EMAIL_UNVERIFIED: the backend guidance renders verbatim;
 * - the link never reaches console output.
 */

const LINK = 'https://burgonomics-7faa8.firebaseapp.com/__/auth/action?mode=resetPassword&inviteLinkSecretAbc123';
const STAFF_EMAIL = 'ramesh.kitchen@burgonomics.in';
const UNVERIFIED_MESSAGE =
  'That email already belongs to a self-registered account that has not verified its address. Verify or reset it before inviting.';

const inviteController = vi.hoisted(() => ({
  impl: null as null | ((data: Record<string, unknown>) => Promise<Record<string, unknown>>),
}));

const toastCalls = vi.hoisted(() => ({
  success: [] as unknown[][],
  error: [] as unknown[][],
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => {
      toastCalls.success.push(args);
    },
    error: (...args: unknown[]) => {
      toastCalls.error.push(args);
    },
  },
  Toaster: () => null,
}));

vi.mock('@/stores/authStore', () => ({
  // UsersPage calls useAuthStore() with no selector; brand_owner sees the
  // invite controls (support/regional roles must not reach this flow).
  useAuthStore: () => ({ user: { id: 'brand-1', role: 'brand_owner' } }),
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [{ id: 'br_test', name: 'Test Outlet', city: 'Surat' }],
  }),
}));

vi.mock('@/hooks/useUsers', () => ({
  useUsers: () => ({
    users: [],
    isLoading: false,
    error: null,
    inviteUser: {
      isPending: false,
      mutateAsync: (data: Record<string, unknown>) => {
        if (!inviteController.impl) throw new Error('invite impl not set for this test');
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
  if (!setter) throw new Error('no value setter on HTMLInputElement');
  setter.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function openInviteModal(container: HTMLElement): void {
  const openButton = Array.from(container.querySelectorAll('button')).find((button) =>
    (button.textContent ?? '').includes('Onboard Team Member'),
  );
  if (!openButton) throw new Error('Onboard Team Member button not rendered');
  openButton.click();
}

function fillInviteForm(container: HTMLElement): void {
  const nameInput = container.querySelector(
    'input[placeholder="e.g. Ramesh Patel"]',
  ) as HTMLInputElement | null;
  const emailInput = container.querySelector(
    'input[placeholder="staff@burgonomics.in"]',
  ) as HTMLInputElement | null;
  if (!nameInput || !emailInput) throw new Error('invite form inputs not rendered');
  setInputValue(nameInput, 'Ramesh Patel');
  setInputValue(emailInput, STAFF_EMAIL);
  // Branch assignment is now explicit; the form no longer ships a hardcoded
  // outlet. Select the fixture outlet before submitting.
  const branchSelect = container.querySelector('select') as HTMLSelectElement | null;
  if (!branchSelect) throw new Error('invite branch select not rendered');
  branchSelect.value = 'br_test';
  branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
}

function submitInviteForm(container: HTMLElement): void {
  const form = container.querySelector('form');
  if (!form) throw new Error('invite form not rendered');
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function linkInputIn(container: HTMLElement): HTMLInputElement | undefined {
  return Array.from(container.querySelectorAll('input')).find(
    (input) => input.value === LINK,
  ) as HTMLInputElement | undefined;
}

function copyButtonIn(container: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find(
    (button) => (button.textContent ?? '').trim() === 'Copy' || (button.textContent ?? '').trim() === 'Copied',
  ) as HTMLButtonElement | undefined;
}

describe('UsersPage staff-invite credential handoff', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;
  let originalClipboard: PropertyDescriptor | undefined;

  beforeEach(async () => {
    toastCalls.success.length = 0;
    toastCalls.error.length = 0;
    originalClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<UsersPage />);
    });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
    }
    container.remove();
    root = null;
    inviteController.impl = null;
    if (originalClipboard) {
      Object.defineProperty(window.navigator, 'clipboard', originalClipboard);
    } else {
      delete (window.navigator as { clipboard?: unknown }).clipboard;
    }
    vi.restoreAllMocks();
  });

  it('WITH link: shows the one-time link with Copy and the secure-channel instruction', async () => {
    inviteController.impl = async () => ({
      uid: 'uid-ramesh',
      email: STAFF_EMAIL,
      role: 'branch_staff',
      invited: false,
      passwordResetLink: LINK,
    });

    await act(async () => {
      openInviteModal(container);
    });
    await act(async () => {
      fillInviteForm(container);
    });
    await act(async () => {
      submitInviteForm(container);
      await flush();
    });

    // The secret is surfaced exactly once: in the handoff dialog, never in a toast.
    expect(linkInputIn(container)).toBeTruthy();
    expect(copyButtonIn(container)?.textContent).toContain('Copy');
    expect(container.textContent).toContain('secure channel');
    expect(container.textContent).toContain('expires');
    for (const args of toastCalls.success) {
      for (const part of args) {
        expect(String(part)).not.toContain(LINK);
      }
    }
  });

  it('WITH link for a NEWLY CREATED account: copy says created, not "already had an account"', async () => {
    inviteController.impl = async () => ({
      uid: 'uid-fresh',
      email: STAFF_EMAIL,
      role: 'branch_staff',
      invited: true,
      passwordResetLink: LINK,
    });

    await act(async () => {
      openInviteModal(container);
    });
    await act(async () => {
      fillInviteForm(container);
    });
    await act(async () => {
      submitInviteForm(container);
      await flush();
    });

    expect(linkInputIn(container)).toBeTruthy();
    expect(container.textContent).toContain('Staff account created');
    expect(container.textContent).toContain('was just created');
    expect(container.textContent).not.toContain('already had a brand-issued account');
  });

  it('WITH link for a REUSED account: copy says the account already existed', async () => {
    inviteController.impl = async () => ({
      uid: 'uid-reused',
      email: STAFF_EMAIL,
      role: 'branch_staff',
      invited: false,
      passwordResetLink: LINK,
    });

    await act(async () => {
      openInviteModal(container);
    });
    await act(async () => {
      fillInviteForm(container);
    });
    await act(async () => {
      submitInviteForm(container);
      await flush();
    });

    expect(container.textContent).toContain('already had a brand-issued account');
    expect(container.textContent).not.toContain('was just created');
  });

  it('WITH link: Copy writes the exact link and closing clears it', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    inviteController.impl = async () => ({
      uid: 'uid-ramesh',
      email: STAFF_EMAIL,
      role: 'branch_staff',
      invited: false,
      passwordResetLink: LINK,
    });

    await act(async () => {
      openInviteModal(container);
    });
    await act(async () => {
      fillInviteForm(container);
    });
    await act(async () => {
      submitInviteForm(container);
      await flush();
    });
    expect(linkInputIn(container)).toBeTruthy();

    const copyButton = copyButtonIn(container);
    if (!copyButton) throw new Error('Copy button not rendered');
    await act(async () => {
      copyButton.click();
      await flush();
    });
    expect(writeText).toHaveBeenCalledWith(LINK);

    // Dismissing the dialog clears the secret: it is dialog state only, never
    // persisted — nothing in the DOM or storage may retain it afterwards.
    const doneButton = Array.from(container.querySelectorAll('button')).find((button) =>
      (button.textContent ?? '').includes('Done'),
    );
    if (!doneButton) throw new Error('Done button not rendered');
    await act(async () => {
      doneButton.click();
      await flush();
    });
    expect(linkInputIn(container)).toBeUndefined();
    expect(container.textContent).not.toContain(LINK);
    const stored: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key) stored.push(window.localStorage.getItem(key) ?? '');
    }
    expect(stored.join('\n')).not.toContain(LINK);
  });

  it('WITHOUT link: keeps the existing success copy and shows no link panel', async () => {
    inviteController.impl = async () => ({
      uid: 'uid-fresh',
      email: STAFF_EMAIL,
      role: 'branch_staff',
      invited: true,
    });

    await act(async () => {
      openInviteModal(container);
    });
    await act(async () => {
      fillInviteForm(container);
    });
    await act(async () => {
      submitInviteForm(container);
      await flush();
    });

    expect(toastCalls.success.map((args) => String(args[0]))).toContain('Staff invite recorded.');
    expect(linkInputIn(container)).toBeUndefined();
    expect(copyButtonIn(container)).toBeUndefined();
  });

  it('409 STAFF_INVITE_EMAIL_UNVERIFIED: shows the backend guidance verbatim', async () => {
    inviteController.impl = async () => {
      const refusal = new Error(UNVERIFIED_MESSAGE) as Error & {
        status?: number;
        code?: string;
      };
      refusal.status = 409;
      refusal.code = 'STAFF_INVITE_EMAIL_UNVERIFIED';
      throw refusal;
    };

    await act(async () => {
      openInviteModal(container);
    });
    await act(async () => {
      fillInviteForm(container);
    });
    await act(async () => {
      submitInviteForm(container);
      await flush();
    });

    // The brand operator sees the server's own instruction, not a generic
    // failure line — and the invite form stays open for correction.
    expect(toastCalls.error.map((args) => String(args[0]))).toContain(UNVERIFIED_MESSAGE);
    expect(container.querySelector('input[placeholder="e.g. Ramesh Patel"]')).toBeTruthy();
  });

  it('never writes the link to console output during the handoff', async () => {
    const seen: unknown[][] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        seen.push(args);
      }),
    );
    try {
      inviteController.impl = async () => ({
        uid: 'uid-ramesh',
        email: STAFF_EMAIL,
        role: 'branch_staff',
        invited: false,
        passwordResetLink: LINK,
      });

      await act(async () => {
        openInviteModal(container);
      });
      await act(async () => {
        fillInviteForm(container);
      });
      await act(async () => {
        submitInviteForm(container);
        await flush();
      });
      expect(linkInputIn(container)).toBeTruthy();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    for (const args of seen) {
      for (const part of args) {
        if (typeof part === 'string') expect(part).not.toContain(LINK);
      }
    }
  });
});
