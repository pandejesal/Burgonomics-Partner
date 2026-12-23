import { create } from 'zustand';
import {
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth, db } from '@/config/firebase';
import { doc, getDoc, Timestamp } from 'firebase/firestore';
import type { User, UserRole } from '@/types';
import { resolveChatDisplayName } from '@/utils/chatSenderName';
import { clearAppCaches, hasPersistedUserCaches } from '@/core/session/clearAppCaches';
import {
  SESSION_EXPIRED_EVENT,
  SESSION_EXPIRED_MESSAGE,
} from '@/services/partnerFunctionsApi';

export { SESSION_EXPIRED_EVENT, SESSION_EXPIRED_MESSAGE };

interface AuthState {
  user: User | null;
  firebaseUser: FirebaseUser | null;
  loading: boolean;
  error: string | null;
  /** Visible offline-grace banner text; null when fully online/verified. */
  offlineNotice: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /**
   * End a dead session locally: sign out of Firebase (best-effort — the
   * refresh token may already be revoked), drop the cached profile + app
   * caches, and leave the honest "Session expired" error. Protected routes
   * then bounce to /login. Idempotent and safe to fire from the API layer's
   * session-expired signal.
   */
  /** Clear the session after a terminal 401; an optional uid binds which identity expired. */
  expireSession: (expiredUidHint?: string | null) => Promise<void>;
  initialize: () => void;
  clearOfflineNotice: () => void;
}

// Single generic message for ALL sign-in failures — credential mismatch,
// unknown account, and missing operator role read identically, so login is
// not a user-enumeration oracle. Never surface provider err.message.
export const GENERIC_AUTH_ERROR =
  'Invalid email or password, or your account lacks operator access.';

// Offline bootstrap grace: a last-verified profile may stand in while the
// network is unreachable, but only inside this TTL and always with a
// visible banner — never silent trust.
const OFFLINE_GRACE_TTL_MS = 12 * 60 * 60 * 1000;
const CACHED_PROFILE_KEY = 'burg.partner.auth.cachedProfile';

/**
 * Only the fields the offline UI renders are written to localStorage. Email,
 * phone and the remaining `User` fields stay in memory: a cached profile is
 * device-resident PII, so it carries the minimum needed for the grace banner.
 */
type CachedUserProfile = Pick<User, 'id' | 'name' | 'role' | 'branchIds'>;

interface CachedProfile {
  /**
   * A3 #5: the Firebase UID this profile was verified for. Restoring a cache
   * without it let operator B's terminal boot show operator A's identity,
   * role and branchIds (A's PII and A's branch-scoped views) whenever the
   * transient-failure path was reached after a user switch.
   */
  uid: string;
  profile: CachedUserProfile;
  savedAt: number;
}

function readCachedProfile(firebaseUid: string | null | undefined): User | null {
  if (!firebaseUid) return null;
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(CACHED_PROFILE_KEY) : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedProfile;
    // Fail closed on ANY malformed cache: the blob is device-resident and
    // tamperable, so identity fields written by an older build (or edited
    // by hand) are re-validated exactly like a fresh login — the cache UID
    // AND the profile id must match this session, the role must be a valid
    // operator role, branchIds must be a string array, and savedAt must be
    // inside the grace TTL (a future timestamp is clock tampering, not a
    // fresher cache). Invalid/expired caches are purged so a stale identity
    // cannot linger on disk and resurrect under a later boot.
    const profile = parsed?.profile as CachedUserProfile | undefined;
    const age =
      typeof parsed?.savedAt === 'number' ? Date.now() - parsed.savedAt : Number.NaN;
    const invalid =
      !profile ||
      typeof profile !== 'object' ||
      typeof parsed.uid !== 'string' ||
      parsed.uid !== firebaseUid ||
      profile.id !== firebaseUid ||
      typeof profile.name !== 'string' ||
      profile.name.trim() === '' ||
      typeof profile.role !== 'string' ||
      !VALID_OPERATOR_ROLES.includes(profile.role) ||
      !Array.isArray(profile.branchIds) ||
      profile.branchIds.some((b) => typeof b !== 'string') ||
      Number.isNaN(age) ||
      age < 0 ||
      age > OFFLINE_GRACE_TTL_MS;
    if (invalid) {
      clearCachedProfile();
      return null;
    }
    // Explicit field pick: a cache written by an older build may still hold
    // email/phone. Never rehydrate those into the offline session.
    return {
      id: profile.id,
      name: profile.name,
      email: '',
      role: profile.role,
      branchIds: [...profile.branchIds],
      cityIds: [],
      phone: '',
      createdAt: Timestamp.now(),
    };
  } catch {
    clearCachedProfile();
    return null;
  }
}

