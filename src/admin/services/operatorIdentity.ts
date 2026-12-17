/**
 * W3-R3-F2: operator identity is an audit FACT, and a personal contact address
 * is not part of it.
 *
 * The writers used to stamp an operator label as `Name (personal@email)`, and
 * every admin screen hard-coded a literal `.replace(" (someone@gmail.com)", "")`
 * for ONE real person's address — the address itself therefore shipped in the
 * production bundle and in the demo fixtures. This helper strips ANY trailing
 * parenthesised contact that contains an `@`, so:
 *   - `Operator Name (a@b.com)` -> `Operator Name`
 *   - `Store Manager (Mansi Circle)` -> unchanged (no `@`, it is a post label)
 *   - `System Automated Rule` -> unchanged
 * Normalising here means a page never needs to know a specific address, and a
 * future writer that stamps one cannot leak it through the UI.
 *
 * This is presentation-only: it never rewrites the stored audit value, so the
 * full record stays intact for compliance review.
 */

/** A trailing `(…@…)` contact group, e.g. ` (ops@example.com)`. */
const TRAILING_CONTACT_WITH_EMAIL = /\s*\([^()]*@[^()]*\)\s*$/;

/**
 * Strips a trailing parenthesised email/contact from an operator label.
 * Non-strings and blank values collapse to `''` so callers can fall back
 * honestly. Never throws.
 */
export function stripOperatorContact(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.replace(TRAILING_CONTACT_WITH_EMAIL, "").trim();
}

/**
 * The label to render for an operator. Uses the stripped name, and the caller's
 * fallback only when nothing nameable remains — never an email address.
 */
export function displayOperatorName(
  value: string | null | undefined,
  fallback: string,
): string {
  return stripOperatorContact(value) || fallback;
}
