/**
 * Fail-closed client-side ticket actor role.
 *
 * HISTORICAL SURFACE: this resolved the actor role for the legacy
 * direct-Firestore timeline fallback in `useTicket.addMessage`. That fallback
 * was retired (a client-asserted role must never reach an audit timeline), so
 * the send path no longer calls this. It stays exported for its pinned
 * fail-closed contract and for any future read-only display that needs the
 * session role with the same least-privilege default.
 *
 * The server route (POST /tickets/message) binds sender role to the verified
 * caller. Any client path has no such binding, so it must NEVER trust the role
 * a screen passes in props — the session store's role is the client-side
 * mirror of what the server authenticates against.
 *
 * Fail-closed: with no resolvable session role the entry is stamped with the
 * least-privileged staff role, never the caller's claim.
 */
export function resolveTicketActorRole(
  sessionRole: string | null | undefined
): string {
  // Trim so a whitespace-only session value cannot slip past the `||` and
  // stamp an unrecognised actor on the audit timeline.
  return sessionRole?.trim() || 'branch_staff';
}
