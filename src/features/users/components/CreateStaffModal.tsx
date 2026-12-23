import React, { useEffect, useState } from 'react';
import {
  X,
  UserPlus,
  CheckCircle2,
} from 'lucide-react';
import { useBranches } from '@/hooks/useBranches';
import { normalizeStaffPhone } from '@/features/users/phoneNormalization';
import type { UserRole } from '@/types';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';

const STAFF_FORM_ERROR_ID = 'staff-form-error';

/** Brand-level roles: the grants the server ceiling-gates to a Brand Owner. */
export const BRAND_LEVEL_ROLES: readonly UserRole[] = ['brand_owner', 'developer'];

export function isBrandLevelRole(role: UserRole): boolean {
  return BRAND_LEVEL_ROLES.includes(role);
}

/**
 * Only the TOP tier may grant a brand-level role (mirrors the server's
 * `assertBrandTierCeiling`). A developer session gets a readable refusal here
 * instead of a raw 403 after filling the whole form.
 */
export function canGrantBrandLevelRole(callerRole: UserRole | null | undefined): boolean {
  return callerRole === 'brand_owner';
}

/**
 * A fresh invite form. This modal is rendered permanently by the Users page and
 * only hides itself when closed, so component state SURVIVED a close/reopen:
 * reopening to invite a cashier kept the previous invite's role, outlet, phone
 * and name, and submitting a brand-level role with an old phone minted the
 * wrong kind of admin. Every close returns the form to these defaults.
 */
function emptyStaffForm() {
  return {
    name: '',
    email: '',
    phone: '',
    role: 'branch_staff' as UserRole,
    branchIds: [] as string[],
    cityIds: [] as string[],
    // No PIN is collected: the strict invite schema 400s it and there is no
    // PIN set/verify route, so PIN state stays server-owned and unproven here.
  };
}

interface CreateStaffModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInvite: (userData: {
    name: string;
    email: string;
    phone: string;
    role: UserRole;
    branchIds: string[];
    cityIds: string[];
  }) => Promise<void>;
  loading?: boolean;
  /**
   * The signed-in operator's role. Brand-level grants (brand_owner/developer)
   * are ceiling-gated server-side (`assertBrandTierCeiling`): only a Brand Owner
   * may grant one. Offering them to a developer session produced a raw 403 the
   * operator could not understand, so the options are filtered by tier here too.
   */
  callerRole?: UserRole | null;
}

