import { useEffect, useMemo, useRef } from 'react';
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { db } from '@/config/firebase';
import {
  collection,
  getDocs,
  query,
  where,
} from 'firebase/firestore';
import type { MenuItem, MenuCategory, User } from '@/types';
import {
  evaluateWalkInEligibility,
  projectStrictWalkInCatalog,
  type RawProductDocData,
  type WalkInIneligibilityReason,
  type WalkInEligibilityResult,
  type IneligibleWalkInItem,
  type StrictWalkInCatalog,
} from './walkInCatalog';

export {
  evaluateWalkInEligibility,
  projectStrictWalkInCatalog,
  type RawProductDocData,
  type WalkInIneligibilityReason,
  type WalkInEligibilityResult,
  type IneligibleWalkInItem,
  type StrictWalkInCatalog,
};
import {
  syncPetpoojaMenuForBranch,
  checkAndAutoSyncMenu,
  BURGONOMICS_63_ITEMS,
  type MenuSyncGuard,
} from '@/services/petpoojaSync';
import { canSyncPetpoojaMenu, MENU_SYNC_DENIED_COPY } from '@/services/petpoojaMenuSyncRoles';
import { isGlobalRole, resolveScopedBranchIds } from '@/utils/branchScope';

/**
 * Seed catalog is DEV-only (Runbook Â§8) and gate to a GENUINELY empty
 * backend. Production with an empty/errored menu backend shows an honest
 * empty/error menu â€” never 63 invented items; a failed read never seeds.
 */
const ALLOW_SEED_CATALOG = import.meta.env.DEV;

/**
 * Honest copy when a sync is requested from the All Outlets (null) view:
 * Petpooja sync is per-outlet, so there is no single outlet to sync and
 * silently syncing the first assigned branch would misstate what refreshed.
 */
export const ALL_OUTLETS_SYNC_DISABLED_COPY =
  'All Outlets view cannot sync â€” select a single outlet to sync from Petpooja.';

/** True brand-wide data roles (regional_manager is selection-global only). */
const TRUE_GLOBAL_ROLES: ReadonlySet<string> = new Set(['brand_owner', 'developer', 'support']);

export interface MenuBranchSelection {
  /** Specific outlet, or null for All Outlets. Null is never replaced by branchIds[0]. */
  branchId: string | null;
  /** Outlets the All Outlets read aggregates ([] when brand-wide or no access). */
  branchIds: string[];
  isAllOutlets: boolean;
  /** Brand-wide read (true global roles with no specific selection). */
  isBrandWide: boolean;
}

/**
 * Resolve the menu outlet selection. `null`/`'all'` means All Outlets and is
 * PRESERVED as null â€” never substituted with `user.branchIds[0]`, which made
 * "All Outlets" silently read/sync only the first outlet. All Outlets reads
 * aggregate the resolved scope: assigned branches for scoped/regional roles,
 * brand-wide for true global roles; sync never runs for it.
 */
export function resolveMenuBranchSelection(
  overrideBranchId: string | null | undefined,
  selectedBranchId: string | null | undefined,
  user: Pick<User, 'role' | 'branchIds'> | null | undefined,
): MenuBranchSelection {
  const selection = overrideBranchId === undefined ? selectedBranchId : overrideBranchId;
  const specific = selection && selection !== 'all' ? selection : null;
  const isTrueGlobal = !!user && TRUE_GLOBAL_ROLES.has(user.role ?? '');
  // Assigned scope straight from the session user (never via
  // resolveScopedBranchIds: its [] brand-wide sentinel for global-selection
  // roles such as regional_manager would read as "no access" here).
  const assigned = [...new Set(
    (user?.branchIds ?? []).filter(
      (id): id is string => typeof id === 'string' && id.length > 0 && id.trim() === id,
    ),
  )];
  if (specific) {
    // Scope-validate a specific selection: the stored selection is
    // user-writable, so a forged/foreign branch must never widen scope for
    // non-global roles (and no specific read runs without a session user).
    // Fallback is the All Outlets aggregate over assigned branches.
    if (isTrueGlobal || assigned.includes(specific)) {
      return { branchId: specific, branchIds: [specific], isAllOutlets: false, isBrandWide: false };
    }
    return { branchId: null, branchIds: assigned, isAllOutlets: true, isBrandWide: false };
  }
  if (isTrueGlobal) {
    return { branchId: null, branchIds: [], isAllOutlets: true, isBrandWide: true };
  }
  return { branchId: null, branchIds: assigned, isAllOutlets: true, isBrandWide: false };
}

