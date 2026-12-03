/**
 * The Firebase Storage bucket, taken from the exact build-time variable the
 * Storage SDK is configured with in `src/config/firebase.ts`.
 *
 * Kept dependency-free on purpose: the evidence validator imports this module
 * without pulling in the Firebase bootstrap (initializeApp/getAuth), and no
 * production bucket name is baked into the bundle. A missing value yields the
 * empty string so callers fail closed rather than guessing a project.
 */
export const STORAGE_BUCKET: string = String(
  import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? '',
).trim();
