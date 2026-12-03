/**
 * Staff-invite credential handoff helpers.
 *
 * Server contract (functions/src/modules/auth/staffInvite.ts:30-44): a
 * successful `/staff/invite` answers `{ uid, email, role, invited }` plus an
 * additive `passwordResetLink` ONLY when an existing account was reused (or a
 * brand-created account the Admin SDK cannot mail). The partner UI used to
 * discard that field, so the staff member never received credentials.
 *
 * Secrecy rules for the link (enforced here and in UsersPage):
 * - never logged, never sent to analytics, never persisted — it lives only in
 *   the handoff dialog's React state and is cleared when the dialog closes;
 * - the client never emails it and never auto-opens it.
 */

/** Typed 409 refusal when the invite address belongs to an unverified account. */
export const STAFF_INVITE_EMAIL_UNVERIFIED = 'STAFF_INVITE_EMAIL_UNVERIFIED';

/**
 * Returns the one-time sign-in link when the invite result carries a
 * non-empty string, otherwise null. Whitespace-only and non-string values
 * read as "no link" so the UI keeps the existing success copy.
 */
export function extractPasswordResetLink(result: unknown): string | null {
  if (typeof result !== 'object' || result === null) return null;
  const link: unknown = (result as { passwordResetLink?: unknown }).passwordResetLink;
  if (typeof link !== 'string') return null;
  const trimmed = link.trim();
  return trimmed ? trimmed : null;
}

/**
 * True when the failure is the server's typed unverified-account refusal
 * (ApiRequestError carries `code`; duck-typed so mocked refusals match too).
 * The caller is brand-only, so surfacing the backend guidance has no
 * user-enumeration concern.
 */
export function isEmailUnverifiedRefusal(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: unknown }).code === STAFF_INVITE_EMAIL_UNVERIFIED;
}

/**
 * Copies the link without logging or persisting it. Uses the async Clipboard
 * API with a legacy textarea/execCommand fallback (no new dependency).
 * Resolves true only when the copy is confirmed.
 */
export async function copyInviteLinkToClipboard(link: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(link);
      return true;
    }
  } catch {
    // Clipboard API unavailable or denied — fall through to the legacy path.
  }
  try {
    if (typeof document === 'undefined') return false;
    const textarea = document.createElement('textarea');
    textarea.value = link;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}
