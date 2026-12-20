import type { User, UserRole } from '@/types';

/**
 * Roles with brand-wide *selection* visibility — they may pick any outlet in
 * the switcher. NOTE: `regional_manager` is listed here for SELECTION only;
 * its data reads are clamped to the server-confirmed `admins/{uid}` registry
 * (see useAnalytics / useTickets via resolveOrderReadScope), so this list is
 * not a licence for brand-wide data access.
 */
export const GLOBAL_ROLES: UserRole[] = [
  'brand_owner',
  'developer',
  'support',
  'regional_manager',
];

export function isGlobalRole(role: UserRole | undefined): boolean {
  return !!role && GLOBAL_ROLES.includes(role);
}

/**
 * A persisted/UI branch selection as a WRITE target.
 *
 * `'all'` (the dashboard's All Outlets aggregate), `''` and whitespace-only
 * ids are view states, never branches: they normalise to `null`. A concrete
 * id is trimmed. Every write path that reads `selectedBranchId` must go
 * through this (directly or via a scoped resolver) instead of trusting the
 * stored string.
 */
export function normalizeBranchTargetId(id: string | null | undefined): string | null {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (!trimmed || trimmed === 'all') return null;
  return trimmed;
}

/**
 * Branch ids a data query may touch.
 * - Global roles: the UI selection, or [] meaning "brand-wide".
 * - Scoped roles (branch_owner, branch_staff): the UI selection ONLY when it
 *   lies inside the session's assigned branches (localStorage is
 *   user-writable, so a forged selection must never widen scope);
 *   otherwise the session's own branches. Empty = no access, never global.
 */
export function resolveScopedBranchIds(
  user: Pick<User, 'role' | 'branchIds'> | null | undefined,
  selectedBranchId: string | null
): string[] {
  if (!user) return [];
  const selected = normalizeBranchTargetId(selectedBranchId);
  if (isGlobalRole(user.role)) {
    return selected ? [selected] : [];
  }
  const assigned = user.branchIds ?? [];
  if (selected) {
    return assigned.includes(selected) ? [selected] : assigned;
  }
  return assigned;
}

/**
 * Firestore `in` queries accept at most 10 values. A reader that chunks with
 * `chunkOrderBranchIds` covers the whole scope; a caller that still issues a
 * SINGLE `in` query reads only the first 10 branches and must surface that in
 * the UI (no silent drop) via scopeTruncationNotice().
 */
export const FIRESTORE_IN_LIMIT = 10;

export interface OrderReadScope {
  readonly global: boolean;
  readonly branchIds: string[];
}

/** Regional orders must use the server-administered registry, not session claims. */
export function resolveOrderReadScope(
  role: UserRole | undefined,
  sessionBranchIds: readonly string[],
  selection: string | null,
  regionalRegistry: unknown,
): OrderReadScope {
  const global = role === 'brand_owner' || role === 'developer' || role === 'support';
  const selected = selection && selection !== 'all' ? selection : null;
  if (global) return { global: true, branchIds: selected ? [selected] : [] };

  let assigned: readonly unknown[] = [];
  if (role === 'regional_manager') {
    if (regionalRegistry && typeof regionalRegistry === 'object') {
      const registry = regionalRegistry as Record<string, unknown>;
      if (registry.role === 'regional_manager' && Array.isArray(registry.branchIds)) {
        assigned = registry.branchIds;
      }
    }
  } else if (role === 'branch_owner' || role === 'branch_staff') {
    assigned = sessionBranchIds;
  }
  if (!assigned.every((id) => typeof id === 'string' && id.length > 0 && id.trim() === id)) {
    return { global: false, branchIds: [] };
  }
  const ids = [...new Set(assigned as readonly string[])];
  return { global: false, branchIds: selected ? ids.filter((id) => id === selected) : ids };
}

export interface StoreLink {
  readonly storeId: string;
  readonly branchId: string | null;
  readonly restId: string | null;
}

/** Store-link answers change when outlets are linked/relinked; a forever
 * cache would pin a stale link for the whole session. Five minutes bounds
 * staleness while still deduplicating burst reads. */
