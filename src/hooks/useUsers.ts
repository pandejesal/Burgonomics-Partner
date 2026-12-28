import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { db } from '@/config/firebase';
import {
  collection,
  query,
  limit,
  startAfter,
  getDoc,
  getDocs,
  doc,
  updateDoc,
  Timestamp,
} from 'firebase/firestore';
import type { UserRole } from '@/types';
import { hashPinSimple } from '@/core/auth/pinHelpers';
import { buildStaffInvitePayload } from '@/features/users/staffInvitePayload';

/** Firestore rules intentionally deny most staff reads (users/{uid} is
 * owner-or-brand). A denied read is an HONEST empty — any other failure
 * propagates (Runbook §8: no fake data masks broken wiring). */
export function isPermissionDenied(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: string }).code === 'permission-denied'
  );
}

/**
 * Dev-only seed roster (Runbook §8). [DEMO]-prefixed names, and NO invented
 * presence/session claims (no "Live in KDS" / "Just now") — a demo roster is
 * a UI fixture, not a record that anyone is online. PIN hashes exist only for
 * the dev demo login and authenticate nothing (sessions roster is empty).
 */
/**
 * Build-time DEV gate (round-1 idiom from paymentsData.ts): the roster
 * literals live inside an `import.meta.env.DEV ? ... : []` ternary so the
 * minifier folds the whole branch away from production bundles. The exported
 * function keeps its signature so callers and honesty tests are unchanged.
 */
const DEMO_SEED_ROSTER: TeamUser[] = import.meta.env.DEV
  ? [
    {
      id: 'user_aarav_brand',
      name: '[DEMO] Aarav Mehta',
      email: 'aarav.mehta@burgonomics.in',
      phone: '+91 98251 00001',
      role: 'brand_owner' as UserRole,
      active: true,
      pinSet: true,
      hashedPin: hashPinSimple('9999'),
      cityIds: ['Surat', 'Ahmedabad', 'Mumbai', 'Vadodara'],
      createdAt: Timestamp.fromMillis(Date.now() - 60 * 24 * 60 * 60 * 1000),
    },
    {
      id: 'user_ananya_reg',
      name: '[DEMO] Ananya Deshmukh',
      email: 'ananya.deshmukh@burgonomics.in',
      phone: '+91 97654 88123',
      role: 'regional_manager' as UserRole,
      active: true,
      pinSet: true,
      hashedPin: hashPinSimple('7777'),
      cityIds: ['Ahmedabad', 'Surat'],
      branchIds: ['branch_surat_01', 'branch_ahmedabad_01'],
      createdAt: Timestamp.fromMillis(Date.now() - 30 * 24 * 60 * 60 * 1000),
    },
    {
      id: 'user_sanjay_owner',
      name: '[DEMO] Sanjay Patel',
      email: 'sanjay.patel@burgonomics.in',
      phone: '+91 98765 43210',
      role: 'branch_owner' as UserRole,
      active: true,
      pinSet: true,
      hashedPin: hashPinSimple('5678'),
      branchIds: ['branch_surat_01'],
      cityIds: ['Surat'],
      createdAt: Timestamp.fromMillis(Date.now() - 45 * 24 * 60 * 60 * 1000),
    },
    {
      id: 'user_ramesh_kitchen',
      name: '[DEMO] Ramesh Patel',
      email: 'ramesh.kitchen@burgonomics.in',
      phone: '+91 98765 43219',
      role: 'branch_staff' as UserRole,
      active: true,
      pinSet: true,
      hashedPin: hashPinSimple('1234'),
      branchIds: ['branch_surat_01'],
      cityIds: ['Surat'],
      createdAt: Timestamp.fromMillis(Date.now() - 20 * 24 * 60 * 60 * 1000),
    },
    {
      // W7-R4 owner constraint: the support seat is a ROLE mailbox on the
      // owner's domain, not one person's address masquerading as the desk.
      id: 'user_support_desk',
      name: '[DEMO] Support Desk',
      email: 'support@burgonomics.com',
      phone: '+91 98200 99887',
      role: 'support' as UserRole,
      active: true,
      pinSet: true,
      hashedPin: hashPinSimple('4321'),
      cityIds: ['Surat', 'Ahmedabad'],
      createdAt: Timestamp.fromMillis(Date.now() - 15 * 24 * 60 * 60 * 1000),
    },
    {
      id: 'user_alex_dev',
      name: '[DEMO] Alex',
      email: 'alex.dev@burgonomics.in',
      phone: '+91 99999 88888',
      role: 'developer' as UserRole,
      active: true,
      pinSet: true,
      hashedPin: hashPinSimple('0000'),
      createdAt: Timestamp.fromMillis(Date.now() - 90 * 24 * 60 * 60 * 1000),
    },
  ]
  : [];