function writeCachedProfile(uid: string, profile: User): void {
  try {
    if (typeof window === 'undefined') return;
    const { id, name, role, branchIds } = profile;
    window.localStorage.setItem(
      CACHED_PROFILE_KEY,
      JSON.stringify({
        uid,
        profile: { id, name, role, branchIds },
        savedAt: Date.now(),
      } satisfies CachedProfile)
    );
  } catch {
    /* quota exceeded or restricted — grace simply unavailable */
  }
}

function clearCachedProfile(): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(CACHED_PROFILE_KEY);
  } catch {
    /* ignore */
  }
}

/** True for network/offline failures as opposed to definitive authz denials. */
export function isTransientAuthError(err: any): boolean {
  const code = String(err?.code || '');
  if (code === 'auth/network-request-failed') return true;
  if (code.includes('unavailable') || code.includes('deadline-exceeded')) return true;
  if (code.includes('network') || code.includes('offline') || code.includes('Failed to fetch')) return true;
  const msg = String(err?.message || '');
  return (
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('Failed to fetch') ||
    msg.includes('NetworkError')
  );
}

/**
 * True for the dead-session verdicts a FORCED refresh returns after a
 * server-side role change/revocation or account disable — as opposed to a
 * transient network failure, which must keep offline grace. Exported for
 * tests: bootstrap must expire on these, never swallow them.
 */
const DEAD_SESSION_CODES = new Set([
  'auth/user-token-revoked',
  'auth/user-token-expired',
  'auth/id-token-expired',
  'auth/invalid-user-token',
  'auth/invalid-refresh-token',
  'auth/user-disabled',
  'auth/session-expired',
]);

export function isDeadSessionError(err: unknown): boolean {
  const code = String((err as { code?: unknown } | null)?.code ?? '');
  return DEAD_SESSION_CODES.has(code);
}

const VALID_OPERATOR_ROLES: UserRole[] = [
  'brand_owner',
  'developer',
  'support',
  'regional_manager',
  'branch_owner',
  'branch_staff',
];