/**
 * Oldest valid `lastSyncedAt` across items (the menu is only as fresh as its
 * least-recently-synced item); missing/corrupt stamps are ignored, and null
 * when no item carries a valid stamp. Taking the first stamped item would
 * overstate freshness whenever query order put a fresh item first.
 */
export function oldestLastSyncedAt(
  items: readonly Pick<MenuItem, 'lastSyncedAt'>[],
): MenuItem['lastSyncedAt'] | null {
  let oldest: MenuItem['lastSyncedAt'] | null = null;
  let oldestMillis = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const stamp = item.lastSyncedAt;
    const millis = stamp?.toMillis?.();
    if (typeof millis === 'number' && Number.isFinite(millis) && millis < oldestMillis) {
      oldestMillis = millis;
      oldest = stamp;
    }
  }
  return oldest;
}

/**
 * The specific outlet this session is working on right now, or null for the
 * All Outlets view. Computed live rather than read from a render closure so
 * sync guards re-check the current selection after every await.
 */
function effectiveBranchId(_user?: { branchIds?: string[] } | null): string | null {
  const selected = useAppStore.getState().selectedBranchId;
  return selected && selected !== 'all' ? selected : null;
}

/**
 * Live authorisation AND ownership check for a menu SYNC (never for a menu
 * read). Permission (`canSyncPetpoojaMenu`, fails closed) first, then
 * ownership: the operator must still be working on the outlet being synced â€”
 * for every role, checked before the global-role answer.
 */
function maySyncMenuNow(branchId: string): boolean {
  const currentUser = useAuthStore.getState().user;
  if (!currentUser || !canSyncPetpoojaMenu(currentUser.role)) return false;
  if (effectiveBranchId(currentUser) !== branchId) return false;
  if (isGlobalRole(currentUser.role)) return true;
  const scoped = resolveScopedBranchIds(currentUser, useAppStore.getState().selectedBranchId);
  return scoped.includes(branchId);
}

/**
 * One lifetime token per hook instance plus a shared monotonic session
 * generation: a sync started before an outlet switch (incl. A->B->A), logout/
 * relogin, demotion, or owner unmount is permanently retired, which value
 * comparison alone cannot express.
 */
interface MenuSyncOwner {
  active: boolean;
}

export type ManualSyncOutcome =
  | { status: 'ok'; branchId: string; syncScope: MenuSyncScope; result: unknown }
  | { status: 'retired'; branchId: string };

interface MenuSyncScope {
  userId: string | null;
  role: string | null;
  branchId: string | null;
  generation: number;
  owner: MenuSyncOwner;
}

interface MenuSyncScopeValue {
  userId: string | null;
  role: string | null;
  branchId: string | null;
}

function readMenuSyncScopeValue(): MenuSyncScopeValue {
  const user = useAuthStore.getState().user;
  return {
    userId: user?.id ?? null,
    role: user?.role ?? null,
    branchId: effectiveBranchId(user),
  };
}

let sessionGeneration = 0;
let observedScopeValue: MenuSyncScopeValue | null = null;
let sessionObservers = 0;
let releaseStoreSubscriptions: (() => void) | null = null;

function observeMenuSyncSession(): number {
  const live = readMenuSyncScopeValue();
  if (observedScopeValue === null) {
    observedScopeValue = live;
    return sessionGeneration;
  }
  if (
    observedScopeValue.userId !== live.userId ||
    observedScopeValue.role !== live.role ||
    observedScopeValue.branchId !== live.branchId
  ) {
    observedScopeValue = live;
    sessionGeneration += 1;
  }
  return sessionGeneration;
}