export const STORE_LINK_CACHE_TTL_MS = 5 * 60 * 1000;

const storeLinkCache = new Map<
  string,
  { promise: Promise<StoreLink | null>; expiresAt: number }
>();

/** Clears the cached GET /stores/:storeId/link responses (primarily for tests). */
export function clearStoreLinkCache(): void {
  storeLinkCache.clear();
}

/**
 * Fetches and caches the server-owned branch & Petpooja link for a store
 * (`GET /stores/:storeId/link`, staff-auth). A 404 is cached as `null`;
 * transient/auth failures evict the entry so subsequent callers can retry.
 */
export function getStoreLink(storeId: string): Promise<StoreLink | null> {
  const id = typeof storeId === 'string' ? storeId.trim() : '';
  if (!id) return Promise.resolve(null);

  const cached = storeLinkCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;
  if (cached) storeLinkCache.delete(id);

  const pending = (async (): Promise<StoreLink | null> => {
    const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
    if (typeof partnerFunctionsApi?.getStoreLink !== 'function') {
      return null;
    }
    const res = await partnerFunctionsApi.getStoreLink(id);
    if (!res) return null;
    return {
      storeId: typeof res.storeId === 'string' && res.storeId.trim() ? res.storeId.trim() : id,
      branchId: typeof res.branchId === 'string' && res.branchId.trim() ? res.branchId.trim() : null,
      restId: typeof res.restId === 'string' && res.restId.trim() ? res.restId.trim() : null,
    };
  })();

  const entry = { promise: pending, expiresAt: Date.now() + STORE_LINK_CACHE_TTL_MS };
  storeLinkCache.set(id, entry);
  pending.catch(() => {
    if (storeLinkCache.get(id)?.promise === pending) {
      storeLinkCache.delete(id);
    }
  });
  return pending;
}

function fallbackRecordBranchId(store: unknown): string | null {
  if (!store || typeof store !== 'object') return null;
  const candidate = (store as Record<string, unknown>).branchId;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null;
}

/**
 * The branch an outlet's orders are booked against.
 *
 * Resolves through the server-owned `GET /stores/:storeId/link` endpoint
 * (cached per storeId), falling back only to the legacy `branchId` on the
 * store record while it exists. Never reads `partnerBranchId` from a raw store
 * document and never invents a branch.
 */
export async function resolveStoreBranchId(
  storeOrId: unknown,
  fallbackStore?: unknown,
): Promise<string | null> {
  const storeId =
    typeof storeOrId === 'string'
      ? storeOrId.trim()
      : storeOrId && typeof storeOrId === 'object'
        ? (() => {
            const record = storeOrId as Record<string, unknown>;
            const raw = record.id ?? record.storeId;
            return typeof raw === 'string' ? raw.trim() : '';
          })()
        : '';

  const fallback =
    fallbackRecordBranchId(fallbackStore) ??
    (typeof storeOrId === 'object' ? fallbackRecordBranchId(storeOrId) : null);

  if (storeId) {
    const link = await getStoreLink(storeId);
    if (link?.branchId) return link.branchId;
  }

  return fallback;
}

/** Resolves a store's Petpooja restaurant id via the cached server link. */
export async function resolveStoreRestId(storeId: string): Promise<string | null> {
  const link = await getStoreLink(storeId);
  return link?.restId ?? null;
}

export function chunkOrderBranchIds(branchIds: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < branchIds.length; index += FIRESTORE_IN_LIMIT) {
    chunks.push(branchIds.slice(index, index + FIRESTORE_IN_LIMIT));
  }
  return chunks;
}

/**
 * W27-R3: does a chunked read plan cover the whole branch scope?
 *
 * Every scoped orders reader now fans `where('branchId', 'in', …)` out with
 * `chunkOrderBranchIds` (one query per at most FIRESTORE_IN_LIMIT branches), so
 * the Firestore `in` cap no longer truncates the branch dimension. UI notices
 * must be gated on this FACT about the read plan, never on a role list or on
 * the raw scope size: a role is not a read plan.
 *
 * `chunks` is injectable so a test can prove a partial plan (a dropped id or an
 * over-cap chunk) is detected instead of trusting the default.
 */
