import React, { useState, useEffect } from 'react';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';
import {
  X,
  Store,
  CheckCircle2,
  Cpu,
} from 'lucide-react';
import type { CreateBranchInput } from '@/hooks/useBranches';
import { GeofenceRadiusSlider } from './GeofenceRadiusSlider';

interface BranchConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (branchData: CreateBranchInput) => Promise<void>;
  initialData?: Partial<CreateBranchInput> | null;
  loading?: boolean;
}

/**
 * A brand-new outlet starts EMPTY. Anything else (a stock banner photo, a Surat
 * geofence, a placeholder launch month) is a fabricated record: an untouched
 * save would write a fake pin that every delivery-quote path believes. Honest
 * defaults force the operator to supply the real values, and the submit gate
 * below refuses the save until the coordinates actually exist.
 */
export function createEmptyBranchDraft(): CreateBranchInput {
  return {
    name: '',
    city: '',
    address: '',
    phone: '',
    // Born coming_soon. Choosing Active is an explicit launch request and
    // requires a linked storefront; the old default launched (and then
    // self-deleted) every new branch on create.
    status: 'coming_soon',
    expectedLaunchDate: '',
    bannerImage: '',
    petpoojaStoreId: '',
    deliveryRadiusKm: 7,
    prepTimeMinutes: 20,
    operatingHours: { open: '11:00 AM', close: '11:30 PM' },
    coordinates: undefined,
    allowComingSoonSubscribers: true,
  };
}

/** Overlay `initialData` (edit mode) onto a draft, keeping the draft where data is absent. */
export function mergeBranchDraft(
  base: CreateBranchInput,
  overrides?: Partial<CreateBranchInput> | null,
): CreateBranchInput {
  if (!overrides) return { ...base };
  return {
    ...base,
    ...overrides,
    name: overrides.name || base.name,
    city: overrides.city || base.city,
    address: overrides.address || base.address,
    phone: overrides.phone || base.phone,
    status: overrides.status || base.status,
    deliveryRadiusKm: overrides.deliveryRadiusKm ?? base.deliveryRadiusKm,
    petpoojaStoreId: overrides.petpoojaStoreId || base.petpoojaStoreId,
    operatingHours: overrides.operatingHours || base.operatingHours,
    coordinates: overrides.coordinates ?? base.coordinates,
    bannerImage: overrides.bannerImage ?? base.bannerImage,
    expectedLaunchDate: overrides.expectedLaunchDate ?? base.expectedLaunchDate,
  };
}

/**
 * Submit gate. Returns the operator-facing error, or `null` when the draft may
 * be saved. A missing geofence pin is a hard stop: there is no default location
 * a real outlet could safely inherit.
 */
export function validateBranchDraft(draft: CreateBranchInput): string | null {
  if (!draft.name?.trim()) {
    return 'Please provide the store branch name.';
  }

  if (!draft.city?.trim()) {
    return 'Please select the metro city for this outlet.';
  }

  if (!draft.address?.trim()) {
    return 'Please provide the physical outlet address.';
  }

  const coordinates = draft.coordinates;
  if (
    !coordinates ||
    !Number.isFinite(coordinates.lat) ||
    !Number.isFinite(coordinates.lng)
  ) {
    return 'Outlet coordinates are required — set the delivery geofence location before saving. No default location is used.';
  }

  // Free-text hours used to accept "abc" or open == close; the customer app
  // then fail-closes the outlet and nobody can order. Validate here.
  const toMinutes = (value: string | undefined): number | null => {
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
  };
  const openMinutes = toMinutes(draft.operatingHours?.open);
  const closeMinutes = toMinutes(draft.operatingHours?.close);
  if (openMinutes === null || closeMinutes === null) {
    return 'Opening and closing times must be valid times, e.g. 11:00 AM and 11:30 PM.';
  }
  if (openMinutes === closeMinutes) {
    return 'Opening and closing times must differ.';
  }

  if (
    draft.deliveryRadiusKm !== undefined &&
    (draft.deliveryRadiusKm < 1 || draft.deliveryRadiusKm > 20)
  ) {
    return 'Delivery geofence radius must be between 1.0 km and 20.0 km.';
  }

  return null;
}