export function demoSeedRoster(): TeamUser[] {
  return DEMO_SEED_ROSTER;
}

export interface TeamUser {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: UserRole;
  branchIds?: string[];
  cityIds?: string[];
  active?: boolean;
  /** True when reading users/{uid} failed (distinct from an absent/inactive profile). */
  profileReadFailed?: boolean;
  pin?: string;
  hashedPin?: string;
  pinSet?: boolean;
  lastActiveAt?: string;
  createdAt?: any;
  invitedBy?: string;
  updatedAt?: any;
}

/** Fields that are enforced from Firebase Auth custom claims, not Firestore. */
const CLAIM_FIELDS = ['role', 'branchIds', 'cityIds'] as const;

export interface PersistUserUpdateArgs {
  userId: string;
  updates: Partial<TeamUser>;
  /** Current roster row, used to keep claim scope complete on a partial edit. */
  current?: TeamUser;
}

/**
 * Claims succeeded but the follow-up profile write failed — the edit is
 * PARTIALLY applied, which is neither "saved" nor "NOT saved". Carries the
 * exact profile patch so the caller can retry ONLY that write (re-running
 * assignRole would revoke the target's tokens again for no benefit). The
 * underlying profile-write failure is preserved as `cause`.
 */
export class PartialProfileUpdateError extends Error {
  readonly code = 'partial-user-update' as const;
  readonly partial = true as const;
  readonly claimsApplied = true as const;
  readonly userId: string;
  /** Profile-only patch (claim fields already stripped) safe to retry as-is. */
  readonly profileUpdates: Partial<TeamUser>;
  readonly retryUpdates: Partial<TeamUser>;
  readonly profileWriteError: unknown;

  constructor(userId: string, profileUpdates: Partial<TeamUser>, cause: unknown) {
    super(
      'Partial failure: role/access claims were saved, but the profile write failed and the ' +
        'profile details were not saved. Retry to save only the profile details — the ' +
        `role/access change is already applied. (${cause instanceof Error ? cause.message : String(cause)})`
    );
    this.name = 'PartialUserUpdateError';
    Object.setPrototypeOf(this, new.target.prototype);
    this.userId = userId;
    this.profileUpdates = profileUpdates;
    this.retryUpdates = profileUpdates;
    this.profileWriteError = cause;
    (this as { cause?: unknown }).cause = cause;
  }
}

/** Alias matching the error's runtime `name`. */
export const PartialUserUpdateError = PartialProfileUpdateError;

export function isPartialProfileUpdateError(err: unknown): err is PartialProfileUpdateError {
  if (err instanceof PartialProfileUpdateError) return true;
  // Duck-typed fallback: a mutation-layer wrap must not lose the distinction.
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { claimsApplied?: unknown }).claimsApplied === true &&
    (err as { partial?: unknown }).partial === true
  );
}

export const isPartialUserUpdateError = isPartialProfileUpdateError;

/**
 * Applies a staff edit. Role / branch / city changes are AUTHORIZATION
 * changes: they go through POST /auth/assignRole, which sets the target's
 * custom claims, revokes refresh tokens and mirrors users/{uid} + admins/{uid}.
 * A direct users/{uid} write here would leave the server reading stale claims
 * while the UI claimed the new role (PAR-02). Non-privileged profile fields
 * (name, phone, PIN) keep the direct write.
 *
 * Failures propagate: a refused claims change must never look saved.
 */
