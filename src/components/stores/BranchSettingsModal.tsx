import React, { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import {
  X,
  Settings,
  Clock,
  Bike,
  Megaphone,
  CheckCircle2,
} from 'lucide-react';
import type { Branch, AcceptingOrdersStatus } from '@/types';
import { isStoreClosedByStaff } from '@/features/stores/services/operatingGate';
import { useAuthStore } from '@/stores/authStore';
import { canReadBranchSecrets, readBranchSecrets } from '@/utils/branchSecrets';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';

interface BranchSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  branch: Branch | null;
  onSave: (branchId: string, updatedSettings: Partial<Branch>) => Promise<void>;
  loading?: boolean;
  /** support/regional_manager cannot write branches (rules): view only. */
  readOnly?: boolean;
}

/**
 * Operator-facing copy for a branch-save rejection. The caller
 * (`BranchesPage.handleSaveBranchSettings`) annotates gate-applied failures
 * with "WAS applied" via `annotateBranchSaveError`; that marker is what
 * separates "the outlet moved, the patch did not" from "nothing was saved".
 * Pure — unit-tested in `BranchSettingsModal.partialSave.test.ts`.
 */
export function branchSaveFailureCopy(error: unknown): { title: string; description: string } {
  const message = error instanceof Error ? error.message : String(error);
  if (/WAS applied/i.test(message)) {
    return { title: 'Outlet settings NOT fully saved', description: message };
  }
  return { title: 'Outlet settings NOT saved — nothing was applied', description: message };
}

/**
 * Parses a free-text operating time into minutes past midnight, or null.
 * Mirrors the customer resolver's grammar (`operatingHours.ts`
 * parseHourMinute): 12-hour with meridiem, or 24-hour. Pure.
 */
export function parseOperatingTime(value: string): number | null {
  const match = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)?\s*$/i.exec(value || '');
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59) return null;
  const meridiem = match[3]?.toUpperCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'PM' ? 12 : 0);
  } else if (hour > 23) {
    return null;
  }
  return hour * 60 + minute;
}

export type OperatingHoursAssessment =
  | { ok: true; includeHours: boolean; overnight: boolean }
  | { ok: false; field: 'open' | 'close' | 'both'; message: string };

/**
 * Decides whether an hours edit may ride along with the outlet settings save.
 *
 * Overnight windows (close past midnight, e.g. 6:00 PM–2:00 AM) are valid:
 * the customer resolver reads them as next-day closes. Equal open/close is
 * not a schedule (the resolver fail-closes it), so an OPEN outlet is refused
 * until the times are fixed.
 *
 * A staff-CLOSED outlet is the exception: garbage hours must never hold the
 * close itself hostage. The gate alone stops ordering, so an invalid edit is
 * left out of the payload (the stored hours are kept for the reopen) instead
 * of blocking the save — the old unconditional check meant an operator whose
 * legacy hours were malformed free text could not close the outlet at all.
 */
export function assessOperatingHours(input: {
  open: string;
  close: string;
  outletClosed: boolean;
}): OperatingHoursAssessment {
  const openMinutes = parseOperatingTime(input.open);
  const closeMinutes = parseOperatingTime(input.close);
  if (openMinutes === null || closeMinutes === null) {
    if (input.outletClosed) return { ok: true, includeHours: false, overnight: false };
    return {
      ok: false,
      field:
        openMinutes === null && closeMinutes === null
          ? 'both'
          : openMinutes === null
            ? 'open'
            : 'close',
      message: 'Opening and closing times must be valid, e.g. 11:00 AM and 11:30 PM.',
    };
  }
  if (openMinutes === closeMinutes) {
    if (input.outletClosed) return { ok: true, includeHours: false, overnight: false };
    return { ok: false, field: 'both', message: 'Opening and closing times must differ.' };
  }
  return { ok: true, includeHours: true, overnight: closeMinutes < openMinutes };
}

