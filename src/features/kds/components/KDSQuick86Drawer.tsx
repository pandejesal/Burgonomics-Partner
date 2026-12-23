import { useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useBranchMenu } from '@/features/menu/hooks/useBranchMenu';
import { normalizeBranchTargetId } from '@/utils/branchScope';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';
import { useOnlineStatus } from '@/components/ui/OfflineBanner';
import { ModalPortal } from '@/components/ui/ModalPortal';
import type { MenuItem } from '@/types';

export interface KDSQuick86DrawerProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * A7 #5: the outlet the board is actually showing. `null` means the board is
   * showing MORE THAN ONE outlet, and 86ing from here would silently write to
   * whichever branch the session happened to list first — so the drawer refuses
   * and asks staff to pick an outlet. Absent (`undefined`) keeps the historical
   * "session's first branch" behaviour for callers that do not pass one.
   */
  branchId?: string | null;
  /** Outlet name stamped in the header so staff can see what they are writing. */
  branchName?: string | null;
  /**
   * The outlets this caller may write to, plus `onBranchChange`, so the drawer
   * renders its own outlet selector — picking one is the explicit target
   * instead of a dead-ended refusal. A single authorised outlet is allowed here
   * too: a brand-wide account whose directory has exactly one outlet still has
   * to choose it (nothing may be inferred).
   */
  branchOptions?: ReadonlyArray<{ id: string; name?: string | null }>;
  onBranchChange?: (branchId: string | null) => void;
  /**
   * W5-R3-F9: why no outlet list is available. `'error'` means the directory
   * read REJECTED (network/rules), which is not the same fact as "this account
   * has no outlet": the refusal must name the failed read and offer a retry
   * instead of telling staff to ask for an assignment that would not help.
   */
  branchDirectoryState?: 'ok' | 'error';
  /** Retry the failed outlet-directory read from the refusal panel. */
  onRetryBranchDirectory?: () => void;
  /**
   * Global roles (brand owner / developer / support / regional manager) may
   * target any outlet in the directory, so "ask a brand admin to assign this
   * account" is never the right advice for them.
   */
  isGlobalRole?: boolean;
  /**
   * May this session write stock/86 changes? Products rules allow
   * brand_owner/developer/branch_owner/branch_staff only; read-only roles must
   * not trigger a write. Defaults to true for standalone callers; the KDS page
   * passes the canonical order-write role predicate.
   */
  canEdit?: boolean;
}

/**
 * Single source of truth for "sellable", matching the customer/money gate:
 * canonical `inStock === true` only (missing/non-boolean is out of stock),
 * and no explicit sibling/`explicitlyDisabled` disable.
 */
export function isItemInStock(item: MenuItem): boolean {
  if (item.inStock !== true) return false;
  if (item.explicitlyDisabled === true) return false;
  if (item.isAvailable === false) return false;
  if (item.available === false) return false;
  return true;
}

export function filter86Items(items: MenuItem[], query: string): MenuItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => {
    const name = (item.name || '').toLowerCase();
    const category = String(
      (item as unknown as Record<string, unknown>).category ?? item.categoryId ?? '',
    ).toLowerCase();
    return name.includes(q) || category.includes(q);
  });
}

/** Args for the 1-tap toggle: in-stock -> 86 it (false), 86'd -> restore (true). */
export function get86ToggleArgs(item: MenuItem): { itemId: string; available: boolean } {
  return { itemId: item.id, available: !isItemInStock(item) };
}