export async function persistUserUpdate({
  userId,
  updates,
  current,
}: PersistUserUpdateArgs): Promise<void> {
  const changesClaims = CLAIM_FIELDS.some((field) => field in updates);
  const profileUpdates: Partial<TeamUser> = { ...updates };
  for (const field of CLAIM_FIELDS) delete profileUpdates[field];
  // PIN state is SERVER-OWNED and there is no PIN set/verify route: a 4-digit
  // PIN hashed in the browser and written to users/{uid} is client-asserted
  // security theatre (and the rules do not deny the fields). Refuse it loudly
  // and never write hashedPin/pinSet from the console.
  if (updates.pin) {
    throw new Error(
      'A POS PIN cannot be set from the partner console: PIN state is server-owned and no PIN exchange is enabled yet.'
    );
  }
  delete profileUpdates.pin;
  delete profileUpdates.hashedPin;
  delete profileUpdates.pinSet;

  if (changesClaims) {
    const role = updates.role ?? current?.role;
    if (!role) {
      // Sending a guessed role would silently rewrite someone's access.
      throw new Error(
        'Cannot change role or outlet access: the current role is unknown. Reload the team list and retry.'
      );
    }
    if (!current) {
      // The row left the cached roster before save. The server treats an
      // explicit [] as a deliberate clear, so there is no safe scope to send:
      // refuse and write nothing.
      throw new Error(
        'Cannot change role or outlet access: this team member is no longer in the loaded roster. Reload the team list and retry.'
      );
    }
    // A partial edit must carry the rest of the claim scope: the server treats
    // an explicit [] as a deliberate clear, so only a resolved roster row can
    // supply the fields this edit leaves out.
    const branchIds = updates.branchIds ?? current.branchIds ?? [];
    const cityIds = updates.cityIds ?? current.cityIds ?? [];
    const { partnerFunctionsApi } = await import(
      "@/services/partnerFunctionsApi"
    );
    await partnerFunctionsApi.assignUserRole({
      targetUid: userId,
      role,
      branchIds,
      cityIds,
    });
  }

  if (Object.keys(profileUpdates).length === 0) return; // nothing but claims

  const userRef = doc(db, 'users', userId);
  // F21: no create-on-fail fallback. The old
  // `.catch(() => setDoc(…, { merge: true }))` turned a denied update — or one
  // aimed at a member deleted since the roster loaded — into a fresh
  // `users/{uid}` profile document with no role and no claims, i.e. a ghost
  // account. A refused profile write now rejects and writes nothing.
  try {
    await updateDoc(userRef, {
      ...profileUpdates,
      updatedAt: Timestamp.now(),
    });
  } catch (err) {
    // Claims already applied (server-side, irreversible from here): reporting
    // a plain failure would lie — the role/access change DID land. Surface a
    // distinct partial failure carrying the unsaved profile patch for retry.
    // With no claims change, the original error propagates untouched.
    if (changesClaims) {
      throw new PartialProfileUpdateError(userId, profileUpdates, err);
    }
    throw err;
  }
}

/** Text fields arrive from Firestore as unknown — null/numbers must not reach
 * `.toLowerCase()` or `.charAt()` in the roster render. Numbers are shown as
 * text; objects/booleans are not a name/email and collapse to an empty string. */
function asTeamText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return '';
}

function asTeamStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/** ISO string for a valid Date, or undefined for an invalid one. `new Date(1e20)`
 * is constructible but its `toISOString()` throws RangeError, which used to abort
 * the whole roster render. */
function teamTimeIso(date: Date): string | undefined {
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** Firestore Timestamp / Date / number -> render-safe ISO string. Never let a
 * Timestamp object reach a React child (`Objects are not valid as a React child`). */
function asTeamTime(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') return value || undefined;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return teamTimeIso(new Date(value));
  }
  const candidate = value as { toDate?: () => unknown; seconds?: unknown };
  try {
    if (typeof candidate.toDate === 'function') {
      const date = candidate.toDate();
      const iso = date instanceof Date ? teamTimeIso(date) : undefined;
      if (iso) return iso;
    }
    if (typeof candidate.seconds === 'number' && Number.isFinite(candidate.seconds)) {
      return teamTimeIso(new Date(candidate.seconds * 1000));
    }
  } catch {
    // fall through to undefined
  }
  return undefined;
}

/**
 * Normalizes one raw `users/{uid}` document into the roster contract.
 *
 * This is display normalization only: an unknown/blank role is preserved as
 * empty/unknown for the generic badge and never promoted to a known role, so
 * no RBAC claim is fabricated. `active`/`pinSet` are FAIL-CLOSED, matching the
 * server (`isAccountActive` requires `active === true`): a missing flag is
 * shown as "not active"/"no PIN", never optimistically as true - a roster that
 * claims an unprovisioned operator is live invites dispatch to a closed account.
 */
export function normalizeTeamUserDoc(id: string, raw: unknown): TeamUser {
  const data =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : ({} as Record<string, unknown>);

  return {
    id: asTeamText(id) || asTeamText(data.id),
    name: asTeamText(data.name),
    email: asTeamText(data.email),
    phone: asTeamText(data.phone),
    // Preserve the raw role string for display; do not map an unknown role to a
    // privileged one. RolePermissionBadge falls back to "Staff".
    role: (typeof data.role === 'string' ? data.role : '') as UserRole,
    branchIds: asTeamStringArray(data.branchIds),
    cityIds: asTeamStringArray(data.cityIds),
    active: data.active === true,
    pinSet: data.pinSet === true,
    pin: asTeamText(data.pin) || undefined,
    hashedPin: asTeamText(data.hashedPin) || undefined,
    lastActiveAt: asTeamTime(data.lastActiveAt),
    createdAt: data.createdAt,
    invitedBy: asTeamText(data.invitedBy) || undefined,
    updatedAt: data.updatedAt,
  };
}

