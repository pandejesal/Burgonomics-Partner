/**
 * Shared-terminal session hygiene for the Partner app.
 *
 * Two invariants live here (authStore owns the session itself; this module
 * only decides what a stale/signed-out session may leave behind):
 *
 * 1. FAIL CLOSED ON STALE SESSIONS — a cached offline-grace profile
 *    (`offlineNotice` set) or a profile with no live Firebase user is NOT a
 *    verified session. Privileged UI must not render from it; the user is
 *    sent back to re-login (sign-out) instead.
 * 2. SIGN-OUT CLEARS OUTLET + ORDER STATE — the persisted outlet selection
 *    (`burgonomics-partner-app-storage`) and order/KDS caches survive
 *    `authStore.signOut`, which only clears React Query + its own key list.
 *    On a shared POS/KDS terminal the next operator must never inherit the
 *    previous outlet or its cached orders.
 *
 * `appStore` is imported lazily so the LoginPage bundle/tests do not pull
 * the persisted store (and its localStorage rehydration) in statically, and
 * so a store/storage failure can never block the fail-closed sign-out.
 */

import {
  PETPOOJA_OUTBOX_STORAGE_KEY,
  POS_SYNC_PENDING_KEY_PREFIX,
  storageKeysWithPrefixes,
} from '@/core/session/userDataStorageKeys';
import { runUserDataResetters } from '@/core/session/userDataResetRegistry';

export interface SessionSnapshot {
  readonly user?: { readonly role?: string | null } | null;
  readonly firebaseUser?: unknown | null;
  readonly offlineNotice?: string | null;
}

/** Persisted zustand key for the outlet/city selection (stores/appStore). */
const APP_STORAGE_KEY = 'burgonomics-partner-app-storage';
/** authStore's cached-profile key — stale identity must not survive. */
const CACHED_PROFILE_KEY = 'burg.partner.auth.cachedProfile';
/** Order-bearing localStorage caches (KDS pending bumps/checklist + outbox). */
const ORDER_CACHE_KEYS = [
  'kds-pending-bumps:v1',
  'kds-checklist:v1',
  PETPOOJA_OUTBOX_STORAGE_KEY,
] as const;

const SESSION_SCOPED_STORAGE_KEYS: readonly string[] = [
  APP_STORAGE_KEY,
  CACHED_PROFILE_KEY,
  ...ORDER_CACHE_KEYS,
];

/** Dynamic per-outlet POS sync-pending ledgers (`...posSyncPending.<branchId>`). */
const SESSION_SCOPED_STORAGE_PREFIXES: readonly string[] = [
  POS_SYNC_PENDING_KEY_PREFIX,
];

/**
 * True when the in-memory session is unverified cache rather than a live
 * login: an offline-grace profile (`offlineNotice` set by authStore) or a
 * profile whose Firebase user is gone. No user at all is simply signed
 * out (not "stale") — callers treat both as no privileged access.
 */
export function isStalePrivilegedSession(snapshot: SessionSnapshot | null | undefined): boolean {
  if (!snapshot?.user) return false;
  if (snapshot.offlineNotice) return true;
  if (!snapshot.firebaseUser) return true;
  return false;
}

function removeSessionStorageKeys(): void {
  if (typeof window === 'undefined') return;
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch {
    return;
  }
  if (!storage) return;
  const prefixedKeys = storageKeysWithPrefixes(storage, SESSION_SCOPED_STORAGE_PREFIXES);
  for (const key of [...SESSION_SCOPED_STORAGE_KEYS, ...prefixedKeys]) {
    try {
      storage.removeItem(key);
    } catch {
      /* restricted storage — the in-memory reset below still applies */
    }
  }
}

/**
 * Clears the outlet selection and order/session caches for the NEXT
 * operator. Best-effort per step: one failing store/storage must not stop
 * the others, and this never throws. The appStore reset runs after the
 * storage purge so persist rewrites defaults ('all'/null), never the old
 * outlet.
 */
export async function clearSessionScopedState(): Promise<void> {
  try {
    runUserDataResetters();
  } catch {
    /* reset hook unavailable — storage purge below still applies */
  }
  removeSessionStorageKeys();
  try {
    const { useAppStore } = await import('@/stores/appStore');
    useAppStore.setState({ selectedBranchId: null, selectedCity: 'all' });
  } catch {
    /* store unavailable (tests/SSR) — storage purge above already applied */
  }
}

/**
 * Fail closed on a stale session: wipe outlet/order caches FIRST (so no
 * privileged UI can render from cache while sign-out is in flight), then
 * sign out, then wipe again in case anything re-seeded state meanwhile.
 * Returns true when a stale session was forced out. Never throws.
 */
export async function failClosedStaleSession(
  snapshot: SessionSnapshot | null | undefined,
  signOut?: (() => Promise<void>) | null,
): Promise<boolean> {
  if (!isStalePrivilegedSession(snapshot)) return false;
  await clearSessionScopedState();
  try {
    await signOut?.();
  } catch {
    /* sign-out is best-effort here; local state is already cleared */
  }
  await clearSessionScopedState();
  return true;
}