function subscribeMenuSyncSession(): () => void {
  if (sessionObservers === 0) {
    const latch = () => {
      observeMenuSyncSession();
    };
    const releaseAuth = useAuthStore.subscribe?.(latch);
    const releaseApp = useAppStore.subscribe?.(latch);
    releaseStoreSubscriptions = () => {
      releaseAuth?.();
      releaseApp?.();
    };
  }
  sessionObservers += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    sessionObservers -= 1;
    if (sessionObservers > 0) return;
    releaseStoreSubscriptions?.();
    releaseStoreSubscriptions = null;
  };
}

function currentMenuSyncScope(owner: MenuSyncOwner): MenuSyncScope {
  const value = readMenuSyncScopeValue();
  return { ...value, generation: observeMenuSyncSession(), owner };
}

function isSameMenuSyncScope(scope: MenuSyncScope): boolean {
  if (!scope.owner.active) return false;
  return observeMenuSyncSession() === scope.generation;
}

function menuSyncGuard(branchId: string, scope: MenuSyncScope): MenuSyncGuard {
  return {
    maySync: () => isSameMenuSyncScope(scope) && maySyncMenuNow(branchId),
  };
}

function useMenuSyncOwner() {
  const ownerRef = useRef<MenuSyncOwner>({ active: true });
  useEffect(() => {
    const owner = ownerRef.current;
    owner.active = true;
    const releaseSession = subscribeMenuSyncSession();
    return () => {
      owner.active = false;
      releaseSession();
    };
  }, []);
  return ownerRef;
}

function useManualMenuSyncMutation(
  branchId: string | null,
  ownerRef: { current: MenuSyncOwner },
  queryClient: QueryClient,
) {
  return useMutation<ManualSyncOutcome, Error, void>({
    mutationFn: async () => {
      if (!branchId) throw new Error(ALL_OUTLETS_SYNC_DISABLED_COPY);
      if (!maySyncMenuNow(branchId)) throw new Error(MENU_SYNC_DENIED_COPY);
      const syncScope = currentMenuSyncScope(ownerRef.current);
      let result: Awaited<ReturnType<typeof syncPetpoojaMenuForBranch>>;
      try {
        result = await syncPetpoojaMenuForBranch(branchId, menuSyncGuard(branchId, syncScope));
      } catch (error) {
        if (!isSameMenuSyncScope(syncScope)) return { status: 'retired', branchId };
        throw error;
      }
      if (!isSameMenuSyncScope(syncScope)) return { status: 'retired', branchId };
      return { status: 'ok', branchId, syncScope, result };
    },
    onSuccess: (outcome) => {
      if (!isManualMenuSyncCurrent(outcome)) return;
      queryClient.invalidateQueries({ queryKey: ['menuItems', outcome.branchId] });
    },
  });
}

/** Manual sync without mounting a menu query or background sync. */
export function useGuardedManualMenuSync(branchId: string | null) {
  const ownerRef = useMenuSyncOwner();
  const queryClient = useQueryClient();
  return useManualMenuSyncMutation(branchId, ownerRef, queryClient);
}

/** Recheck after the mutation promise settles, before a consumer claims freshness. */
export function isManualMenuSyncCurrent(outcome: ManualSyncOutcome): boolean {
  return outcome.status === 'ok'
    && isSameMenuSyncScope(outcome.syncScope)
    && maySyncMenuNow(outcome.branchId);
}

/**
 * Diet truth from a RAW product doc: boolean `isVeg` wins, else boolean
 * `veg`, else undefined (unknown). Display mapping defaults unknown to veg
 * for badges; combo-veg derivation must not reuse that default.
 */
export function rawProductIsVeg(data: unknown): boolean | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const record = data as Record<string, unknown>;
  if (typeof record.isVeg === 'boolean') return record.isVeg;
  if (typeof record.veg === 'boolean') return record.veg;
  return undefined;
}