// Exported for tests: pins the fail-closed contract (unknown role → null →
// denied login), which no caller may weaken without breaking the suite.
//
// Role authority: admins/{uid} is the SOLE source of the operator role.
// users/{uid}.role is brand-writable (firestore.rules users-update arm) and
// is never trusted for the operator UI — only for suspension state and
// display-field (name/avatar/phone) fallback. Token claims survive only as a
// last resort when no admins doc exists.
//
// Suspension: an explicit `active === false` on EITHER the admins doc or the
// users doc (the server-owned suspension mirror consulted by firestore.rules
// staffActive()) denies the session. A missing `active` reads as
// legacy-active — the flag postdates existing docs, so only explicit false
// suspends.
export async function resolveUserProfile(firebaseUser: FirebaseUser): Promise<User | null> {
  try {
    // 1. Check admins collection (Primary administrative registry)
    const adminDocRef = doc(db, 'admins', firebaseUser.uid);
    const adminDocSnap = await getDoc(adminDocRef);

    if (adminDocSnap.exists()) {
      const data = adminDocSnap.data();
      const rawRole = typeof data.role === 'object' ? data.role?.name : data.role;
      // Fail closed: a missing or unrecognized role must NEVER resolve to a
      // privileged role. Returning null denies login (signIn throws, bootstrap
      // signs out) instead of silently escalating typos like 'Branch_Owner'
      // — or 'customer' — to superadmin.
      if (typeof rawRole !== 'string' || !VALID_OPERATOR_ROLES.includes(rawRole as UserRole)) {
        console.warn(`[auth] Denying login: unrecognized operator role "${String(rawRole)}"`);
        return null;
      }
      const role = rawRole as UserRole;

      // Display-field fallback only: the users doc is best-effort here — a
      // definitive read denial must not break an admins-doc login, while an
      // offline failure still propagates to offline grace via the outer catch.
      let userData: Record<string, any> | null = null;
      try {
        const userDocSnap = await getDoc(doc(db, 'users', firebaseUser.uid));
        if (userDocSnap.exists()) userData = userDocSnap.data() as Record<string, any>;
      } catch (err) {
        if (isTransientAuthError(err)) throw err;
      }

      // Suspended operators get no session: explicit active === false on the
      // admins doc or on the server-owned users suspension mirror denies.
      if (data.active === false || userData?.active === false) {
        console.warn(`[auth] Denying login: suspended operator account "${firebaseUser.uid}"`);
        return null;
      }

      const branchIds: string[] = Array.isArray(data.branchIds)
        ? data.branchIds
        : data.assignedStoreId
        ? [data.assignedStoreId]
        : data.branchId
        ? [data.branchId]
        : [];

      const cityIds: string[] = Array.isArray(data.cityIds)
        ? data.cityIds
        : data.city
        ? [data.city]
        : [];

      return {
        id: firebaseUser.uid,
        // The displayed name is also the chat identity: admins first for
        // staff, users only as a display-field fallback, then the exact role
        // label. Never an email prefix or free text.
        name: resolveChatDisplayName({
          role,
          adminsDoc: data,
          usersDoc: userData,
          firebaseUser,
        }),
        email: firebaseUser.email || data.email || '',
        role,
        branchIds,
        cityIds,
        phone:
          data.phone ||
          (typeof userData?.phone === 'string' && userData.phone) ||
          '',
        avatar:
          data.avatar ||
          (typeof userData?.avatar === 'string' && userData.avatar) ||
          undefined,
        createdAt: data.createdAt || Timestamp.now(),
      };
    }

    // 2. Check users collection — suspension state and display fields ONLY.
    // The users doc NEVER confers an operator role: role/tenant fields are
    // brand-writable, so a forged users/{uid}.role must not render operator
    // UI (the server already 403s such callers via staffActive()). A
    // definitive read failure here denies (fail closed, as before); only
    // offline failures propagate to grace. Operators without an admins doc
    // fall through to the server-minted token claim below.
    const userDocRef = doc(db, 'users', firebaseUser.uid);
    const userDocSnap = await getDoc(userDocRef);
    const suspendedUserData = userDocSnap.exists()
      ? (userDocSnap.data() as Record<string, any>)
      : null;

    if (suspendedUserData?.active === false) {
      console.warn(`[auth] Denying login: suspended operator account "${firebaseUser.uid}"`);
      return null;
    }

    // 3. Check custom claims on token — last resort only (no admins doc, so
    // no registry role to contradict). Server-minted, unlike users/{uid}.role.
    const tokenResult = await firebaseUser.getIdTokenResult();
    const rawTokenRole =
      typeof tokenResult.claims.role === 'object'
        ? (tokenResult.claims.role as any)?.name
        : tokenResult.claims.role;
    const tokenRole = rawTokenRole as UserRole;
    // A string-shaped branchIds claim ("branch_x") used to pass the cast and
    // break `in` queries downstream (string slice / per-character match).
    const claimBranchIds = tokenResult.claims.branchIds;
    const claimCityIds = tokenResult.claims.cityIds;
    if (typeof rawTokenRole === 'string' && VALID_OPERATOR_ROLES.includes(tokenRole) && (rawTokenRole as string) !== 'customer') {
      return {
        id: firebaseUser.uid,
        // No admins doc exists here, so the only stored display fields come
        // from users/{uid}; otherwise the role label is the whole identity.
        // Token claims and email never become a sender name.
        name: resolveChatDisplayName({
          role: tokenRole,
          usersDoc: suspendedUserData,
          firebaseUser,
        }),
        email: firebaseUser.email || '',
        role: tokenRole,
        branchIds: Array.isArray(claimBranchIds)
          ? claimBranchIds.filter((b): b is string => typeof b === 'string')
          : typeof claimBranchIds === 'string'
          ? [claimBranchIds]
          : [],
        cityIds: Array.isArray(claimCityIds)
          ? claimCityIds.filter((c): c is string => typeof c === 'string')
          : typeof claimCityIds === 'string'
          ? [claimCityIds]
          : [],
        phone: '',
        createdAt: Timestamp.now(),
      };
    }

    return null;
  } catch (err) {
    // Transient (offline) failures are NOT denials: rethrow so callers can
    // apply offline grace instead of signing the user out. Anything else is
    // a definitive fail-closed denial.
    if (isTransientAuthError(err)) throw err;
    console.error('Error resolving operator profile from Firestore:', err);
    return null;
  }
}

