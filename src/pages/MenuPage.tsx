import React, { useState } from 'react';
import { useBranchMenu } from '@/features/menu/hooks/useBranchMenu';
import { useAuthStore } from '@/stores/authStore';
import { MenuItemToggleRow } from '@/features/menu/components/MenuItemToggleRow';
import { Instant86ingModal, type EightSixDuration } from '@/features/menu/components/Instant86ingModal';
import { ComboBuilderDrawer } from '@/features/menu/components/ComboBuilderDrawer';
import {
  UtensilsCrossed,
  Search,
  RefreshCw,
  CheckCircle2,
  Layers,
  AlertTriangle,
  CircleAlert,
} from 'lucide-react';
import { useSyncHealth } from '@/admin/dashboard/hooks/useDashboardData';
import {
  petpoojaBadgeMeta,
  petpoojaBadgeStatusForManualSync,
  type PetpoojaBadgeStatus,
  type PetpoojaManualSyncResultLike,
} from '@/components/ui/PetpoojaStatusBadge';
import {
  ALL_OUTLETS_SYNC_DISABLED_COPY,
  isManualMenuSyncCurrent,
} from '@/hooks/useMenu';
import { canSyncPetpoojaMenu, MENU_SYNC_DENIED_COPY } from '@/services/petpoojaMenuSyncRoles';
import { canWriteOrderStatusRole } from '@/features/orders/orderWriteRoles';
import type { MenuItem } from '@/types';

type MenuFeedback = { message: string; severity: 'success' | 'warning' | 'error' };

/**
 * POS outcome of one 86 push. `skipped` (combo or item with no
 * `petpoojaItemId`) and `pos-managed` (Petpooja owns item availability)
 * record NO divergence row: neither is a failure.
 */
export type EightSixPosStatus = 'synced' | 'skipped' | 'failed' | 'pos-managed';

/**
 * The honest 86 toast for one POS outcome.
 *
 * - `synced` → customer app & POS.
 * - `failed` → app truth landed, POS stale, and a retry row IS listed in the
 *   POS-sync panel (`trackPosPush` recorded it).
 * - `skipped` → customer app only. No POS identity exists, nothing was sent
 *   to the POS, and no panel row exists — so the message must name that and
 *   must NOT claim the panel. Deliberately NOT recorded as a divergence: a
 *   ledger row needs the POS item id as its retry target, and an unlinked
 *   item has none (a row would offer a retry that pushes nothing). Link the
 *   item in Petpooja, then re-toggle to converge the physical POS.
 * - `pos-managed` → saved for online ordering only. Petpooja owns item
 *   availability on the POS, so staff must toggle it there; never claim a
 *   POS sync and never mention the POS-sync panel (no row is recorded).
 */
export function describeEightSixToast(
  itemName: string,
  duration: EightSixDuration,
  posStatus: EightSixPosStatus
): { message: string; severity: MenuFeedback['severity'] } {
  const name = itemName || 'Item';
  const label = duration.replace(/_/g, ' ');
  if (posStatus === 'synced') {
    return {
      message: `${name} marked 86ed (${label}) — customer app & POS`,
      severity: 'success',
    };
  }
  if (posStatus === 'failed') {
    return {
      message: `${name} marked 86ed on customer app — POS sync failed, listed in the POS-sync panel above`,
      severity: 'warning',
    };
  }
  if (posStatus === 'pos-managed') {
    return {
      message: `${name} marked 86ed (${label}) for online ordering only — POS availability must be toggled at the Petpooja POS.`,
      severity: 'warning',
    };
  }
  return {
    message: `${name} marked 86ed on customer app only — no POS item linked, nothing sent to POS.`,
    severity: 'warning',
  };
}

/**
 * Honest manual-sync verdict from the SERVER's result (not from the mutation
 * merely resolving): a 0-item, not-ready, degraded, simulated or failed
 * ingest must never paint the chip Live / toast "Catalog refreshed". Only a
 * clean ready sync (`online`) earns the success copy; anything else is a
 * warning (degraded/unknown/syncing) or an error with the server's reason.
 */