/** A combo is veg only when EVERY component's raw doc is known-veg (non-empty). */
export function comboIsVegFromRawProducts(
  componentIds: readonly string[],
  rawById: ReadonlyMap<string, unknown>,
): boolean {
  return (
    componentIds.length > 0 &&
    componentIds.every((id) => rawProductIsVeg(rawById.get(id)) === true)
  );
}

/**
 * Canonical menu source: the `products` collection (written by server
 * Petpooja sync). `petpoojaItemId` is the join key for 86-ing both ways.
 */
export function mapProductDoc(id: string, data: Record<string, any>): MenuItem {
  // Canonical availability is strict `inStock === true`. Missing/non-boolean
  // `inStock` is unavailable; a sibling explicit disable is kept on the
  // separate `explicitlyDisabled` flag without rewriting canonical `inStock`.
  const inStock = data.inStock === true;
  const explicitlyDisabled = data.isAvailable === false || data.available === false;
  // Fail closed on price, as strict walk-in does: only a finite, non-negative
  // NUMBER is a price. Missing/non-numeric/non-finite/negative values are
  // invalid â€” never coerced to â‚¹0 â€” and make the item unavailable even when
  // inStock. `price` is NaN (not 0) so no surface can render it as free.
  // Canonical money-path bound (strict walk-in + server order creation):
  // a price above it is corrupt sync data, never a sellable price.
  const PRICE_MAX = 100000;
  const priceValid =
    typeof data.price === 'number' &&
    Number.isFinite(data.price) &&
    data.price >= 0 &&
    data.price <= PRICE_MAX &&
    // Server-written availability of the price itself: a stale numeric
    // price with priceAvailable === false must not sell either.
    data.priceAvailable !== false;
  const effectiveAvailable = inStock && !explicitlyDisabled && priceValid;
  return {
    id,
    name: data.name || 'Item',
    description: data.description || '',
    price: priceValid ? data.price : NaN,
    priceInvalid: !priceValid,
    branchId: typeof data.branchId === 'string' ? data.branchId : undefined,
    categoryId: data.categoryId || 'uncategorized',
    category: data.categoryName,
    image: data.imageUrl || data.image,
    available: effectiveAvailable,
    isAvailable: effectiveAvailable,
    inStock,
    explicitlyDisabled,
    vegKnown: rawProductIsVeg(data) !== undefined,
    veg: data.isVeg ?? data.veg ?? true,
    isVeg: data.isVeg ?? data.veg ?? true,
    isJain: data.isJain ?? false,
    isBestSeller: data.isBestSeller ?? false,
    petpoojaItemId: data.petpoojaItemId,
    eightSixDuration: data.eightSixDuration,
    eightSixReason: data.eightSixReason,
    disabledUntil: data.disabledUntil ?? null,
    isCombo: data.isCombo,
    originalPrice:
      typeof data.originalPrice === 'number' &&
      Number.isFinite(data.originalPrice) &&
      data.originalPrice >= 0 &&
      data.originalPrice <= PRICE_MAX
        ? data.originalPrice
        : undefined,
    comboComponents: data.comboComponents,
    lastSyncedAt: data.lastSyncedAt,
  } as MenuItem;
}

/**
 * Dev-only demo menu for a GENUINELY EMPTY backend (Runbook Â§8), built only
 * inside the DEV ternary so no fixture array exists in production bundles.
 */
const DEMO_SEED_MENU_ITEMS: MenuItem[] = import.meta.env.DEV
  ? (BURGONOMICS_63_ITEMS as MenuItem[]).map((item) => ({
      ...item,
      name: item.name?.startsWith('[DEMO]') ? item.name : `[DEMO] ${item.name}`,
      lastSyncedAt: undefined,
    }))
  : [];

export function demoSeedMenuItems(): MenuItem[] {
  return DEMO_SEED_MENU_ITEMS;
}

