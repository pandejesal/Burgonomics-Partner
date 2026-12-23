/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ApiRequestError } from '@/services/partnerFunctionsApi';
import {
  STAFF_INVITE_EMAIL_UNVERIFIED,
  copyInviteLinkToClipboard,
  extractPasswordResetLink,
  isEmailUnverifiedRefusal,
  isNewlyCreatedInvite,
} from './inviteLink';

const LINK = 'https://example.com/__/auth/action?mode=resetPassword&secretAbc123';

describe('extractPasswordResetLink', () => {
  it('returns the link when the invite result carries a non-empty string', () => {
    expect(
      extractPasswordResetLink({
        uid: 'u1',
        email: 'a@b.in',
        role: 'branch_staff',
        invited: false,
        passwordResetLink: LINK,
      }),
    ).toBe(LINK);
  });

  it('reads as no link when an older response carries none', () => {
    expect(
      extractPasswordResetLink({ uid: 'u1', email: 'a@b.in', role: 'branch_staff', invited: true }),
    ).toBeNull();
  });

  it('handles a CREATED account that (per the current server) does get a link', () => {
    expect(
      extractPasswordResetLink({
        uid: 'u1',
        email: 'a@b.in',
        role: 'branch_staff',
        invited: true,
        passwordResetLink: LINK,
      }),
    ).toBe(LINK);
  });

  it.each([undefined, null, '', '   ', 42, { url: LINK }])(
    'reads as no link for passwordResetLink=%j',
    (value) => {
      expect(extractPasswordResetLink({ passwordResetLink: value })).toBeNull();
    },
  );

  it('reads as no link for non-object results', () => {
    expect(extractPasswordResetLink(null)).toBeNull();
    expect(extractPasswordResetLink(undefined)).toBeNull();
    expect(extractPasswordResetLink(LINK)).toBeNull();
  });
});

describe('isNewlyCreatedInvite', () => {
  it('distinguishes a just-created account from a reused one', () => {
    expect(isNewlyCreatedInvite({ invited: true })).toBe(true);
    expect(isNewlyCreatedInvite({ invited: false })).toBe(false);
    expect(isNewlyCreatedInvite({})).toBe(false);
    expect(isNewlyCreatedInvite({ invited: 'true' })).toBe(false);
    expect(isNewlyCreatedInvite(null)).toBe(false);
    expect(isNewlyCreatedInvite(undefined)).toBe(false);
  });
});

describe('isEmailUnverifiedRefusal', () => {
  it('matches the real typed server refusal', () => {
    const refusal = new ApiRequestError(
      409,
      {
        error:
          'That email already belongs to a self-registered account that has not verified its address. Verify or reset it before inviting.',
        code: STAFF_INVITE_EMAIL_UNVERIFIED,
      },
      'Server error 409',
    );
    expect(isEmailUnverifiedRefusal(refusal)).toBe(true);
  });

  it('matches a duck-typed 409 with the same code', () => {
    const refusal = Object.assign(new Error('Verify it before inviting.'), {
      status: 409,
      code: 'STAFF_INVITE_EMAIL_UNVERIFIED',
    });
    expect(isEmailUnverifiedRefusal(refusal)).toBe(true);
  });

  it.each([
    new Error('Invite NOT recorded.'),
    Object.assign(new Error('forbidden'), { status: 403, code: 'FORBIDDEN' }),
    Object.assign(new Error('conflict'), { status: 409, code: 'SOME_OTHER_CODE' }),
    null,
    undefined,
    'STAFF_INVITE_EMAIL_UNVERIFIED',
  ])('does not match %j', (error) => {
    expect(isEmailUnverifiedRefusal(error)).toBe(false);
  });
});

describe('copyInviteLinkToClipboard', () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
  const originalExecCommand = (document as Document & { execCommand?: unknown }).execCommand;

  afterEach(() => {
    if (originalClipboard) {
      Object.defineProperty(window.navigator, 'clipboard', originalClipboard);
    } else {
      delete (window.navigator as { clipboard?: unknown }).clipboard;
    }
    (document as Document & { execCommand?: unknown }).execCommand = originalExecCommand;
    vi.restoreAllMocks();
  });

  it('writes the exact link through the Clipboard API', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const seen: unknown[][] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        seen.push(args);
      }),
    );
    try {
      await expect(copyInviteLinkToClipboard(LINK)).resolves.toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(writeText).toHaveBeenCalledWith(LINK);
    for (const args of seen) {
      for (const part of args) {
        if (typeof part === 'string') expect(part).not.toContain(LINK);
      }
    }
  });

  it('falls back to execCommand when the Clipboard API rejects', async () => {
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async (_text: string) => { throw new Error('denied'); }) },
    });
    (document as Document & { execCommand?: unknown }).execCommand = vi.fn(() => true);
    await expect(copyInviteLinkToClipboard(LINK)).resolves.toBe(true);
  });

  it('returns false when every copy path fails, without ever logging the link', async () => {
    delete (window.navigator as { clipboard?: unknown }).clipboard;
    (document as Document & { execCommand?: unknown }).execCommand = vi.fn(() => false);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(copyInviteLinkToClipboard(LINK)).resolves.toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