// Module-level guard: useAuth() runs in several hooks, and without this
// every mount stacked another onAuthStateChanged listener (duplicate
// profile reads per sign-in event). Single registration per page load.
let authListenerRegistered = false;

// Set when a forced bootstrap refresh proves the session dead, so the
// queued onAuthStateChanged(null) keeps the honest message instead of
// silently clearing it. Cleared by expireSession / the null branch.
let pendingSessionExpiredMessage = false;
let sessionExpiryInFlight: Promise<void> | null = null;
let sessionExpiredListener: ((event: Event) => void) | null = null;

/**
 * Monotonic session generation, bumped on every successful sign-in. A
 * sign-out that started under generation N must never clear state when a
 * newer login (generation N+1) has already landed — credential rotation on
 * a shared terminal would otherwise let the OLD operator's slow sign-out
 * destroy the NEW operator's live session.
 */
let authSessionGeneration = 0;

/**
 * Session-end push cleanup shared by signOut, expireSession, the denied
 * operator path and Firebase's null event. The bounded detach logic (topics,
 * confirmed-detach-only token clear, pending replay record) lives in
 * pushNotifications.detachPushSession so it is testable as one unit; this
 * wrapper only guarantees it never throws into the sign-out path.
 */
async function endPushSession(uidHint?: string | null): Promise<void> {
  try {
    const { detachPushSession } = await import('@/shared/platform/pushNotifications');
    await detachPushSession(uidHint);
  } catch (err) {
    console.warn('Session-end push cleanup skipped:', err);
  }
}