/** Firestore page size for the paginated `admins` staff-registry read. */
export const STAFF_REGISTRY_PAGE_SIZE = 500;

/**
 * Staff roles the partner console knows how to render. The shared `users`
 * collection also holds customer profiles; rendering those as "Staff" offered
 * Edit/Suspend/Revoke and could grant a customer a partner-console role.
 */
const STAFF_ROLES = new Set([
  'brand_owner',
  'developer',
  'regional_manager',
  'branch_owner',
  'branch_staff',
  'support',
]);

/**
 * Merge the authoritative `admins/{uid}` registry row with the optional
 * `users/{uid}` profile.
 *
 * Registry wins for every AUTHORIZATION field (role, branch/city scope,
 * suspension): firestore.rules trusts `admins/{uid}` as the sole role
 * authority, so a profile can never promote or widen a row. The profile only
 * supplies display fields (name, email, phone, PIN state, timestamps). A
 * missing/unreadable profile keeps the registry row visible instead of
 * dropping the operator from the roster.
 */
export function mergeStaffRegistryRow(
  uid: string,
  registry: unknown,
  profile: unknown,
): TeamUser {
  const reg =
    registry && typeof registry === 'object'
      ? (registry as Record<string, unknown>)
      : ({} as Record<string, unknown>);
  const hasProfile = profile !== null && typeof profile === 'object';
  const profileUser = normalizeTeamUserDoc(uid, profile);
  const registryRole = typeof reg.role === 'string' ? reg.role : '';
  return {
    ...profileUser,
    id: uid,
    // Registry role first; a profile role is display fallback only.
    role: (registryRole || profileUser.role) as UserRole,
    // An explicit empty list on the registry is a deliberate clear.
    branchIds: 'branchIds' in reg ? asTeamStringArray(reg.branchIds) : profileUser.branchIds,
    cityIds: 'cityIds' in reg ? asTeamStringArray(reg.cityIds) : profileUser.cityIds,
    // Suspension is server-owned on BOTH rows: an explicit false on either
    // wins. ACTIVE requires proof: the server's `isAccountActive()` reads the
    // users profile and demands `active === true`, so a registry row or profile
    // without that flag is shown INACTIVE rather than optimistically active.
    active: reg.active === false ? false : profileUser.active === true,
    // Nothing proves a PIN exists without a profile document.
    pinSet: hasProfile && profileUser.pinSet === true,
    name: profileUser.name || asTeamText(reg.name),
    email: profileUser.email || asTeamText(reg.email),
  };
}