export function describeManualMenuSyncOutcome(
  result: PetpoojaManualSyncResultLike | null | undefined,
): { badgeStatus: PetpoojaBadgeStatus; message: string; severity: MenuFeedback['severity']; isSuccess: boolean } {
  const badgeStatus = petpoojaBadgeStatusForManualSync(result);
  if (badgeStatus === 'online') {
    return {
      badgeStatus,
      message: 'Catalog refreshed from Petpooja POS bridge',
      severity: 'success',
      isSuccess: true,
    };
  }
  if (badgeStatus === 'error') {
    return {
      badgeStatus,
      message: result?.error
        ? `Menu sync failed — ${result.error}`
        : 'Menu sync failed — catalog unchanged. Check connection and retry.',
      severity: 'error',
      isSuccess: false,
    };
  }
  return {
    badgeStatus,
    message:
      'Menu sync completed with warnings — catalog not fully refreshed. Check the POS sync status.',
    severity: 'warning',
    isSuccess: false,
  };
}

export function MenuPage() {
  const { user } = useAuthStore();
  const {
    branchId,
    categories,
    items,
    isLoading,
    error: menuError,
    refetch: refetchMenu,
    toggleAvailability,
    syncPetpooja,
    markItem86,
    createComboMeal,
    posSyncDivergences,
    posSyncDeviceOnlyItemIds,
    posSyncListenerError,
    retryPosSync,
  } = useBranchMenu();

  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [onlyJainFilter, setOnlyJainFilter] = useState<boolean>(false);
  const [syncSuccess, setSyncSuccess] = useState(false);
  const [eightSixTargetItem, setEightSixTargetItem] = useState<MenuItem | null>(null);
  const [showComboDrawer, setShowComboDrawer] = useState(false);
  const [feedback, setFeedback] = useState<MenuFeedback | null>(null);

  // Header chip binds to real state: dashboard sync-health probe (defaults
  // to standby/not-connected) unless this session's manual sync proved
  // otherwise. Keeps the page chip and the header badge from disagreeing.
  const { data: syncHealth } = useSyncHealth();
  const [syncOutcome, setSyncOutcome] = useState<PetpoojaBadgeStatus | null>(null);
  const petpoojaStatus: PetpoojaBadgeStatus =
    syncOutcome ?? (syncHealth?.connected ? 'online' : 'unknown');
  const petpoojaChip = petpoojaBadgeMeta(petpoojaStatus);

  // `branchId === null` is the hook's explicit All Outlets scope; a mocked or
  // legacy consumer that omits the field is treated as a single-outlet view.
  const isAllOutlets = branchId === null;
  const hasSelectedBranch = !isAllOutlets;
  const canCreateCombos =
    (user?.role === 'brand_owner' ||
      user?.role === 'developer' ||
      user?.role === 'branch_owner') &&
    hasSelectedBranch;
  const canToggleStock = canWriteOrderStatusRole(user?.role);

  // POST /petpooja/syncMenu accepts brand_owner/developer/regional_manager/
  // branch_owner only (functions/src/index.ts:573-576). Offering "Sync POS" to
  // the kitchen staff who run this page only produced a 403 that looked like a
  // POS fault; the control is gated instead and the server rule is unchanged.
  const canSyncPos = canSyncPetpoojaMenu(user?.role);

  // True only when EVERY listed row reached the server AND the listener that
  // proves it is healthy. A device-only row (the report never got out — offline,
  // or the endpoint is not deployed yet) is invisible to the other tills, so the
  // panel must not claim outlet-wide coverage while one is displayed.
  const posSyncOutletWide =
    posSyncDeviceOnlyItemIds.size === 0 && !posSyncListenerError;

  const showToast = (message: string, severity: MenuFeedback['severity'] = 'success') => {
    setFeedback({ message, severity });
    setTimeout(() => setFeedback(null), 4000);
  };

  const handleManualSync = async () => {
    if (!hasSelectedBranch) {
      showToast(ALL_OUTLETS_SYNC_DISABLED_COPY, 'warning');
      return;
    }
    try {
      const outcome = await syncPetpooja.mutateAsync();
      // A retired outcome means the request finished for an outlet or a session
      // this screen no longer represents: the sync already left the client, so
      // there is nothing to retry, but claiming "refreshed" here would describe
      // whatever outlet happens to be on screen now (review r3,
      // `manual-outcome-proof-r3.json`).
      //
      // `retired` alone is not enough: the mutation's final fence and this
      // continuation are separate microtasks, so a session, role or outlet
      // change landing in between still resolves `{ status: 'ok' }` for work the
      // screen no longer represents (review GLM r1, Low). The SAME shared fence
      // the mutation and the header badge use is asked once more here — never a
      // second, weaker copy of it.
      //
      // Neither success nor failure is honest, so paint neither — the pending
      // state is released by the mutation itself and the operator keeps whatever
      // the sync-health probe already told them. A rejection still reaches the
      // catch below and stays loud: retirement is not failure.
      if (!isManualMenuSyncCurrent(outcome)) return;
      // The mutation resolving only proves the request finished — the
      // SERVER's readiness verdict (items/catalogue/syncState/simulated)
      // decides the chip and toast. 0-item/degraded/simulated ingests are
      // warnings, never "Catalog refreshed".
      const verdict = describeManualMenuSyncOutcome(
        (outcome as { result?: PetpoojaManualSyncResultLike }).result,
      );
      setSyncOutcome(verdict.badgeStatus);
      if (verdict.isSuccess) {
        setSyncSuccess(true);
        setTimeout(() => setSyncSuccess(false), 3000);
      }
      showToast(verdict.message, verdict.severity);
    } catch (err) {
      setSyncOutcome('error');
      console.error('Petpooja sync failed:', err);
      showToast('Menu sync failed — catalog unchanged. Check connection and retry.', 'error');
    }
  };

  const handleToggleStock = async (item: MenuItem) => {
    if (!hasSelectedBranch) {
      showToast('Select a single outlet before updating item stock.', 'warning');
      return;
    }
    const isCurrentlyAvailable = item.isAvailable ?? item.inStock ?? true;
    if (isCurrentlyAvailable) {
      // Opening 86ing modal to configure duration
      setEightSixTargetItem(item);
      return;
    }
    // Re-enable item immediately — toast only after the write lands.
    setFeedback(null);
    try {
      const { posStatus } = await toggleAvailability.mutateAsync({ itemId: item.id, isAvailable: true, notifyError: false });
      // The hook already announces app success / POS failure via Sonner.
      if (posStatus === 'failed') return;
      if (posStatus === 'pos-managed') {
        showToast(
          `${item.name} is back IN STOCK for online ordering — POS availability is managed at the Petpooja POS.`,
          'warning'
        );
        return;
      }
      showToast(
        posStatus === 'synced'
          ? `${item.name} is now back IN STOCK on customer app & POS`
          : `${item.name} is now back IN STOCK on customer app only — POS sync skipped.`,
        posStatus === 'synced' ? 'success' : 'warning'
      );
    } catch (err) {
      console.error('Re-enable failed:', err);
      showToast(`Could not re-enable ${item.name} — no changes were made.`, 'error');
    }
  };

  const handleConfirm86 = async (itemId: string, duration: EightSixDuration, reason: string) => {
    if (!hasSelectedBranch) {
      showToast('Select a single outlet before updating item stock.', 'warning');
      return;
    }
    try {
      const res = await markItem86.mutateAsync({ itemId, duration, reason, notifyError: false });
      // Loop 6: success toast ONLY on success — the old fall-through toasted
      // "marked 86ed" even after a failed write, so staff believed the item
      // was off while it stayed orderable.
      const item = items?.find((i) => i.id === itemId);
      const toast = describeEightSixToast(item?.name || 'Item', duration, res.posStatus);
      showToast(toast.message, toast.severity);
    } catch (err) {
      console.error('86-ing failed:', err);
      showToast('Could not update stock — no changes were made.', 'error');
    }
  };

  const filteredItems = (items || []).filter((item) => {
    if (selectedCategory !== 'all' && item.categoryId !== selectedCategory) {
      return false;
    }
    if (onlyJainFilter && !item.isJain) {
      return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = item.name?.toLowerCase().includes(q);
      const matchCat = (item.category || item.categoryId)?.toLowerCase().includes(q);
      const matchDesc = item.description?.toLowerCase().includes(q);
      if (!matchName && !matchCat && !matchDesc) return false;
    }
    return true;
  });

  const outOfStockCount = (items || []).filter(
    (i) => i.isAvailable === false || i.inStock === false
  ).length;

  return (
    <div className="space-y-6 select-none text-white">
      {/* Toast Notification */}
      {feedback && (
        <div
          role={feedback.severity === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-24 right-6 z-[1000] px-4 py-3 bg-surface border text-white rounded-xl shadow-2xl flex items-center gap-2.5 animate-in slide-in-from-bottom duration-200 ${
            feedback.severity === 'error' ? 'border-error' : feedback.severity === 'warning' ? 'border-warning' : 'border-success'
          }`}
        >
          {feedback.severity === 'error' ? <CircleAlert aria-hidden="true" className="w-4 h-4 text-error" />
            : feedback.severity === 'warning' ? <AlertTriangle aria-hidden="true" className="w-4 h-4 text-warning" />
            : <CheckCircle2 aria-hidden="true" className="w-4 h-4 text-success" />}
          <span className="text-xs font-bold">{feedback.message}</span>
        </div>
      )}

      {/* Header with Title & Petpooja Sync Action */}
      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-black text-white tracking-wide">
              Menu & Catalog Management
            </h1>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-bold border font-mono uppercase ${
                petpoojaStatus === 'online'
                  ? 'bg-[#0E4825] text-[#4ADE80] border-[#4ADE80]/40'
                  : 'bg-neutral-800 text-neutral-400 border-neutral-600'
              }`}
            >
              Petpooja POS: {petpoojaChip.label}
            </span>
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            {petpoojaStatus === 'online'
              ? '100% Pure Veg catalog. POS bridge connected — catalog state unconfirmed. Manage instant 86ing, category switches & combo meals.'
              : '100% Pure Veg catalog from Burgonomics — POS link not verified. Manage instant 86ing, category switches & combo meals.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {outOfStockCount > 0 && (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-950/60 border border-amber-800 text-amber-300 text-xs font-bold">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
              <span>{outOfStockCount} Items 86ed</span>
            </div>
          )}

          {canCreateCombos && (
            <button
              onClick={() => setShowComboDrawer(true)}
              className="flex min-h-11 items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#112415] hover:bg-[#16301B] text-zinc-200 hover:text-white border border-[#1E3A24] font-bold text-xs transition-colors cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5 text-[#4ADE80]" />
              <span>Combo Builder</span>
            </button>
          )}

          {canSyncPos ? (
            <button
              onClick={handleManualSync}
              disabled={syncPetpooja.isPending || isAllOutlets}
              title={isAllOutlets ? ALL_OUTLETS_SYNC_DISABLED_COPY : undefined}
              className={`flex min-h-11 items-center gap-2 px-4 py-2 rounded-xl font-bold text-xs transition-all border cursor-pointer disabled:cursor-not-allowed ${
                syncSuccess
                  ? 'bg-[#0E4825] text-[#4ADE80] border-[#4ADE80]'
                  : 'bg-[#0E4825] hover:bg-[#155e32] text-white border-[#4ADE80]/30 disabled:opacity-50'
              }`}
            >
              {syncSuccess ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-[#4ADE80]" />
                  <span>Catalog Synced!</span>
                </>
              ) : (
                <>
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[#4ADE80] ${syncPetpooja.isPending ? 'animate-spin' : ''}`}
                  />
                  <span>{syncPetpooja.isPending ? 'Syncing...' : 'Sync POS'}</span>
                </>
              )}
            </button>
          ) : (
            <span
              className="px-3 py-2 rounded-xl bg-[#0A0A0A] border border-[#1E3A24] text-[11px] font-semibold text-zinc-400 max-w-[15rem]"
              title={MENU_SYNC_DENIED_COPY}
            >
              {MENU_SYNC_DENIED_COPY}
            </span>
          )}
        </div>
      </div>

      {isAllOutlets && (
        <div
          data-testid="all-outlets-menu-banner"
          className="rounded-2xl border border-amber-800/60 bg-amber-950/30 p-3.5 text-xs text-amber-200 flex items-center gap-2.5"
        >
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
          <span>
            Viewing All Outlets — select a single outlet in the header to toggle 86 stock, build combos, or sync POS.
          </span>
        </div>
      )}

      {/* Sticky POS divergence panel: the app truth landed, the physical POS
          did not. The record is SERVER-side, so every device at this outlet
          shows the same rows; the device ledger only covers an outlet that
          cannot reach the server. It is a named region, not a live region: the
          rows are steady state, and the page's own toasts keep role=status/alert. */}
      {posSyncDivergences.length === 0 && posSyncListenerError && (
        <div
          role="alert"
          className="rounded-2xl border border-warning/40 bg-[#2A1D05] p-3 text-xs text-zinc-200 flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-warning mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            Outlet-wide POS sync monitoring is unavailable right now — only rows recorded on this device can be shown.
          </span>
        </div>
      )}
      {posSyncDivergences.length > 0 && (
        <section
          aria-label="Petpooja POS sync pending"
          className="sticky top-2 z-30 rounded-2xl border border-warning/50 bg-[#2A1D05] p-4 shadow-lg"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-warning mt-0.5 shrink-0" aria-hidden="true" />
            <div className="flex-1 space-y-2">
              <div>
                <p className="text-xs font-black text-warning">
                  Petpooja POS out of sync for {posSyncDivergences.length}{' '}
                  {posSyncDivergences.length === 1 ? 'item' : 'items'}
                </p>
                <p className="text-[11px] text-zinc-300 mt-0.5">
                  The customer app has the new stock state; the kitchen POS may still sell it.{' '}
                  {/*
                    Scope must match what is actually listed: a device-only row (the
                    report never reached the server, or the endpoint is not deployed
                    yet) is NOT visible to the other tills, and the panel must not say
                    it is. A failed listener is the same claim from the other side.
                  */}
                  {posSyncOutletWide
                    ? 'Shared with every device at this outlet — retry each item once the POS is reachable.'
                    : 'Some rows are recorded on this device only — other tills will not see them until the server is reachable.'}
                </p>
                {posSyncListenerError && (
                  <p className="text-[10px] text-zinc-400 mt-0.5">
                    Outlet-wide sync is unavailable right now — only rows recorded on this
                    device are listed.
                  </p>
                )}
              </div>
              <ul className="space-y-1.5">
                {posSyncDivergences.map((entry) => {
                  // The row carries the POS item id (retry target) and, when the
                  // writer knew it, the product doc id. Match either so a row
                  // recorded by another device still renders its item name.
                  const item = (items || []).find(
                    (i) => i.id === entry.productId || i.petpoojaItemId === entry.itemId,
                  );
                  const isRetrying =
                    retryPosSync.isPending && retryPosSync.variables?.itemId === entry.itemId;
                  // Per-row provenance: this specific row never reached the
                  // server, so it is not on the other tills even when the rest of
                  // the list is.
                  const isDeviceOnly = posSyncDeviceOnlyItemIds.has(entry.itemId);
                  return (
                    <li
                      key={entry.itemId}
                      className="flex items-center justify-between gap-3 rounded-xl bg-black/30 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-white truncate">
                          {item?.name || entry.productId || entry.itemId} —{' '}
                          {entry.wantInStock ? 'should be IN STOCK' : 'should be 86ed'} on POS
                          {isDeviceOnly && (
                            <span className="ml-1.5 rounded bg-warning/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-warning">
                              this device only
                            </span>
                          )}
                        </p>
                        <p className="text-[10px] text-zinc-400 font-mono truncate">
                          {entry.attempts > 0
                            ? `${entry.attempts} retries failed${entry.lastError ? ` · ${entry.lastError}` : ''}`
                            : `POS item ${entry.itemId}`}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={`Retry sync for ${item?.name || entry.productId || entry.itemId}`}
                        onClick={() => void retryPosSync.mutateAsync(entry).catch(() => undefined)}
                        disabled={isRetrying}
                        className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-warning/20 hover:bg-warning/30 border border-warning/50 text-[11px] font-bold text-warning disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className={`w-3 h-3 ${isRetrying ? 'animate-spin' : ''}`} aria-hidden="true" />
                        <span>{isRetrying ? 'Retrying…' : 'Retry POS sync'}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* Search Bar & Filters */}
      <div className="flex flex-col sm:flex-row gap-3 items-center justify-between bg-[#112415] p-3 rounded-2xl border border-[#1E3A24]">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
          <input
            type="text"
            aria-label="Search menu items"
            placeholder="Search items, ingredients, code..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="min-h-11 w-full pl-9 pr-3 py-1.5 bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto overflow-x-auto">
          <button
            onClick={() => setOnlyJainFilter(!onlyJainFilter)}
            aria-pressed={onlyJainFilter}
            className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer border ${
              onlyJainFilter
                ? 'bg-amber-950 text-amber-300 border-amber-800'
                : 'bg-[#0A0A0A] text-zinc-400 border-[#1E3A24] hover:text-white'
            }`}
          >
            Jain Friendly Only
          </button>
        </div>
      </div>

      {/* Category Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#1E3A24] pb-3 lg:flex-nowrap lg:overflow-x-auto">
        <button
          onClick={() => setSelectedCategory('all')}
          aria-pressed={selectedCategory === 'all'}
          className={`min-h-11 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
            selectedCategory === 'all'
              ? 'bg-[#0E4825] text-white shadow-sm border border-[#4ADE80]/30'
              : 'bg-[#112415] text-zinc-400 hover:text-white border border-[#1E3A24]'
          }`}
        >
          All Items ({items?.length || 0})
        </button>

        {categories?.map((cat) => (
          <button
            key={cat.id}
            onClick={() => setSelectedCategory(cat.id)}
            aria-pressed={selectedCategory === cat.id}
            className={`min-h-11 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
              selectedCategory === cat.id
                ? 'bg-[#0E4825] text-white shadow-sm border border-[#4ADE80]/30'
                : 'bg-[#112415] text-zinc-400 hover:text-white border border-[#1E3A24]'
            }`}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {/* Items List */}
      <div className="space-y-3">
        {isLoading ? (
          <div className="p-16 text-center text-zinc-400 text-xs">Loading menu items...</div>
        ) : menuError ? (
          <div role="alert" className="text-center py-16 bg-[#112415] rounded-2xl border border-rose-900/50 p-8 space-y-3">
            <UtensilsCrossed className="w-10 h-10 mx-auto text-rose-400" />
            <h3 className="font-bold text-white text-sm">Menu failed to load</h3>
            <p className="text-xs text-zinc-400">{menuError.message || 'Check connection and permissions, then retry.'}</p>
            <button
              type="button"
              onClick={() => refetchMenu()}
              className="px-4 py-2 rounded-xl bg-[#0E4825] text-emerald-300 font-bold text-xs cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="text-center py-16 bg-[#112415] rounded-2xl border border-[#1E3A24] p-8 space-y-2">
            <UtensilsCrossed className="w-10 h-10 mx-auto text-zinc-600" />
            <h3 className="font-bold text-white text-sm">No items to show</h3>
            <p className="text-xs text-zinc-400">
              The catalog is managed per outlet. If the header says “All Outlets”, choose a
              single outlet first; otherwise adjust your search or category filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('all');
                setOnlyJainFilter(false);
              }}
              className="mt-3 px-4 py-2 rounded-xl bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 text-xs font-bold transition-colors cursor-pointer min-h-[44px]"
            >
              Clear filters
            </button>
          </div>
        ) : (
          filteredItems.map((item) => (
            <MenuItemToggleRow
              key={item.id}
              item={item}
              canEdit={canToggleStock && hasSelectedBranch}
              onToggleStock={handleToggleStock}
              disabledUntilText={
                item.eightSixDuration === '2_hours'
                  ? 'Until rush ends'
                  : item.eightSixDuration === 'rest_of_day'
                  ? 'Auto-renews 6 AM'
                  : 'Disabled'
              }
            />
          ))
        )}
      </div>

      {/* 86ing Duration & Reason Modal */}
      <Instant86ingModal
        isOpen={!!eightSixTargetItem}
        onClose={() => setEightSixTargetItem(null)}
        item={eightSixTargetItem}
        onConfirm86={handleConfirm86}
        loading={markItem86.isPending}
      />

      {/* Combo Builder Drawer */}
      <ComboBuilderDrawer
        isOpen={showComboDrawer}
        onClose={() => setShowComboDrawer(false)}
        availableItems={items || []}
        onCreateCombo={async (data) => {
          await createComboMeal.mutateAsync(data);
          showToast(`Combo meal "${data.name}" created at ₹${data.price}!`);
        }}
        loading={createComboMeal.isPending}
      />
    </div>
  );
}

export default MenuPage;
