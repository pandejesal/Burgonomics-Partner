/**
 * Human-readable message for a failed outlet (`branches`) read.
 *
 * Shared by the branch-unavailable panel and the header switcher so a thrown
 * Firestore error (Error, string, or an SDK object) never renders as
 * "[object Object]" or an empty line.
 */
export function branchReadErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return 'The outlet list could not be read.';
}