export function useUsers() {
  const { user } = useAuthStore();
  const queryClient = useQueryClient();

  const { data: users = [], isLoading, error } = useQuery<TeamUser[]>({
    queryKey: ['team-users', user?.id],
    queryFn: async () => {
      // F1 (W15): `users` is the shared customer collection, so a fixed
      // 500-doc window could silently drop staff sorted after the boundary.
      // `admins/{uid}` is the authoritative staff registry (the sole role
      // authority in firestore.rules) and contains operators only, so it is
      // paged to EXHAUSTION here and each row is merged with its users/{uid}
      // profile for display fields. Brand roles may read both collections;
      // every other role gets the same honest permission-denied empty as
      // before (never a seed roster masking a rules denial).
      const registryRows: Array<{ id: string; data: Record<string, unknown> }> = [];
      let cursor: any = null;
      for (;;) {
        const registrySnap = await getDocs(
          cursor
            ? query(collection(db, 'admins'), limit(STAFF_REGISTRY_PAGE_SIZE), startAfter(cursor))
            : query(collection(db, 'admins'), limit(STAFF_REGISTRY_PAGE_SIZE)),
        ).catch((err) => {
          if (isPermissionDenied(err)) return null; // honest empty by design
          throw err; // real backend failure — surface, never mask with seeds
        });
        if (registrySnap === null) return [];
        for (const d of registrySnap.docs) {
          registryRows.push({ id: d.id, data: d.data() as Record<string, unknown> });
        }
        // A short page is the last page: the registry has been read in full.
        if (registrySnap.docs.length < STAFF_REGISTRY_PAGE_SIZE) break;
        cursor = registrySnap.docs[registrySnap.docs.length - 1];
      }

      if (registryRows.length === 0) {
        if (!import.meta.env.DEV) return [];
        return demoSeedRoster();
      }

      // Role authority is the registry row; unknown roles render nothing.
      const staffRows = registryRows.filter((row) =>
        STAFF_ROLES.has(String(row.data.role)),
      );

      // Per-document isolation: one malformed or unreadable profile must not
      // blank the whole roster. The registry row still proves the operator.
      return Promise.all(
        staffRows.map(async (row) => {
          let profile: Record<string, unknown> | null = null;
          let profileReadFailed = false;
          try {
            const snap = await getDoc(doc(db, 'users', row.id));
            profile = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
          } catch (err) {
            profileReadFailed = true;
            console.error(
              `[useUsers] Profile read failed for ${row.id}; showing registry fields only:`,
              err,
            );
          }
          const merged = mergeStaffRegistryRow(row.id, row.data, profile);
          return profileReadFailed ? { ...merged, profileReadFailed: true } : merged;
        }),
      );
    },
    enabled: !!user,
  });

  const inviteUser = useMutation({
    mutationFn: async (userData: {
      name: string;
      email: string;
      phone: string;
      role: UserRole;
      branchIds: string[];
      cityIds: string[];
      pin?: string;
    }) => {
      // Readiness-6: invites go through POST /staff/invite (brand-only).
      // The old direct users/ write was rules-denied by design and always
      // failed. A PIN is never sent — the strict server schema 400s it, and
      // PIN sign-in is disabled (staff sign in with email and password).
      if (userData.pin) {
        throw new Error(
          "POS PINs cannot be set at invite time — PIN sign-in is disabled. Remove it and retry."
        );
      }
      // The server schema requires E.164 (functions/src/modules/auth/
      // staffInvite.ts:14-18). Normalizing here means every caller — the
      // modal today, anything later — sends a body the server accepts, and an
      // invalid number fails loudly HERE instead of as a schema 400.
      const payload = buildStaffInvitePayload(userData);
      const { partnerFunctionsApi } = await import(
        "@/services/partnerFunctionsApi"
      );
      // Return the whole invite result, not just the uid: the server now mints
      // a `passwordResetLink` for every invited account (new Admin-SDK accounts
      // have no password at all), and the caller surfaces that one-time link. Nothing here logs or persists it.
      return await partnerFunctionsApi.inviteStaff(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team-users'] });
    },
  });

  const updateUser = useMutation({
    mutationFn: async ({
      userId,
      updates,
    }: {
      userId: string;
      updates: Partial<TeamUser>;
    }) => {
      try {
        await persistUserUpdate({
          userId,
          updates,
          current: users.find((member) => member.id === userId),
        });
      } catch (err) {
        // Partial failure: the claims change DID land server-side, so refetch
        // the roster to show the applied role/access instead of the stale row.
        if (isPartialProfileUpdateError(err)) {
          queryClient.invalidateQueries({ queryKey: ['team-users'] });
        }
        throw err;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team-users'] });
    },
  });

  // F06: "Suspend" used to be a direct `users/{uid}.active` write, which the
  // API middleware, Firestore rules and Storage rules now treat as an
  // authorization input (and the rules no longer accept from a client).
  // Suspension is a server-owned, audited act: POST /auth/suspendStaff.
  // Failures propagate to UsersPage's onError toast, and the roster row is not
  // optimistically flipped, so a refused suspension never looks suspended.
  const toggleUserStatus = useMutation({
    mutationFn: async ({
      userId,
      active,
      reason,
    }: { userId: string; active: boolean; reason?: string }) => {
      const { partnerFunctionsApi } = await import(
        '@/services/partnerFunctionsApi'
      );
      return await partnerFunctionsApi.suspendStaff({
        targetUid: userId,
        active,
        reason,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team-users'] });
    },
  });

  const revokeUser = useMutation({
    mutationFn: async (userId: string) => {
      // F13: revoking access means clearing the target's RBAC claims, which
      // only the server can do — POST /auth/revokeRole (brand-admin asserted
      // server-side). The old `deleteDoc(users/{userId})` was hard-denied by
      // rules (`allow delete: if false`), so every revoke failed while the
      // dialog promised credentials were disabled. Failures now propagate to
      // UsersPage, which toasts them instead of closing the modal.
      const { partnerFunctionsApi } = await import(
        "@/services/partnerFunctionsApi"
      );
      return await partnerFunctionsApi.revokeUserRole({ targetUid: userId });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team-users'] });
    },
  });

  return { users, isLoading, error, inviteUser, updateUser, toggleUserStatus, revokeUser };
}
