import { queryClient } from '@/App';
import { resetKDSAlarmState } from '@/utils/kdsAudio';
import {
  USER_DATA_LOCALSTORAGE_KEYS,
  USER_DATA_LOCALSTORAGE_PREFIXES,
  storageKeysWithPrefixes,
} from './userDataStorageKeys';
import { runUserDataResetters } from './userDataResetRegistry';

export {
  USER_DATA_LOCALSTORAGE_KEYS,
  USER_DATA_LOCALSTORAGE_PREFIXES,
} from './userDataStorageKeys';

/**
 * True when user-data caches are still on disk. A reloaded terminal has an
 * empty in-memory store, so the auth listener cannot infer a previous operator
 * from memory alone; this lets the null transition purge a dormant session's
 * caches without wiping an untouched terminal.
 *
 * Exact keys plus dynamic prefixed families (Petpooja outbox, per-outlet POS
 * sync-pending ledgers) both count: they carry customer/order data and must
 * trigger the same dormant-session purge.
 */
export function hasPersistedUserCaches(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const storage = window.localStorage;
    if (!storage) return false;
    const hasExactKey = USER_DATA_LOCALSTORAGE_KEYS.some((key) => {
      try {
        return storage.getItem(key) !== null;
      } catch {
        return false;
      }
    });
    if (hasExactKey) return true;
    return storageKeysWithPrefixes(storage, USER_DATA_LOCALSTORAGE_PREFIXES).length > 0;
  } catch {
    return false;
  }
}

/**
 * Clears all app-level caches on sign-out to prevent cross-user data leaks
 * on shared POS/KDS terminals.
 * Best-effort: each removal is individually try/caught so one failure
 * doesn't block the rest. Never throws.
 */
export function clearAppCaches(): void {
  // 1. React Query cache (module-scoped, staleTime 30s)
  try {
    queryClient.clear();
  } catch (e) {
    console.warn('[clearAppCaches] queryClient.clear() failed:', e);
  }

  // 2. In-memory admin storage singletons (registered by loaded admin chunks)
  //    Clear memory before touching storage so a mounted subscriber cannot
  //    re-persist the previous operator's records after the purge below.
  try {
    runUserDataResetters();
  } catch (e) {
    console.warn('[clearAppCaches] runUserDataResetters() failed:', e);
  }

  // 3. localStorage user-data keys (fixed keys + dynamic per-outlet families)
  if (typeof window !== 'undefined') {
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch (e) {
      console.warn('[clearAppCaches] localStorage unreadable:', e);
    }
    for (const key of USER_DATA_LOCALSTORAGE_KEYS) {
      try {
        localStorage.removeItem(key);
      } catch (e) {
        console.warn(`[clearAppCaches] localStorage.removeItem("${key}") failed:`, e);
      }
    }
    const prefixedKeys = storage
      ? storageKeysWithPrefixes(storage, USER_DATA_LOCALSTORAGE_PREFIXES)
      : [];
    for (const key of prefixedKeys) {
      try {
        localStorage.removeItem(key);
      } catch (e) {
        console.warn(`[clearAppCaches] localStorage.removeItem("${key}") failed:`, e);
      }
    }
  }

  // 4. KDS in-memory pending bumps are cleared by the hook's own cleanup
  //    when the component unmounts (useKDSRealtimeStream returns unsubscribe)

  // 5. KDS alarm scope (module state)
  try {
    resetKDSAlarmState();
  } catch (e) {
    console.warn('[clearAppCaches] resetKDSAlarmState() failed:', e);
  }
}