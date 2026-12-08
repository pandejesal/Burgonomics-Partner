import type { UserRole } from '@/types';

/**
 * Chat identity contract: a display name is either the caller's OWN stored
 * profile name (`admins/{uid}` or `users/{uid}`, in `fullName`/`name`/
 * `displayName`) or, when neither profile carries one, an exact role label.
 * Email addresses, Firebase Auth display names, UIDs and arbitrary free text
 * are never identities — the Firestore rules admit only those two cases.
 */
export const CHAT_SENDER_NAME_MAX_LENGTH = 120;

export const CHAT_ROLE_FALLBACK_NAMES: Readonly<Record<UserRole, string>> = {
  customer: 'Customer',
  support: 'Support',
  brand_owner: 'Administrator',
  developer: 'Administrator',
  regional_manager: 'Staff Member',
  branch_owner: 'Staff Member',
  branch_staff: 'Staff Member',
};

export interface ChatDisplayNameInput {
  role: UserRole;
  /** `admins/{uid}` document data — preferred for operator roles. */
  adminsDoc?: Record<string, unknown> | null;
  /** `users/{uid}` document data — preferred for customers. */
  usersDoc?: Record<string, unknown> | null;
  /**
   * Present for call sites that have the Auth user; deliberately NEVER read
   * for an identity. Its email/displayName are not stored profile fields.
   */
  firebaseUser?: { email?: unknown; displayName?: unknown } | null;
  /** A display name already resolved from stored fields by the auth store. */
  name?: unknown;
}

/** First stored display field, normalised exactly as the chat contract requires. */
function storedNameOf(data: Record<string, unknown> | null | undefined): string | null {
  if (!data) return null;
  for (const key of ['fullName', 'name', 'displayName'] as const) {
    const value = data[key];
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed.length > 0) return trimmed.slice(0, CHAT_SENDER_NAME_MAX_LENGTH);
  }
  return null;
}

/**
 * The ONE resolver for every chat display name: auth profile, message sender,
 * thread reply metadata and participant labels. Whitespace-only and malformed
 * stored values fall through to the exact role label; nothing is synthesised
 * from an email address, a UID or a free-text label.
 */
export function resolveChatDisplayName(input: ChatDisplayNameInput): string {
  const stored =
    input.role === 'customer'
      ? storedNameOf(input.usersDoc) ?? storedNameOf({ name: input.name })
      : storedNameOf(input.adminsDoc) ??
        storedNameOf(input.usersDoc) ??
        storedNameOf({ name: input.name });
  return stored ?? CHAT_ROLE_FALLBACK_NAMES[input.role] ?? 'Staff Member';
}