export function useMenu(overrideBranchId?: string | null) {
  const { user } = useAuth();
  const { selectedBranchId } = useAppStore();
  const queryClient = useQueryClient();

  // `selectedBranchId === null` means All Outlets (BranchSwitcher): preserve
  // it as null and aggregate the resolved scope â€” never substitute
  // `branchIds[0]`, which silently read/synced only the first outlet.
  const selection = resolveMenuBranchSelection(overrideBranchId, selectedBranchId, user);
  const branchId = selection.branchId;
  const canReadMenu =
    !!branchId || selection.branchIds.length > 0 || selection.isBrandWide;

  const ownerRef = useMenuSyncOwner();

  const {
    data: products = [],
    isLoading: productsLoading,
    error: productsError,
    refetch: refetchProducts,
  } = useQuery<MenuItem[], Error>({
    queryKey: branchId
      ? ['menuItems', branchId]
      : ['menuItems', null, selection.isBrandWide ? 'brand-wide' : selection.branchIds.join(',')],
    queryFn: async () => {
      if (!branchId) {
        if (!canReadMenu) {
          throw new Error('No branch selected');
        }
        // All Outlets aggregate read falls through into the try below.
      }

      try {
        const syncScope = currentMenuSyncScope(ownerRef.current);
        const fetchForBranch = (id: string) =>
          getDocs(query(collection(db, 'products'), where('branchId', '==', id)));
        const fetchScopeDocs = async () => {
          if (branchId) return (await fetchForBranch(branchId)).docs;
          if (selection.isBrandWide) return (await getDocs(collection(db, 'products'))).docs;
          const snaps = await Promise.all(selection.branchIds.map((id) => fetchForBranch(id)));
          return snaps.flatMap((snap) => snap.docs);
        };
        const toItems = (docs: Awaited<ReturnType<typeof fetchScopeDocs>>) => {
          const byId = new Map<string, MenuItem>();
          for (const d of docs) {
            byId.set(d.id, mapProductDoc(d.id, d.data() as Record<string, any>));
          }
          return [...byId.values()];
        };

        const initialDocs = await fetchScopeDocs();

        if (initialDocs.length === 0) {
          if (!branchId) {
            // All Outlets: sync is per-outlet, so no recovery sync and no
            // demo seeds (the demo catalog belongs to a selected outlet).
            if (!ALLOW_SEED_CATALOG) {
              throw new Error('Menu is empty for these outlets â€” select a single outlet to sync from Petpooja.');
            }
            return [];
          }
          // RECOVERY SYNC is privileged and outlet-scoped (see maySyncMenuNow).
          if (isSameMenuSyncScope(syncScope) && maySyncMenuNow(branchId)) {
            try {
              await syncPetpoojaMenuForBranch(branchId, menuSyncGuard(branchId, syncScope));
              const freshSnap = await getDocs(
                query(collection(db, 'products'), where('branchId', '==', branchId))
              );
              if (!freshSnap.empty) {
                return freshSnap.docs.map((d) => mapProductDoc(d.id, d.data() as Record<string, any>));
              }
            } catch {
              // sync denied â€” fall through to seeds (dev) / empty (prod)
            }
          }
          if (!ALLOW_SEED_CATALOG) {
            throw new Error('Menu is empty for this outlet â€” sync from Petpooja.');
          }
          return demoSeedMenuItems();
        }

        return toItems(initialDocs);
      } catch (err: any) {
        // A failed read must never swap in the demo catalog (Runbook Â§8).
        throw err instanceof Error ? err : new Error('Menu failed to load.');
      }
    },
    enabled: canReadMenu,
    retry: 1,
  });

  const categories: MenuCategory[] = useMemo(() => {
    const seen = new Map<string, MenuCategory & { itemCount: number }>();
    for (const item of products) {
      const id = item.categoryId || 'uncategorized';
      const existing = seen.get(id);
      if (existing) {
        existing.itemCount += 1;
      } else {
        seen.set(id, {
          id,
          name: (item as any).category || id,
          sortOrder: seen.size + 1,
          active: true,
          itemCount: 1,
        } as MenuCategory & { itemCount: number });
      }
    }
    return [...seen.values()] as MenuCategory[];
  }, [products]);

  const items = products;

  // Background staleness check: privileged and outlet-scoped, so it never
  // runs for the All Outlets (null) view.
  useEffect(() => {
    if (!branchId) return;
    if (!maySyncMenuNow(branchId)) return;
    const syncScope = currentMenuSyncScope(ownerRef.current);
    checkAndAutoSyncMenu(branchId, menuSyncGuard(branchId, syncScope))
      .then((didSync) => {
        if (!didSync) return;
        if (!isSameMenuSyncScope(syncScope) || !maySyncMenuNow(branchId)) return;
        queryClient.invalidateQueries({ queryKey: ['menuItems', branchId] });
      })
      .catch((err) => {
        console.warn('[useMenu] Background menu auto-sync failed:', err);
      });
  }, [branchId, queryClient]);

  // Manual sync: null (All Outlets) fails locally with
  // ALL_OUTLETS_SYNC_DISABLED_COPY â€” never a silent first-outlet sync.
  const syncPetpooja = useManualMenuSyncMutation(branchId, ownerRef, queryClient);

  const lastSyncedAt = useMemo(() => oldestLastSyncedAt(items), [items]);

  return {
    branchId,
    branchIds: selection.branchIds,
    isAllOutlets: selection.isAllOutlets,
    isBrandWide: selection.isBrandWide,
    syncDisabledReason: selection.isAllOutlets ? ALL_OUTLETS_SYNC_DISABLED_COPY : null,
    categories,
    items,
    isLoading: productsLoading,
    error: productsError,
    refetch: refetchProducts,
    lastSyncedAt,
    syncPetpooja,
  };
}