export function BranchConfigModal({
  isOpen,
  onClose,
  onSubmit,
  initialData,
  loading = false,
}: BranchConfigModalProps) {
  // Lazy init already carries edit-mode data, so the first paint is never an
  // empty form that a fast save could submit as a new outlet.
  const [formData, setFormData] = useState<CreateBranchInput>(() =>
    mergeBranchDraft(createEmptyBranchDraft(), initialData),
  );

  const [validationError, setValidationError] = useState<string | null>(null);

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: isOpen,
    onEscape: onClose,
  });

  useEffect(() => {
    if (!isOpen) return;
    // Every open starts from a clean draft; edit mode overlays its record.
    setFormData(mergeBranchDraft(createEmptyBranchDraft(), initialData));
  }, [initialData, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const error = validateBranchDraft(formData);
    if (error) {
      setValidationError(error);
      return;
    }

    // A refused save (e.g. the Petpooja store ID is already linked to
    // another branch) stays in the modal with the reason inline, so the
    // operator can correct the ID instead of reopening a blanked form.
    try {
      await onSubmit(formData);
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : 'Could not save this outlet — nothing was written. Please try again.',
      );
      return;
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm select-none">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="branch-config-title"
        tabIndex={-1}
        className="bg-[#112415] border border-[#1E3A24] rounded-3xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl text-white"
      >
        {/* Header */}
        <div className="p-6 border-b border-[#1E3A24] flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-2xl bg-[#0E4825] text-[#4ADE80] border border-[#4ADE80]/30">
              <Store className="w-5 h-5" />
            </div>
            <div>
              <h2 id="branch-config-title" className="text-base font-bold text-white">
                {initialData ? 'Configure Store Outlet' : 'Onboard New Store Outlet'}
              </h2>
              <p className="text-xs text-zinc-400">
                Manage delivery geofencing, Petpooja POS bridge & month-end branch settlements
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-[#0A0A0A] cursor-pointer"
           aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {validationError && (
            <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-800/60 text-rose-300 text-xs">
              {validationError}
            </div>
          )}

          {/* Status Mode Toggle */}
          <div className="p-3 bg-[#0A0A0A] rounded-xl border border-[#1E3A24] flex items-center justify-between">
            <span className="text-xs font-bold text-zinc-300">Outlet Operating Status</span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setFormData({ ...formData, status: 'active' })}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  formData.status === 'active'
                    ? 'bg-[#0E4825] text-white border border-[#4ADE80]/40'
                    : 'bg-[#112415] text-zinc-400 border border-[#1E3A24]'
                }`}
              >
                ● Active (Live POS)
              </button>
              <button
                type="button"
                onClick={() => setFormData({ ...formData, status: 'coming_soon' })}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  formData.status === 'coming_soon'
                    ? 'bg-amber-950 text-amber-300 border border-amber-800'
                    : 'bg-[#112415] text-zinc-400 border border-[#1E3A24]'
                }`}
              >
                Coming Soon
              </button>
            </div>
          </div>

          {/* Basic Info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">
                Store Name <span className="text-[#4ADE80]">*</span>
              </label>
              <input
                type="text"
                aria-label="Store name"
                required
                placeholder="e.g. Burgonomics Surat Adajan"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="min-h-11 w-full px-3.5 py-2.5 text-base sm:text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">
                Metro City <span className="text-[#4ADE80]">*</span>
              </label>
              <select
                aria-label="Metro city"
                required
                value={formData.city}
                onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                className="min-h-11 w-full px-3.5 py-2.5 text-base sm:text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white focus:outline-none focus:border-[#4ADE80]"
              >
                <option value="" disabled>
                  Select metro city…
                </option>
                {['Surat', 'Ahmedabad', 'Vadodara', 'Mumbai', 'Pune', 'Rajkot'].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1">
              Physical Outlet Address <span className="text-[#4ADE80]">*</span>
            </label>
            <input
              type="text"
              aria-label="Physical outlet address"
              required
              placeholder="Shop 4, Prime Arcade, Anand Mahal Rd, Adajan"
              value={formData.address}
              onChange={(e) => setFormData({ ...formData, address: e.target.value })}
              className="min-h-11 w-full px-3.5 py-2.5 text-base sm:text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">Store Phone</label>
              <input
                type="tel"
                aria-label="Store phone"
                placeholder="+91 98765 43210"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                className="min-h-11 w-full px-3.5 py-2.5 text-base sm:text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">Opening Time</label>
              <input
                type="text"
                aria-label="Opening time"
                placeholder="11:00 AM"
                value={formData.operatingHours?.open || '11:00 AM'}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    operatingHours: {
                      open: e.target.value,
                      close: formData.operatingHours?.close || '11:30 PM',
                    },
                  })
                }
                className="min-h-11 w-full px-3.5 py-2.5 text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">Closing Time</label>
              <input
                type="text"
                aria-label="Closing time"
                placeholder="11:30 PM"
                value={formData.operatingHours?.close || '11:30 PM'}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    operatingHours: {
                      open: formData.operatingHours?.open || '11:00 AM',
                      close: e.target.value,
                    },
                  })
                }
                className="min-h-11 w-full px-3.5 py-2.5 text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
              />
            </div>
          </div>

          {/* Outlet coordinates — required before the geofence can exist. */}
          <div className="p-4 bg-[#0A0A0A] border border-[#1E3A24] rounded-2xl space-y-2">
            <div>
              <h4 className="text-xs font-bold text-white">Outlet location</h4>
              <p className="text-[10px] text-zinc-400">
                Delivery distance is measured from these coordinates. In Google Maps, right-click the
                outlet and copy the two numbers.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[10px] font-semibold text-zinc-300">
                Latitude
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.000001"
                  min={-90}
                  max={90}
                  value={formData.coordinates?.lat ?? ''}
                  onChange={(e) => {
                    const lat = e.target.value === '' ? undefined : Number(e.target.value);
                    setFormData({
                      ...formData,
                      coordinates: {
                        lat: lat as number,
                        lng: formData.coordinates?.lng as number,
                      },
                    });
                  }}
                  className="mt-1 min-h-11 w-full px-3 py-2 text-xs bg-[#112415] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-600 focus:outline-none focus:border-[#4ADE80]"
                  placeholder="23.0225"
                />
              </label>
              <label className="block text-[10px] font-semibold text-zinc-300">
                Longitude
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.000001"
                  min={-180}
                  max={180}
                  value={formData.coordinates?.lng ?? ''}
                  onChange={(e) => {
                    const lng = e.target.value === '' ? undefined : Number(e.target.value);
                    setFormData({
                      ...formData,
                      coordinates: {
                        lat: formData.coordinates?.lat as number,
                        lng: lng as number,
                      },
                    });
                  }}
                  className="mt-1 min-h-11 w-full px-3 py-2 text-xs bg-[#112415] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-600 focus:outline-none focus:border-[#4ADE80]"
                  placeholder="72.5714"
                />
              </label>
            </div>
          </div>

          {/* Interactive Geofence Slider */}
          <GeofenceRadiusSlider
            radiusKm={formData.deliveryRadiusKm || 7}
            onChange={(radiusKm) => setFormData({ ...formData, deliveryRadiusKm: radiusKm })}
            coordinates={formData.coordinates}
          />

          {/* Franchise terms: there is no flat monthly fee to set. Online money
              is collected centrally and each month-end statement deducts the
              commission, its GST and the courier fee (see Settlements). */}

          {/* Petpooja RestID POS Bridge */}
          <div className="p-4 bg-[#0A0A0A] border border-[#1E3A24] rounded-2xl space-y-2">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-[#0E4825] text-[#4ADE80] border border-[#4ADE80]/30">
                <Cpu className="w-4 h-4" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-white">Petpooja POS Terminal Bridge</h4>
                <p className="text-[10px] text-zinc-400">
                  Maps orders from customer app & partner console to physical thermal KOT printer.
                  Stored in the brand-only branch_secrets record, not on the outlet directory.
                </p>
              </div>
            </div>
            <input
              type="text"
              placeholder="PP_SURAT_01"
              value={formData.petpoojaStoreId || ''}
              onChange={(e) => setFormData({ ...formData, petpoojaStoreId: e.target.value })}
              className="min-h-11 w-full px-3 py-2 text-xs bg-[#112415] border border-[#1E3A24] rounded-xl text-white font-mono placeholder-zinc-600 focus:outline-none focus:border-[#4ADE80]"
            />
            <p className="text-[10px] text-zinc-400">
              One Petpooja store ID can be linked to only one branch — saving is refused if it
              is already linked elsewhere.
            </p>
          </div>

          {/* Footer */}
          <div className="pt-3 flex items-center justify-end space-x-3 border-t border-[#1E3A24]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-[#0A0A0A] text-zinc-300 hover:text-white border border-[#1E3A24] cursor-pointer"
             aria-label="Close">
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2 text-xs font-bold rounded-xl bg-[#0E4825] hover:bg-[#155e32] text-white disabled:opacity-50 flex items-center space-x-1.5 shadow-md border border-[#4ADE80]/30 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4 text-[#4ADE80]" />
              <span>{loading ? 'Saving...' : 'Save Outlet Configuration'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default BranchConfigModal;