/** Test seam: detach the module-level listeners so a fresh module can boot. */
export function __resetAuthListenersForTests(): void {
  if (sessionExpiredListener && typeof window !== 'undefined') {
    window.removeEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener);
  }
  sessionExpiredListener = null;
  authListenerRegistered = false;
  pendingSessionExpiredMessage = false;
  sessionExpiryInFlight = null;
  authSessionGeneration = 0;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  firebaseUser: null,
  loading: true,
  error: null,
  offlineNotice: null,

  clearOfflineNotice: () => set({ offlineNotice: null }),

  expireSession: async (expiredUidHint?: string | null) => {
    if (sessionExpiryInFlight) return sessionExpiryInFlight;
    const before = get();
    // Already expired: a second signal (concurrent 401s, the null auth event)
    // must not re-sign-out or loop.
    if (!before.user && !before.firebaseUser && before.error === SESSION_EXPIRED_MESSAGE) {
      return;
    }
    const storeUid = before.firebaseUser?.uid ?? auth.currentUser?.uid ?? null;
    // A stale request's terminal 401 (from a previous login) must never expire
    // the newer, healthy session that replaced it on this shared terminal.
    if (expiredUidHint && storeUid && expiredUidHint !== storeUid) {
      return;
    }
    const expiredUid = expiredUidHint ?? storeUid;
    sessionExpiryInFlight = (async () => {
      // A newer login may already have replaced the expired session (another
      // tab, or a fast re-login). Signing out "the current user" would then
      // destroy the live session instead of the expired one.
      const sessionToExpire = auth.currentUser;
      if (expiredUid && sessionToExpire && sessionToExpire.uid !== expiredUid) {
        pendingSessionExpiredMessage = false;
        return;
      }
      // Release push identity while the (expired but still decodable) auth
      // session is usable: topics first, then the token detach. Best-effort.
      await endPushSession(expiredUid);
      try {
        await firebaseSignOut(auth);
      } catch (err) {
        // The refresh token is already revoked — local state below is the
        // authoritative cleanup; a failed remote sign-out must not strand it.
        console.warn('Session-expiry sign-out failed (clearing locally):', err);
      }
      // A newer login won the race while sign-out was in flight — its
      // session is live; never clobber it with this stale expiry.
      const liveUid = auth.currentUser?.uid ?? null;
      if (expiredUid && liveUid && liveUid !== expiredUid) {
        pendingSessionExpiredMessage = false;
        return;
      }
      pendingSessionExpiredMessage = false;
      clearCachedProfile();
      clearAppCaches();
      set({
        user: null,
        firebaseUser: null,
        loading: false,
        error: SESSION_EXPIRED_MESSAGE,
        offlineNotice: null,
      });
    })();
    try {
      await sessionExpiryInFlight;
    } finally {
      sessionExpiryInFlight = null;
    }
  },

  signIn: async (email: string, password: string) => {
    let attemptedUid: string | null = null;
    try {
      set({ error: null, loading: true, offlineNotice: null });
      const result = await signInWithEmailAndPassword(auth, email.trim(), password);
      attemptedUid = result.user.uid;

      // Verify legitimate operator role from Firestore / Auth token
      let profile: User | null;
      try {
        profile = await resolveUserProfile(result.user);
      } catch (err) {
        // Offline during verification: do NOT mint, do NOT sign out an
        // existing session — surface a generic error and keep state.
        if (isTransientAuthError(err)) {
          const prev = get();
          // Only preserve a session when it is the SAME operator this attempt
          // signed in as. After a user switch the previous identity must not
          // be restored over the new Firebase session.
          const foreignPrevious =
            !!prev.firebaseUser &&
            prev.firebaseUser.uid !== result.user.uid;
          if (foreignPrevious) {
            set({
              error: 'Network unavailable. Check your connection and try again.',
              loading: false,
              user: null,
              firebaseUser: null,
              offlineNotice: null,
            });
            throw err;
          }
          set({
            error: 'Network unavailable. Check your connection and try again.',
            loading: false,
            user: prev.user,
            firebaseUser: prev.firebaseUser ?? result.user,
            // Preserve the offline-grace banner: this preserved session is
            // still unverified, so it must not masquerade as a live one.
            offlineNotice: prev.offlineNotice,
          });
          throw err;
        }
        throw err;
      }

      // The profile read awaited a network round-trip. If the operator signed
      // in as someone else meanwhile, this result belongs to a dead attempt:
      // writing it would overwrite the newer identity while Firebase is the
      // other user. Abort without touching state.
      const liveSignInUid = auth.currentUser?.uid ?? null;
      // Treat a null session as a dead attempt too: another tab may have
      // signed out (or the token may have been revoked) while the profile
      // read was in flight. Writing the profile then would mint a signed-in
      // store on top of a session that no longer exists.
      if (liveSignInUid !== result.user.uid) {
        throw new Error(GENERIC_AUTH_ERROR);
      }

      if (!profile) {
        await firebaseSignOut(auth);
        clearCachedProfile();
        clearAppCaches(); // Suspended/unknown operators leave no app state behind.
        throw new Error(GENERIC_AUTH_ERROR);
      }

      // A direct operator switch on the public /login route never runs
      // signOut(), so the previous operator's QueryClient + CRM/marketing
      // localStorage would survive into the new session. Purge on a uid change.
      const previousUid = get().firebaseUser?.uid ?? null;
      if (previousUid && previousUid !== result.user.uid) clearAppCaches();
      writeCachedProfile(result.user.uid, profile);
      authSessionGeneration += 1;
      set({
        user: profile,
        firebaseUser: result.user,
        loading: false,
        error: null,
        offlineNotice: null,
      });
    } catch (err: any) {
      // Single generic message for every sign-in failure: no oracle.
      // A preserved session above already set its state; don't clobber it.
      // A LATER login that already won the race must also survive this stale
      // attempt's catch (clearing it would null the live session).
      const supersededByNewerLogin =
        !!attemptedUid &&
        !!auth.currentUser?.uid &&
        auth.currentUser.uid !== attemptedUid;
      if (supersededByNewerLogin) {
        set({ loading: false });
        throw err;
      }
      const preserved = get().user !== null && isTransientAuthError(err);
      if (!preserved) {
        set({ error: GENERIC_AUTH_ERROR, loading: false, user: null, firebaseUser: null });
      } else {
        set({ loading: false });
      }
      throw err;
    }
  },

  signOut: async () => {
    // Fence: capture the uid + generation this sign-out belongs to. If a
    // newer login lands while the awaits below are in flight, this stale
    // sign-out must not clear the live session or its caches.
    const generationAtStart = authSessionGeneration;
    const uidAtStart = get().firebaseUser?.uid ?? auth.currentUser?.uid ?? null;
    const superseded = () =>
      authSessionGeneration !== generationAtStart ||
      (!!auth.currentUser && !!uidAtStart && auth.currentUser.uid !== uidAtStart);
    // Release this device's push identity BEFORE signing out (the endpoints
    // require auth). Shared helper: same bounded path as expiry/denial/null.
    // A failed detach keeps the token and persists a replay record instead of
    // clearing it, so the next operator is never push-dead behind a stale
    // binding while the previous one keeps receiving.
    await endPushSession(uidAtStart);
    if (superseded()) return;
    try {
      await firebaseSignOut(auth);
    } catch (err) {
      console.warn('SignOut error:', err);
    }
    if (superseded()) return;
    clearCachedProfile();
    clearAppCaches(); // Clear all app caches (QueryClient, localStorage user-data) to prevent cross-user leaks
    set({ user: null, firebaseUser: null, error: null, loading: false, offlineNotice: null });
  },

  initialize: () => {
    if (authListenerRegistered) return;
    authListenerRegistered = true;
    // The API layer emits this after a 401 survives its one forced-refresh
    // retry. Clearing the session here is what routes the terminal to
    // /login (ProtectedRoute) with the "Session expired" error — no reload,
    // and no redirect loop: expiry signs out, and the null event below is
    // a no-op once the session is already gone.
    // `typeof window` is not enough: non-DOM test doubles define `window`
    // without the EventTarget methods. Only register when the API exists.
    if (
      typeof window !== 'undefined' &&
      typeof (window as any).addEventListener === 'function'
    ) {
      sessionExpiredListener = (event: Event) => {
        const detail = (event as CustomEvent<{ uid?: string | null }>).detail;
        void get().expireSession(detail?.uid ?? null);
      };
      window.addEventListener(SESSION_EXPIRED_EVENT, sessionExpiredListener);
    }
    onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        // Force-refresh once per bootstrap so a revoked/downgraded role or
        // disabled account takes effect immediately instead of lingering
        // until the hourly token rotation.
        try {
          await firebaseUser.getIdToken(true);
        } catch (err) {
          if (isDeadSessionError(err)) {
            // Revoked refresh token / disabled account: the session is
            // PROVEN dead. Expire it now (honest message + cache purge)
            // instead of falling through to cached claims that would 401
            // on every action until the token ages out.
            const liveUid = auth.currentUser?.uid ?? null;
            if (!liveUid || liveUid === firebaseUser.uid) {
              pendingSessionExpiredMessage = true;
              await get().expireSession();
            }
            return;
          }
          // Transient (offline) refresh failure — fall through to cached
          // claims / offline grace below.
        }
        let profile: User | null = null;
        let transient = false;
        try {
          profile = await resolveUserProfile(firebaseUser);
        } catch (err) {
          transient = isTransientAuthError(err);
          if (!transient) {
            console.error('Error resolving operator profile from Firestore:', err);
          }
        }
        // The callback awaits a network round-trip. If the operator signed out
        // (or switched) in the meantime, this result now belongs to a dead
        // session — writing it would resurrect the previous identity and
        // rewrite the cache that sign-out just cleared. Real Firebase reports
        // a mid-lookup sign-out as `currentUser === null`, which must block
        // exactly like a different live uid; only a wholly absent property
        // (`undefined`, non-Firebase test doubles) is tolerated.
        if (auth.currentUser !== undefined && auth.currentUser?.uid !== firebaseUser.uid) return;
        if (profile) {
          writeCachedProfile(firebaseUser.uid, profile);
          set({
            user: profile,
            firebaseUser,
            loading: false,
            error: null,
            offlineNotice: null,
          });
        } else if (transient) {
          // Offline grace: restore the last VERIFIED profile inside its TTL
          // with a visible banner. Expired/absent/OTHER-user cache → loading
          // clears with no session (never silent trust, never sign-out loop).
          // A3 #5: the cache must belong to THIS signed-in UID — a terminal
          // shared by two operators must not show the first one's identity.
          const cached = readCachedProfile(firebaseUser.uid);
          if (cached) {
            set({
              user: cached,
              firebaseUser,
              loading: false,
              error: null,
              offlineNotice:
                'Offline — showing your last verified session and ROLE. A role change or suspension made since then takes effect only after you reconnect.',
            });
          } else {
            set({ user: null, firebaseUser: null, loading: false, offlineNotice: null });
          }
        } else {
          // Account signed in but lacking partner/admin role (or suspended):
          // release push identity while auth is still usable, then sign out,
          // drop every trace of the session, and surface the existing generic
          // copy — never which of the two applied.
          await endPushSession(firebaseUser.uid);
          await firebaseSignOut(auth);
          clearCachedProfile();
          clearAppCaches(); // Suspended/unknown operators leave no app state behind.
          set({
            user: null,
            firebaseUser: null,
            loading: false,
            error: 'Session expired or account lacking operator permissions.',
            offlineNotice: null,
          });
        }
      } else {
        // A3 #5: no signed-in user means any cached profile is now stale
        // identity — clear it so a later boot cannot restore it under someone
        // else's session. Firebase can end a session itself (revoked refresh
        // token, disabled account) without running signOut(), so purge the app
        // caches too: a suspended operator's CRM/marketing/React Query data
        // must not be served to the next person on a shared terminal.
        const hadSession = get().user !== null || get().firebaseUser !== null;
        // Firebase can end a session itself (revoked refresh token, disabled
        // account) without running signOut(). Reuse the bounded session-end
        // helper with the departing uid as hint (auth is already null here).
        if (hadSession) await endPushSession(get().firebaseUser?.uid ?? null);
        clearCachedProfile();
        // A reload keeps the localStorage caches but not the in-memory session,
        // so `hadSession` alone misses a dead restored session. Purge when
        // either a live session ended or user-data caches are still on disk.
        if (hadSession || hasPersistedUserCaches()) clearAppCaches();
        // Keep the honest expiry message if a dead-session verdict queued
        // this null (expireSession may not have run yet when it lands).
        const expiredError = pendingSessionExpiredMessage ? SESSION_EXPIRED_MESSAGE : undefined;
        pendingSessionExpiredMessage = false;
        set({
          user: null,
          firebaseUser: null,
          loading: false,
          ...(expiredError ? { error: expiredError } : {}),
        });
      }
    });
  },
}));