export function KDSQuick86Drawer({
  isOpen,
  onClose,
  branchId,
  branchName,
  branchOptions,
  onBranchChange,
  branchDirectoryState = 'ok',
  onRetryBranchDirectory,
  isGlobalRole = false,
  canEdit = true,
}: KDSQuick86DrawerProps) {
  const [query, setQuery] = useState('');
  const online = useOnlineStatus();
  const { items, isLoading, error, refetch, toggleAvailability, markItem86 } = useBranchMenu(branchId);
  void markItem86;

  // `undefined` = caller does not scope this drawer; `null` (or the persisted
  // 'all'/blank aggregate sentinel) = no single outlet, which has no valid
  // write target. Both mean the drawer must refuse.
  const writeBranchId = normalizeBranchTargetId(branchId);
  const unscopedOutlet = branchId !== undefined && writeBranchId === null;
  // W3-R3-F3: ONE label for the write target, shared by the header and the
  // destructive confirm. The confirm used to fall back to `branchName ??
  // 'this outlet'`, so with a resolved branch id but no board row to name it
  // the header said the real outlet while the confirm said "this outlet".
  const writeBranchLabel = branchName || writeBranchId || 'this outlet';
  const targetLabel = unscopedOutlet ? 'No single outlet' : writeBranchLabel;
  // W4-R3-F1: the refusal copy must only point at a selector that is actually
  // on screen. A brand-wide account on `/kds` (no app shell, no BranchSwitcher)
  // used to be told to "pick one outlet in the toolbar outlet selector above"
  // while no such control existed anywhere on the page.
  const hasOutletOptions = Boolean(branchOptions && branchOptions.length > 0 && onBranchChange);

  const filtered = useMemo(
    () => filter86Items(items ?? [], query),
    [items, query],
  );

  // A11Y: the drawer is destructive-by-omission (86'ing the wrong SKU stops
  // sales), so it must not be reachable only by tabbing past every ticket.
  // Focus enters on the search field, Tab stays inside, Escape closes and
  // focus returns to the '86 / Stock' trigger that opened it.
  const searchInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: isOpen,
    onEscape: onClose,
    initialFocusRef: searchInputRef,
  });

  if (!isOpen) return null;

  type ToggleArgs = { itemId: string; available: boolean };
  type ToggleShape = ((args: ToggleArgs) => void) | { mutate?: (args: ToggleArgs) => void; isPending?: boolean };
  const rawToggle = toggleAvailability as unknown as ToggleShape;
  const isToggling =
    typeof rawToggle === 'function' ? false : (rawToggle.isPending ?? false);

  const handleToggle = (item: MenuItem) => {
    // Role gate: products rules refuse support/regional_manager writes.
    if (!canEdit) return;
    // Fail closed: without one definite outlet the write would land on the
    // wrong branch's product doc (and 86 that outlet's POS SKU).
    if (unscopedOutlet) return;
    // Offline gate: never optimistic-flip into a queue a reload discards.
    if (!online) return;
    const args = get86ToggleArgs(item);
    // 86ing is an outlet-wide kill switch: confirm before a mid-rush mis-tap.
    // Restoring stock is safe and stays one tap.
    if (args.available === false && typeof window !== 'undefined') {
      const confirmed =
        window.confirm(
          `Mark "${item.name}" out of stock at ${writeBranchLabel}? Customers will not be able to order it online until it is restored. POS availability is managed at the Petpooja POS.`
        ) !== false;
      if (!confirmed) return;
    }
    if (typeof rawToggle === 'function') {
      rawToggle(args);
      return;
    }
    rawToggle.mutate?.(args);
  };

  const inStockCount = (items ?? []).filter(isItemInStock).length;
  const outCount = (items ?? []).length - inStockCount;

  const drawer = (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kds-quick86-title"
    >
      <div
        className="absolute inset-0 bg-black/70"
        onClick={onClose}
        aria-hidden="true"
        data-testid="86-drawer-backdrop"
      />
      <aside className="fixed right-0 top-0 bottom-0 z-50 w-full max-w-md shadow-2xl bg-[#121212] border-l border-neutral-800 text-white flex flex-col">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-neutral-800">
          <div className="min-w-0">
            <h2 id="kds-quick86-title" className="text-sm font-black uppercase tracking-wider">86 / Stock</h2>
            <p className="text-[11px] text-neutral-400 font-medium">
              {isLoading
                ? 'Loading menu… stock counts unknown'
                : error
                  ? 'Menu unavailable — stock counts unknown'
                  : `1-tap online-ordering toggle \u2022 ${inStockCount} in stock \u2022 ${outCount} 86\u2019d`}
            </p>
            <p className="text-[10px] text-neutral-500">
              POS availability is toggled at the Petpooja POS.
            </p>
            {/* A7 #5: name the outlet these writes actually land on. */}
            <p
              data-testid="86-drawer-outlet"
              className={`text-[11px] font-bold mt-0.5 ${
                unscopedOutlet ? 'text-rose-300' : 'text-emerald-300'
              }`}
            >
              {unscopedOutlet ? 'Pick an outlet first' : `Outlet: ${targetLabel}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close 86 drawer"
            className="inline-flex min-h-11 items-center gap-1 px-3 py-1.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-300 hover:text-white hover:bg-neutral-800 text-xs font-bold transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
            <span>Done</span>
          </button>
        </div>

        {/* A7 #5: refusing to write is the honest state. The old drawer wrote
            to the session's first branch while the board showed another one. */}
        {/* Role gate: read-only roles may view the drawer but must not trigger
            stock/86 writes the products rules will refuse. */}
        {!canEdit && (
          <div
            role="note"
            className="mx-4 mt-3 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-[11px] font-bold text-rose-200"
          >
            Read-only: your role cannot change stock or 86 items. Ask a brand
            owner, developer, branch owner, or branch staff to update availability.
          </div>
        )}

        {!online && (
          <div
            role="alert"
            className="mx-4 mt-3 rounded-xl border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] font-bold text-amber-200"
          >
            You are offline — 86/stock toggles are disabled so a change can
            never flip on screen without being saved. Reconnect and retry.
          </div>
        )}

        {unscopedOutlet && (
          <>
            <div
              role="alert"
              className="mx-4 mt-3 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-[11px] font-bold text-rose-200"
            >
              {hasOutletOptions ? (
                <>
                  86 and stock toggles are disabled: no single outlet is selected for this board,
                  so there is no branch to mark. Pick one outlet in the outlet selector below, then
                  these toggles target it.
                </>
              ) : branchDirectoryState === 'error' ? (
                <>
                  86 and stock toggles are disabled: the outlet list could not be loaded, so there
                  is no outlet to select as the target. Retry the outlet list, then pick the outlet
                  this board should mark.
                </>
              ) : isGlobalRole ? (
                <>
                  86 and stock toggles are disabled: this board has no single outlet target and the
                  outlet directory lists no outlets yet. Add an outlet in Stores, then reopen this
                  drawer.
                </>
              ) : (
                <>
                  86 and stock toggles are disabled: this account has no single outlet to mark and
                  there is no outlet list to choose from. Ask a brand admin to assign this account
                  to an outlet, then reopen this drawer.
                </>
              )}
            </div>
            {/* The retry lives OUTSIDE the alert so the live region carries only
                the sentence, not an interactive control. */}
            {!hasOutletOptions &&
            branchDirectoryState === 'error' &&
            onRetryBranchDirectory ? (
              <div className="mx-4 mt-2">
                <button
                  type="button"
                  data-testid="86-drawer-retry-directory"
                  onClick={onRetryBranchDirectory}
                  className="min-h-11 px-3 py-1.5 rounded-lg border border-rose-400/60 bg-rose-900/40 text-[11px] font-black text-rose-100 hover:bg-rose-900/70 transition-colors cursor-pointer"
                >
                  Retry outlet list
                </button>
              </div>
            ) : null}
          </>
        )}

        {hasOutletOptions && (
          <div className="mx-4 mt-3 flex items-center gap-2">
            <label htmlFor="kds-86-outlet-select" className="text-[11px] font-bold text-neutral-400">
              Outlet
            </label>
            <select
              id="kds-86-outlet-select"
              aria-label="Outlet"
              data-testid="86-drawer-outlet-select"
              value={branchId ?? ''}
              onChange={(e) => onBranchChange?.(e.target.value || null)}
              className="min-h-11 flex-1 px-2 py-1.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-200 text-xs font-bold cursor-pointer"
            >
              <option value="">Select outlet</option>
              {branchOptions?.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name ?? option.id}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="px-4 py-3 border-b border-neutral-800">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search items or categories..."
              aria-label="Search menu items"
              className="w-full min-h-11 pl-9 pr-3 py-2 rounded-xl bg-neutral-900 border border-neutral-800 text-base sm:text-sm text-white placeholder:text-neutral-500 outline-none focus:border-neutral-600"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3">
          {error ? (
            <div role="alert" className="space-y-2 rounded-xl border border-rose-800/60 bg-rose-950/40 p-3">
              <p className="text-xs text-rose-100 font-semibold">Stock list could not be read.</p>
              <p className="text-[11px] text-rose-200/80">
                This is NOT an empty menu and the counts are unknown — do not assume
                everything is in stock.
              </p>
              <p className="text-[10px] font-mono text-rose-300/70 break-words">
                {error instanceof Error ? error.message : String(error)}
              </p>
              {refetch && (
                <button
                  type="button"
                  onClick={() => void refetch()}
                  className="min-h-11 px-3 py-1.5 rounded-lg bg-rose-900/50 hover:bg-rose-900 border border-rose-700 text-rose-100 font-bold text-xs cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>
          ) : isLoading ? (
            <p className="text-xs text-neutral-400 italic py-6 text-center" role="status">
              Loading menu…
            </p>
          ) : filtered.length === 0 ? (
            <p className="text-xs text-neutral-500 italic py-6 text-center">
              {query.trim()
                ? `No items match "${query.trim()}".`
                : 'No menu items found for this outlet.'}
            </p>
          ) : (
            <ul className="space-y-2">
              {filtered.map((item) => {
                const inStock = isItemInStock(item);
                const categoryLabel = String(
                  (item as unknown as Record<string, unknown>).category ??
                    item.categoryId ??
                    'uncategorized',
                );
                return (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-3 p-3 rounded-xl bg-neutral-900/90 border border-neutral-800"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-white leading-tight truncate">
                        {item.name}
                      </p>
                      <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-neutral-400 text-[10px] font-bold uppercase tracking-wider">
                        {categoryLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      data-testid={`86-toggle-${item.id}`}
                      disabled={isToggling || unscopedOutlet || !online || !canEdit}
                      onClick={() => handleToggle(item)}
                      aria-pressed={!inStock}
                      aria-label={`${item.name} is ${inStock ? 'in stock' : '86 sold out'} — tap to mark ${inStock ? 'out of stock' : 'back in stock'}`}
                      className={`shrink-0 min-h-11 px-3 py-2 rounded-xl text-xs font-black border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                        inStock
                          ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-300 hover:bg-emerald-900/60'
                          : 'border-rose-500/50 bg-rose-950/40 text-rose-300 hover:bg-rose-900/60'
                      }`}
                    >
                      {inStock ? 'IN STOCK' : '86 SOLD OUT'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );

  // Portal: the drawer is a page-level dialog, not a child of the makeline.
  return <ModalPortal>{drawer}</ModalPortal>;
}

export default KDSQuick86Drawer;