/**
 * Strict walk-in menu hook. Same products query, strict walk-in validation:
 * distinct query key, never syncs/seeds, null (All Outlets) stays null and
 * reads nothing (a walk-in order needs one specific outlet).
 */
const EMPTY_WALK_IN_CATALOG: StrictWalkInCatalog = { eligibleItems: [], ineligibleItems: [], allItems: [] };

export function useStrictWalkInMenu(overrideBranchId?: string | null) {
  const { user } = useAuth();
  const { selectedBranchId } = useAppStore();

  // The stored selection is user-writable: route it through the scoped
  // resolver and require a session user, so a forged/foreign branch (or no
  // session at all) reads nothing instead of widening scope. All Outlets
  // (null) stays null — a walk-in order needs one specific outlet.
  const branchId = user
    ? resolveMenuBranchSelection(overrideBranchId, selectedBranchId, user).branchId
    : null;

  const {
    data: catalog = EMPTY_WALK_IN_CATALOG,
    isLoading,
    error,
    refetch,
  } = useQuery<StrictWalkInCatalog, Error>({
    queryKey: ['strictWalkInMenuItems', branchId],
    queryFn: async () => {
      if (!branchId) {
        return EMPTY_WALK_IN_CATALOG;
      }

      const itemsSnap = await getDocs(
        query(collection(db, 'products'), where('branchId', '==', branchId))
      );

      if (itemsSnap.empty) {
        return EMPTY_WALK_IN_CATALOG;
      }

      const docs = itemsSnap.docs.map((d) => ({
        id: d.id,
        data: d.data() as RawProductDocData,
      }));

      return projectStrictWalkInCatalog(docs, branchId);
    },
    enabled: !!branchId,
    retry: 1,
  });

  const categories: MenuCategory[] = useMemo(() => {
    const seen = new Map<string, MenuCategory & { itemCount: number }>();
    for (const item of catalog.eligibleItems) {
      const id = item.categoryId || 'uncategorized';
      const existing = seen.get(id);
      if (existing) {
        existing.itemCount += 1;
      } else {
        seen.set(id, {
          id,
          name: (item as any).category || id,
          sortOrder: seen.size + 1,
          active: true,
          itemCount: 1,
        } as MenuCategory & { itemCount: number });
      }
    }
    return [...seen.values()] as MenuCategory[];
  }, [catalog.eligibleItems]);

  return {
    branchId,
    categories,
    eligibleItems: catalog.eligibleItems,
    ineligibleItems: catalog.ineligibleItems,
    allItems: catalog.allItems,
    isLoading,
    error,
    refetch,
  };
}