export function chunkPlanCoversScope(
  branchIds: readonly string[],
  chunks: ReadonlyArray<readonly string[]> = chunkOrderBranchIds(branchIds),
): boolean {
  // Duplicates in the scope do not truncate anything: coverage is judged over
  // the unique ids, exactly like the `in` query itself.
  const expected = new Set(branchIds);
  const covered = new Set<string>();
  for (const chunk of chunks) {
    // An over-cap chunk is not a query Firestore would even accept.
    if (chunk.length > FIRESTORE_IN_LIMIT) return false;
    for (const id of chunk) covered.add(id);
  }
  if (covered.size !== expected.size) return false;
  for (const id of expected) if (!covered.has(id)) return false;
  return true;
}

/**
 * Data-scope for money/admin `orders` reads (dashboard, payments ledger).
 *
 * - Brand-wide (`global: true`): brand_owner / developer / support. These are
 *   the only roles the `orders` rules grant a brand-wide read
 *   (`hasRole(['support'])` + brand ownership), so they keep today's
 *   unfiltered queries.
 * - Scoped (`global: false`): regional_manager, branch_owner, branch_staff,
 *   unknown roles, and signed-out (null) sessions. Every `orders` query for
 *   these callers must carry `where("branchId", "in", branchIds)` (chunked
 *   past FIRESTORE_IN_LIMIT) so the query can satisfy `regionalOrderRead` /
 *   `ownsBranch`. An empty `branchIds` means NO access: callers must return
 *   empty without issuing any query (fail closed).
 *
 * Deliberately NOT `isGlobalRole`: that list admits `regional_manager` for
 * outlet-SELECTION visibility only, and its own doc comment says it is not a
 * licence for brand-wide data access. Using it here is exactly the bug that
 * left the regional dashboard unfiltered (rules denied the read).
 */
export interface RegionalScope {
  readonly global: boolean;
  readonly branchIds: string[];
}

export function regionalScope(
  user: Pick<User, 'role' | 'branchIds'> | null | undefined,
): RegionalScope {
  const role = user?.role;
  if (role === 'brand_owner' || role === 'developer' || role === 'support') {
    return { global: true, branchIds: [] };
  }
  const assigned = (user?.branchIds ?? []).filter(
    (b): b is string => typeof b === 'string' && b.length > 0,
  );
  return { global: false, branchIds: [...new Set(assigned)] };
}

export function isScopeTruncated(branchIds?: string[] | null): boolean {
  return (branchIds?.length ?? 0) > FIRESTORE_IN_LIMIT;
}

/** Honest UI copy when a single-query reader covers only the first 10 outlets. */
export function scopeTruncationNotice(branchIds?: string[] | null): string | null {
  if (!isScopeTruncated(branchIds)) return null;
  return (
    `Scoped views (orders, tickets) read the first ${FIRESTORE_IN_LIMIT} of ` +
    `${branchIds!.length} assigned outlets - narrow the outlet filter to see the rest.`
  );
}

/**
 * Store/outlet filter argument for a Control-Room order board.
 *
 * - Global roles: the UI selection wins (one outlet) — `null` means "all".
 * - Scoped roles: the board must read the FULL assigned scope (every branch the
 *   session owns) and let the UI filter narrow *within* that scope. Clamping
 *   the read to `branchIds[0]` made the outlet filter inert for a branch_owner
 *   with several outlets: the other outlets always rendered empty.
 *
 * A forged selection (localStorage is user-writable) never widens scope: it
 * falls back to `null`, and the data layer clamps to the assigned branches.
 */
export function resolveBoardStoreFilter(
  role: UserRole | undefined,
  assignedBranchIds: readonly string[],
  selectedFilter: string | null | undefined
): string | null {
  if (!selectedFilter || selectedFilter === 'all') return null;
  if (isGlobalRole(role)) return selectedFilter;
  return assignedBranchIds.includes(selectedFilter) ? selectedFilter : null;
}