export function CreateStaffModal({
  isOpen,
  onClose,
  onInvite,
  loading = false,
  callerRole = null,
}: CreateStaffModalProps) {
  const {
    branches,
    isError: branchesError,
    error: branchesErrorValue,
    refetch: refetchBranches,
    isFetching: branchesFetching,
  } = useBranches();
  const [formData, setFormData] = useState(emptyStaffForm);
  const [validationError, setValidationError] = useState<string | null>(null);
  // Reset on CLOSE (not on open) so a rejected submit keeps its corrections
  // while the dialog stays open, and the next open always starts clean.
  useEffect(() => {
    if (isOpen) return;
    setFormData(emptyStaffForm());
    setValidationError(null);
  }, [isOpen]);
  // Focus trap + Escape-close + focus restore (hook before the early
  // return so hook order is stable across open/close).
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: isOpen,
    onEscape: onClose,
  });

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (!formData.name.trim() || !formData.email.trim()) {
      setValidationError('Please provide both staff member name and email address.');
      return;
    }

    // Ceiling: a brand-level role may only be granted by a Brand Owner. This is
    // enforced server-side too; refusing here produces readable copy instead of
    // a raw 403 after the operator filled the whole form.
    const isBrandLevelTarget = isBrandLevelRole(formData.role);
    if (isBrandLevelTarget && !canGrantBrandLevelRole(callerRole)) {
      setValidationError(
        'Only a Brand Owner can grant a brand-level role. Choose a branch, regional or support role.',
      );
      return;
    }

    const isBranchRole =
      formData.role === 'branch_staff' || formData.role === 'branch_owner';
    if (isBranchRole && branchesError) {
      setValidationError(
        'The outlet list could not be loaded, so no outlet can be assigned. Retry the outlet read and try again.',
      );
      return;
    }
    if (isBranchRole && (!formData.branchIds || formData.branchIds.length === 0)) {
      setValidationError('Please select an assigned store outlet for this staff member.');
      return;
    }

    // The server requires E.164 (functions/src/modules/auth/staffInvite.ts).
    // Catch a bad number here so the operator sees what to fix, instead of a
    // 400 from a schema they cannot see. A blank phone stays optional.
    const normalized = normalizeStaffPhone(formData.phone);
    if (formData.phone.trim() && !normalized.ok) {
      setValidationError(normalized.message);
      return;
    }

    try {
      await onInvite({
        ...formData,
        // Never send a branch/city binding to a role that does not use it; the
        // old form leaked the hidden defaults into every invite.
        branchIds: isBranchRole ? formData.branchIds : [],
        cityIds: formData.role === 'regional_manager' ? formData.cityIds : [],
        phone: normalized.ok ? normalized.phone : '',
      });
    } catch {
      // The invite failed and UsersPage already toasted the reason (verbatim
      // for a typed refusal). Stay open for correction — and settle the
      // rejection here instead of leaking it past the submit handler.
      return;
    }
    onClose();
  };

  const getRoleDescription = (role: UserRole) => {
    switch (role) {
      case 'brand_owner':
        return 'Brand Executive: Full network oversight of all 16+ branches, franchise settlement statements, and staff RBAC.';
      case 'regional_manager':
        return 'Regional Manager: Supervise franchise store operations across assigned metro regions.';
      case 'branch_owner':
        return 'Branch Owner / GM: Manage assigned store orders, rider dispatch, inventory 86 stock, and local tickets.';
      case 'branch_staff':
        return 'Kitchen Staff: Locked to assigned branch; operates live KDS bump screen, cashier POS, and order prep.';
      case 'support':
        return 'Support Specialist: Resolves customer support tickets and manages Razorpay Route customer refunds.';
      case 'developer':
        return 'Developer: Lead engineering team; access to P0 error snapshots, simulator, and API logs.';
      default:
        return 'Team Member';
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm select-none">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-staff-title"
        className="bg-[#112415] border border-[#1E3A24] rounded-3xl w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto shadow-2xl text-white outline-none"
      >
        {/* Header */}
        <div className="p-6 border-b border-[#1E3A24] flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-2xl bg-[#0E4825] text-[#4ADE80] border border-[#4ADE80]/30">
              <UserPlus className="w-5 h-5" />
            </div>
            <div>
              <h2 id="create-staff-title" className="text-base font-bold text-white">Onboard Staff Member</h2>
              <p className="text-xs text-zinc-400">
                Grant role-based credentials and branch binding (no POS PIN exchange is enabled yet)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 min-w-11 inline-flex items-center justify-center p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-[#0A0A0A] cursor-pointer"
           aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {validationError && (
            <div id={STAFF_FORM_ERROR_ID} role="alert" className="p-3 rounded-xl bg-rose-950/60 border border-rose-800/60 text-rose-300 text-xs">
              {validationError}
            </div>
          )}

          <div>
            <label htmlFor="staff-name" className="block text-xs font-semibold text-zinc-300 mb-1">
              Full Name <span className="text-[#4ADE80]">*</span>
            </label>
            <input
              id="staff-name"
              type="text"
              required
              aria-invalid={validationError ? true : undefined}
              aria-describedby={validationError ? STAFF_FORM_ERROR_ID : undefined}
              placeholder="e.g. Ramesh Patel"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className="w-full min-h-11 px-3.5 py-2.5 text-base sm:text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="staff-email" className="block text-xs font-semibold text-zinc-300 mb-1">
                Email Address <span className="text-[#4ADE80]">*</span>
              </label>
              <input
                id="staff-email"
                type="email"
                required
                aria-invalid={validationError ? true : undefined}
                aria-describedby={validationError ? STAFF_FORM_ERROR_ID : undefined}
                placeholder="staff@burgonomics.in"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                className="w-full min-h-11 px-3.5 py-2.5 text-base sm:text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
              />
            </div>

            <div>
              <label htmlFor="staff-phone" className="block text-xs font-semibold text-zinc-300 mb-1">
                Mobile Number
              </label>
              <input
                id="staff-phone"
                type="tel"
                placeholder="98765 43210"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                aria-invalid={validationError ? true : undefined}
                aria-describedby={validationError ? `${STAFF_FORM_ERROR_ID} staff-phone-hint` : 'staff-phone-hint'}
                className="w-full min-h-11 px-3.5 py-2.5 text-base sm:text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
              />
              {/* The server wants E.164; the field takes a plain Indian mobile
                  and the submit normalizes it to +91. */}
              <p id="staff-phone-hint" className="mt-1 text-[10px] text-zinc-500">
                Indian mobile — sent as +91. Optional.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="staff-role" className="block text-xs font-semibold text-zinc-300 mb-1">
                Assigned Role Tier <span className="text-[#4ADE80]">*</span>
              </label>
              <select
                id="staff-role"
                value={formData.role}
                onChange={(e) => setFormData({ ...formData, role: e.target.value as UserRole })}
                className="w-full min-h-11 px-3.5 py-2.5 text-base sm:text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white focus:outline-none focus:border-[#4ADE80]"
              >
                <option value="branch_staff">Kitchen Staff (KDS Operator)</option>
                <option value="branch_owner">Branch Owner / Store GM</option>
                <option value="regional_manager">Regional City Manager</option>
                <option value="support">Support Specialist</option>
                {canGrantBrandLevelRole(callerRole) && (
                  <>
                    <option value="developer">Developer / Lead Engineer</option>
                    <option value="brand_owner">Brand Executive (CEO)</option>
                  </>
                )}
              </select>
            </div>

            {/* Readiness-6: no PIN collected here — staff set their own
              POS PIN at first sign-in via the server-side flow. */}
            <div className="rounded-xl border border-[#1E3A24] bg-[#0A0A0A] p-3 text-[11px] text-zinc-400">
              No POS PIN is collected at invite time, and no PIN exchange is
              enabled yet: the new staff member signs in with the one-time
              credential link the brand hands over.
            </div>
          </div>

          {/* Role Capability Callout */}
          <div className="p-3 bg-[#0A0A0A] rounded-xl border border-[#1E3A24] text-xs text-zinc-300">
            {getRoleDescription(formData.role)}
          </div>

          {/* Branch Binding */}
          {(formData.role === 'branch_staff' || formData.role === 'branch_owner') && (
            <div>
              <label htmlFor="staff-outlet" className="block text-xs font-semibold text-zinc-300 mb-1">
                Assigned Store Outlet <span className="text-[#4ADE80]">*</span>
              </label>
              {branchesError ? (
                <div role="alert" className="space-y-2 rounded-xl border border-rose-800/60 bg-rose-950/40 p-3">
                  <select
                    disabled
                    aria-label="Assigned store outlet unavailable"
                    value=""
                    className="min-h-11 w-full px-3.5 py-2.5 text-xs bg-[#0A0A0A] border border-rose-800/60 rounded-xl text-rose-200 opacity-70 cursor-not-allowed focus:outline-none"
                  >
                    <option value="">Outlets unavailable…</option>
                  </select>
                  <p className="text-[11px] text-rose-200/80">
                    The outlet read failed, so this is not an empty outlet list and no
                    outlet can be assigned.
                  </p>
                  <p className="text-[10px] font-mono text-rose-300/70 break-words">
                    {branchesErrorValue instanceof Error
                      ? branchesErrorValue.message
                      : String(branchesErrorValue ?? 'The outlet list could not be read.')}
                  </p>
                  <button
                    type="button"
                    onClick={() => void refetchBranches()}
                    disabled={branchesFetching}
                    className="min-h-11 px-3 py-1.5 rounded-lg bg-rose-900/50 hover:bg-rose-900 border border-rose-700 text-rose-100 font-bold text-xs disabled:opacity-50 disabled:cursor-wait cursor-pointer"
                  >
                    {branchesFetching ? 'Retrying…' : 'Retry'}
                  </button>
                </div>
              ) : (
                <select
                  id="staff-outlet"
                  aria-invalid={validationError ? true : undefined}
                  aria-describedby={validationError ? STAFF_FORM_ERROR_ID : undefined}
                  value={formData.branchIds[0] || ''}
                  onChange={(e) => {
                    const branch = branches.find((b) => b.id === e.target.value);
                    setFormData({
                      ...formData,
                      branchIds: e.target.value ? [e.target.value] : [],
                      // Derive the city from the chosen outlet. The old form sent
                      // a hardcoded 'Surat' with every invite.
                      cityIds: branch?.city ? [branch.city] : [],
                    });
                  }}
                  className="min-h-11 w-full px-3.5 py-2.5 text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white focus:outline-none focus:border-[#4ADE80]"
                >
                  <option value="">Select outlet…</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.city})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {/* City Assignment (if regional manager) */}
          {formData.role === 'regional_manager' && (
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">
                Supervised Metro Cities
              </label>
              <div className="grid grid-cols-2 gap-2 p-3 bg-[#0A0A0A] rounded-xl border border-[#1E3A24] text-xs">
                {['Surat', 'Ahmedabad', 'Vadodara', 'Mumbai', 'Pune', 'Rajkot'].map((city) => {
                  const isChecked = formData.cityIds.includes(city);
                  return (
                    <label key={city} className="flex min-h-11 items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setFormData({ ...formData, cityIds: [...formData.cityIds, city] });
                          } else {
                            setFormData({
                              ...formData,
                              cityIds: formData.cityIds.filter((c) => c !== city),
                            });
                          }
                        }}
                        className="accent-accent w-5 h-5 shrink-0"
                      />
                      <span>{city}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="pt-3 flex items-center justify-end space-x-3 border-t border-[#1E3A24]">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 px-4 py-2 text-xs font-semibold rounded-xl bg-[#0A0A0A] text-zinc-300 hover:text-white border border-[#1E3A24] cursor-pointer"
             aria-label="Close">
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="min-h-11 px-5 py-2 text-xs font-bold rounded-xl bg-[#0E4825] hover:bg-[#155e32] text-white disabled:opacity-50 flex items-center space-x-1.5 shadow-md border border-[#4ADE80]/30 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4 text-[#4ADE80]" />
              <span>{loading ? 'Onboarding...' : 'Complete Onboarding'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default CreateStaffModal;