export const BranchSettingsModal: React.FC<BranchSettingsModalProps> = ({
  isOpen,
  onClose,
  branch,
  onSave,
  loading = false,
  readOnly = false,
}) => {
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [status, setStatus] = useState<AcceptingOrdersStatus>('open');
  const [originalStatus, setOriginalStatus] = useState<AcceptingOrdersStatus>('open');
  const [openTime, setOpenTime] = useState('11:00 AM');
  const [closeTime, setCloseTime] = useState('11:30 PM');
  const [prepTime, setPrepTime] = useState(20);
  const [deliveryRadius, setDeliveryRadius] = useState(7);
  const [announcement, setAnnouncement] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [hoursError, setHoursError] = useState<{ field: 'open' | 'close' | 'both'; message: string } | null>(null);
  const openTimeRef = useRef<HTMLInputElement>(null);
  const closeTimeRef = useRef<HTMLInputElement>(null);
  // SEC-11: the POS id is in the brand-only `branch_secrets/{branchId}`, not on
  // the branch directory document. It is kept WITH the branch id it was read
  // for, so a branch switch never shows the previous outlet's id while the new
  // read is in flight — and no synchronous reset is needed inside an effect.
  const [secret, setSecret] = useState<{ branchId: string; petpoojaStoreId: string } | null>(null);
  const [secretsReadErrorBranchId, setSecretsReadErrorBranchId] = useState<string | null>(null);
  const { user } = useAuthStore();
  const canReadSecrets = canReadBranchSecrets(user?.role);
  // Derived during render: the field shows a value only for the branch on
  // screen. A role the rules deny sees an empty field — it must not read or
  // write a collection it has no access to.
  const petpoojaStoreId =
    branch && secret?.branchId === branch.id ? secret.petpoojaStoreId : '';
  const secretsReadFailed = Boolean(branch && secretsReadErrorBranchId === branch.id);
  const setPetpoojaStoreId = (value: string) => {
    if (!branch) return;
    setSecret({ branchId: branch.id, petpoojaStoreId: value });
  };

  useEffect(() => {
    if (!branch || !canReadSecrets) return;
    let active = true;
    void readBranchSecrets(branch.id)
      .then((secrets) => {
        if (!active) return;
        setSecretsReadErrorBranchId((cur) => (cur === branch.id ? null : cur));
        setSecret({ branchId: branch.id, petpoojaStoreId: secrets?.petpoojaStoreId ?? '' });
      })
      .catch(() => {
        if (!active) return;
        setSecret((cur) => (cur?.branchId === branch.id ? null : cur));
        setSecretsReadErrorBranchId(branch.id);
      });
    return () => {
      active = false;
    };
  }, [branch, canReadSecrets]);

  useEffect(() => {
    if (branch) {
      setName(branch.name || '');
      setCity(branch.city || '');
      setAddress(branch.address || '');
      setPhone(branch.phone || '');
      // r3 A5: a staff-close override outranks the cached mirrors; the modal
      // must display and compare against the EFFECTIVE status.
      const effective: AcceptingOrdersStatus = isStoreClosedByStaff(branch)
        ? 'closed'
        : branch.acceptingOrdersStatus || (branch.active ? 'open' : 'closed');
      setStatus(effective);
      setOriginalStatus(effective);
      setOpenTime(branch.operatingHours?.open || '11:00 AM');
      setCloseTime(branch.operatingHours?.close || '11:30 PM');
      setPrepTime(branch.prepTimeMinutes || 20);
      setDeliveryRadius(branch.deliveryRadiusKm || 7);
      setAnnouncement(branch.announcementBanner || '');
    }
  }, [branch]);

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: isOpen && Boolean(branch),
    onEscape: onClose,
  });

  if (!isOpen || !branch) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // The parent's `loading` only tracks the branch patch; the gate call ahead
    // of it (close/reopen) runs while Save still reads enabled, so a second
    // submit could double-apply the save. Guard re-entry locally.
    if (submitting) return;
    setHoursError(null);
    // Hours are free text in this form too. Invalid/equal times take the outlet
    // off sale in the customer app (fail-closed resolver), so refuse the save —
    // unless the outlet is being closed, where the gate alone stops ordering
    // and bad hours text must not block the close (see assessOperatingHours).
    const hours = assessOperatingHours({
      open: openTime,
      close: closeTime,
      outletClosed: status === 'closed',
    });
    if (!hours.ok) {
      setHoursError({ field: hours.field, message: hours.message });
      toast.error(hours.message);
      (hours.field === 'close' ? closeTimeRef : openTimeRef).current?.focus();
      return;
    }
    // r3 A5: only an EXPLICIT gate change goes to the server route. An
    // unrelated edit from a stale open modal must not carry active/status and
    // accidentally request a reopen after another session closed the outlet.
    const payload: Partial<Branch> = {
      name,
      city,
      address,
      phone,
      prepTimeMinutes: prepTime,
      deliveryRadiusKm: deliveryRadius,
      announcementBanner: announcement,
    };
    if (hours.includeHours) {
      payload.operatingHours = { open: openTime, close: closeTime };
    }
    // SEC-11: the POS id belongs to branch_secrets. Send it only when the
    // brand-only read SUCCEEDED for this branch. While the read is pending or
    // failed `secret` is null, and sending the rendered empty string used to
    // overwrite a live POS link on an unrelated save.
    if (canReadSecrets && secret?.branchId === branch.id) {
      payload.petpoojaStoreId = petpoojaStoreId;
    }
    if (status !== originalStatus) {
      payload.active = status !== 'closed';
      payload.acceptingOrdersStatus = status;
    }
    setSubmitting(true);
    try {
      await onSave(branch.id, payload);
    } catch (err) {
      // Partial saves are real: the gate may have moved while the patch
      // failed. The copy names which half landed, the outlet list is
      // re-read so no card shows a stale state, and the modal STAYS OPEN
      // for retry. Close only on full success.
      // Deliberately NOT `useQueryClient()` here: this modal also renders
      // standalone outside a QueryClientProvider (reflow suite), where that
      // hook throws. The shared client is the same instance the app provides
      // (same pattern as `refreshBranchCache`).
      const copy = branchSaveFailureCopy(err);
      toast.error(copy.title, { description: copy.description });
      const { queryClient } = await import('@/core/query/queryClient');
      await queryClient.invalidateQueries({ queryKey: ['branches'] });
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="branch-settings-title"
        tabIndex={-1}
        className="bg-surface border border-border rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl text-white"
      >
        {/* Header */}
        <div className="p-6 border-b border-border flex items-center justify-between sticky top-0 bg-surface z-10">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-surface-hover text-accent-light">
              <Settings className="w-5 h-5" />
            </div>
            <div>
              <h2 id="branch-settings-title" className="text-lg font-bold text-white">Delivery &amp; Outlet Settings</h2>
              <p className="text-xs text-zinc-400">
                Live configuration synced in real-time to the Burgonomics Delivery App
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-surface-hover transition-colors"
           aria-label="Close" type="button">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {readOnly && (
            <div role="note" className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-3 text-xs font-bold text-amber-200">
              This outlet is read-only for your role. Ask a brand admin to change its settings.
            </div>
          )}
          <fieldset disabled={readOnly} className="space-y-5 border-0 p-0 m-0 min-w-0">
          {/* Order Acceptance Status Switcher */}
          <div className="bg-bg p-4 rounded-xl border border-border space-y-2">
            <label className="block text-xs font-bold text-zinc-300">
              Live Order Acceptance Status (Delivery App)
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setStatus('open')}
                aria-pressed={status === 'open'}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors flex items-center justify-center space-x-1.5 ${
                  status === 'open'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-surface text-zinc-400 hover:text-white border border-border'
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-emerald-300"></span>
                <span>Accepting Orders</span>
              </button>

              <button
                type="button"
                onClick={() => setStatus('busy')}
                aria-pressed={status === 'busy'}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors flex items-center justify-center space-x-1.5 ${
                  status === 'busy'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'bg-surface text-zinc-400 hover:text-white border border-border'
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-amber-300"></span>
                <span>Busy (Delays)</span>
              </button>

              <button
                type="button"
                onClick={() => setStatus('closed')}
                aria-pressed={status === 'closed'}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors flex items-center justify-center space-x-1.5 ${
                  status === 'closed'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'bg-surface text-zinc-400 hover:text-white border border-border'
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-rose-300"></span>
                <span>Temporarily Closed</span>
              </button>
            </div>
          </div>

          {/* Announcement Banner */}
          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1.5 flex items-center space-x-1.5">
              <Megaphone className="w-3.5 h-3.5 text-accent-light" />
              <span>Customer Announcement Banner (Delivery App Header)</span>
            </label>
            <input
              type="text"
              placeholder="e.g. Weekend special: 20% off all burgers"
              value={announcement}
              onChange={(e) => setAnnouncement(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
            />
          </div>

          {/* Operational Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5 flex items-center space-x-1.5">
                <Clock className="w-3.5 h-3.5 text-emerald-400" />
                <span>Kitchen Prep Time (Minutes)</span>
              </label>
              <input
                type="number"
                min="5"
                max="90"
                value={prepTime}
                onChange={(e) => setPrepTime(parseInt(e.target.value) || 20)}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5 flex items-center space-x-1.5">
                <Bike className="w-3.5 h-3.5 text-cyan-400" />
                <span>Delivery Radius (Kilometers)</span>
              </label>
              <input
                type="number"
                min="1"
                max="25"
                value={deliveryRadius}
                onChange={(e) => setDeliveryRadius(parseInt(e.target.value) || 7)}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              />
            </div>
          </div>

          {/* Operating Hours */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="branch-open-time" className="block text-xs font-semibold text-zinc-300 mb-1.5">
                Opening Time
              </label>
              <input
                ref={openTimeRef}
                id="branch-open-time"
                type="text"
                value={openTime}
                onChange={(e) => { setOpenTime(e.target.value); setHoursError(null); }}
                placeholder="e.g. 11:00 AM"
                aria-invalid={hoursError?.field === 'open' || hoursError?.field === 'both' || undefined}
                aria-describedby={hoursError ? 'branch-hours-error' : undefined}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              />
            </div>

            <div>
              <label htmlFor="branch-close-time" className="block text-xs font-semibold text-zinc-300 mb-1.5">
                Closing Time
              </label>
              <input
                ref={closeTimeRef}
                id="branch-close-time"
                type="text"
                value={closeTime}
                onChange={(e) => { setCloseTime(e.target.value); setHoursError(null); }}
                placeholder="e.g. 11:30 PM"
                aria-invalid={hoursError?.field === 'close' || hoursError?.field === 'both' || undefined}
                aria-describedby={hoursError ? 'branch-hours-error' : undefined}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              />
            </div>
          </div>
          {hoursError && (
            <p id="branch-hours-error" role="alert" className="rounded-xl border border-rose-800/60 bg-rose-950/30 p-3 text-xs font-bold text-rose-200">
              {hoursError.message}
            </p>
          )}

          {/* Contact Details & Address */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                Branch Display Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">City</label>
              <input
                type="text"
                required
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
              Full Outlet Address
            </label>
            <textarea
              rows={2}
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                Contact Phone
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                Petpooja POS Store ID
              </label>
              <input
                type="text"
                value={petpoojaStoreId}
                disabled={!canReadSecrets || secretsReadFailed}
                onChange={(e) => setPetpoojaStoreId(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent disabled:opacity-60"
              />
              <p className="text-[10px] text-zinc-500 mt-1">
                {!canReadSecrets
                  ? 'Brand admins only — your role cannot read or write the POS link.'
                  : secretsReadFailed
                    ? 'Could not load the POS Store ID right now. Saving other fields will keep the existing POS link unchanged.'
                    : 'Saved to the brand-only branch_secrets record, not the outlet directory.'}
              </p>
            </div>
          </div>

          {/* Footer */}
          <div className="pt-4 flex items-center justify-end space-x-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-surface-hover text-zinc-300 hover:text-white disabled:opacity-50"
             aria-label="Close">
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || submitting}
              aria-busy={loading || submitting}
              className="px-5 py-2 text-xs font-semibold rounded-xl bg-accent hover:bg-accent-hover text-white disabled:opacity-50 flex items-center space-x-1.5 shadow-md"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{loading || submitting ? 'Broadcasting...' : 'Save & Sync to Delivery App'}</span>
            </button>
          </div>
          </fieldset>
        </form>
      </div>
    </div>
  );
};
