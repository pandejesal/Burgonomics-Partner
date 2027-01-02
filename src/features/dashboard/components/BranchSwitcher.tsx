import React, { useRef, useState } from 'react';
import { Store, Power, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';

export interface BranchOption {
  id: string;
  name: string;
  city: string;
  isAcceptingOrders?: boolean;
}

interface BranchSwitcherProps {
  branches: BranchOption[];
  selectedBranchId: string;
  isSuperadmin: boolean;
  onSelectBranch: (branchId: string) => void;
  onToggleStoreStatus?: (branchId: string, isAccepting: boolean) => Promise<void> | void;
  canToggleStoreStatus?: boolean;
}

export function BranchSwitcher({
  branches,
  selectedBranchId,
  isSuperadmin,
  onSelectBranch,
  onToggleStoreStatus,
  canToggleStoreStatus,
}: BranchSwitcherProps) {
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isToggling, setIsToggling] = useState(false);
  const allowStoreToggle =
    (canToggleStoreStatus ?? Boolean(onToggleStoreStatus)) && Boolean(onToggleStoreStatus);

  // "All Outlets" is not an outlet. The old fallback to branches[0] let the
  // master switch pause/reopen an arbitrary store while the selector still
  // displayed "All Outlets" (and fabricated an "online" card when the branch
  // list failed to load). Require a real outlet for the toggle.
  const selectedBranch = branches.find((b) => b.id === selectedBranchId) ?? null;
  const isAccepting = selectedBranch?.isAcceptingOrders !== false;

  // "Pause store" stops every incoming order, so the confirm must be a real
  // dialog: focus enters on CANCEL (the safe action), Tab stays inside,
  // Escape dismisses without pausing, and focus returns to the store toggle.
  // Escape is ignored while the server call is in flight, matching the other
  // destructive dialogs — unmounting mid-request would hide the outcome.
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: showConfirmModal,
    onEscape: () => {
      if (isToggling) return;
      setShowConfirmModal(false);
    },
    initialFocusRef: cancelButtonRef,
  });

  const handleToggleClick = () => {
    if (!allowStoreToggle) return;
    if (!selectedBranch) {
      toast.error('Select a single outlet before changing its status.');
      return;
    }
    setShowConfirmModal(true);
  };

  const handleConfirmToggle = async () => {
    if (!allowStoreToggle || !selectedBranch) {
      setShowConfirmModal(false);
      return;
    }
    setIsToggling(true);
    try {
      const nextStatus = !isAccepting;
      if (onToggleStoreStatus) {
        // Rule C (fix wave 2026-11-20): the caller routes this to the server
        // gate, so a failure THROWS and the success toast below never runs. The
        // old handler was fire-and-forget over a branch flag that no ordering
        // path reads.
        await onToggleStoreStatus(selectedBranch.id, nextStatus);
        toast.success(
          nextStatus
            ? `${selectedBranch.name} is now LIVE & Accepting Orders!`
            : `${selectedBranch.name} is now PAUSED — customers stop ordering, and Petpooja cannot reopen it.`
        );
        setShowConfirmModal(false);
      } else {
        // No handler wired means the switch cannot stop orders. Say so instead
        // of claiming a status change that did not happen.
        toast.error(
          'This outlet switch is not wired to the store gate — nothing was changed.'
        );
      }
    } catch (err) {
      const message = (err as Error)?.message || 'the server refused the change';
      toast.error(`Store status NOT changed — ${message}`, {
        description: `${selectedBranch.name} keeps its previous status.`,
      });
    } finally {
      setIsToggling(false);
    }
  };

  return (
    <>
      <div className="flex w-full min-w-0 flex-col gap-3 rounded-3xl border border-neutral-800 bg-[#0D0D0D] p-3.5 shadow-md select-none sm:flex-row sm:items-center sm:justify-between">
        {/* Branch Selector */}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="shrink-0 rounded-2xl border border-emerald-500/40 bg-[#0E4825] p-2 text-emerald-300">
            <Store className="h-5 w-5" />
          </div>

          <div className="min-w-0 flex-1 space-y-0.5">
            <span className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400">
              Active Store Outlet
            </span>

            {isSuperadmin ? (
              <select
                aria-label="Active store outlet"
                value={selectedBranchId}
                onChange={(e) => onSelectBranch(e.target.value)}
                className="min-h-11 w-full max-w-full truncate rounded-xl border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-base sm:text-xs font-bold text-white focus:border-accent-light focus:outline-none sm:w-auto sm:max-w-[240px]"
              >
                <option value="all">All Outlets</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.city})
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-xs font-black text-white">
                  {selectedBranch?.name ?? 'Select an outlet'}
                </span>
                {selectedBranch?.city && (
                  <span className="shrink-0 text-[10px] font-bold text-neutral-500">
                    ({selectedBranch.city})
                  </span>
                )}
                <span title="Scoped to your assigned branch">
                  <Lock className="ml-1 h-3 w-3 shrink-0 text-neutral-500" />
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Master Store Online / Offline Toggle */}
        <div className="flex w-full shrink-0 items-center sm:w-auto">
          {allowStoreToggle ? (
            <button
              type="button"
              onClick={handleToggleClick}
              disabled={!selectedBranch}
              className={`flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-black uppercase tracking-wider shadow-md transition-all cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed sm:w-auto ${
                !selectedBranch
                  ? 'border border-neutral-700 bg-neutral-900 text-neutral-400'
                  : isAccepting
                    ? 'border border-emerald-500/40 bg-[#0E4825] text-emerald-300 hover:bg-[#135d30]'
                    : 'border border-rose-500/40 bg-rose-950 text-rose-300 hover:bg-rose-900'
              }`}
            >
              <Power className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {!selectedBranch ? 'Select Outlet' : isAccepting ? 'Store Online' : 'Store Paused'}
              </span>
            </button>
          ) : (
            <div
              data-testid="store-status-readonly"
              title="View only — outlet staff, branch owners, or brand admins can open or close an outlet"
              className={`flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-black uppercase tracking-wider sm:w-auto ${
                !selectedBranch
                  ? 'border border-neutral-700 bg-neutral-900 text-neutral-400'
                  : isAccepting
                    ? 'border border-emerald-500/30 bg-[#0E4825]/60 text-emerald-300'
                    : 'border border-rose-500/30 bg-rose-950/60 text-rose-300'
              }`}
            >
              <Power className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {!selectedBranch
                  ? 'All Outlets'
                  : isAccepting
                    ? 'Store Online (View only)'
                    : 'Store Paused (View only)'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Modal */}
      {showConfirmModal && selectedBranch && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="branch-toggle-confirm-title"
            className="bg-[#0F0F0F] border border-neutral-800 rounded-3xl w-full max-w-sm p-5 shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="flex items-center gap-2.5">
              <div
                className={`p-2.5 rounded-2xl border ${
                  isAccepting
                    ? 'bg-rose-950 border-rose-500/40 text-rose-400'
                    : 'bg-emerald-950 border-emerald-500/40 text-emerald-400'
                }`}
              >
                <Power className="w-5 h-5" />
              </div>
              <div>
                <h3 id="branch-toggle-confirm-title" className="font-black text-white text-sm">
                  {isAccepting ? 'Pause Store Operations?' : 'Re-open Store Operations?'}
                </h3>
                <p className="text-[11px] text-neutral-400">{selectedBranch.name}</p>
              </div>
            </div>

            <p className="text-xs text-neutral-300 leading-relaxed">
              {isAccepting
                ? 'Pausing store will prevent new customers on the mobile app from placing delivery and takeaway orders.'
                : 'Re-opening will immediately make the menu live and open the checkout gates for customers.'}
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-800">
              <button
                ref={cancelButtonRef}
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="min-h-11 px-4 py-2 rounded-xl bg-neutral-900 text-neutral-300 hover:text-white font-bold text-xs cursor-pointer"
              >
                Cancel
              </button>

              <button
                type="button"
                disabled={isToggling}
                onClick={handleConfirmToggle}
                className={`min-h-11 px-4 py-2 rounded-xl font-black text-xs uppercase tracking-wider shadow-md transition-all cursor-pointer ${
                  isAccepting
                    ? 'bg-rose-900 hover:bg-rose-800 text-white'
                    : 'bg-[#0E4825] hover:bg-[#135d30] text-emerald-300'
                }`}
              >
                {isToggling
                  ? 'Updating...'
                  : isAccepting
                  ? 'Yes, Pause Store'
                  : 'Yes, Open Store'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default BranchSwitcher;
