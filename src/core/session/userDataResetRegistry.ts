/**
 * Registry of in-memory user-data stores that must return to their empty
 * initial state on sign-out/account switch/expiry.
 *
 * Admin chunks register their reset callback when the module is evaluated.
 * Boot code (`clearAppCaches`, `sessionSafety`) imports only this tiny registry,
 * never the lazy admin modules, so the hook adds no boot-chunk weight. If an
 * admin module was never loaded there is no in-memory state to clear — its
 * persisted keys are still purged by the storage key list.
 */
export type UserDataResetter = () => void;

const resetters = new Set<UserDataResetter>();

export function registerUserDataResetter(reset: UserDataResetter): () => void {
  resetters.add(reset);
  return () => {
    resetters.delete(reset);
  };
}

/** Run every registered reset; one failure must not block the rest. */
export function runUserDataResetters(): void {
  for (const reset of [...resetters]) {
    try {
      reset();
    } catch (err) {
      console.warn("[userDataReset] in-memory store reset failed:", err);
    }
  }
}
