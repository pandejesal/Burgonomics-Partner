import React, { useState, useEffect } from 'react';
import { X, CheckCircle2, User } from 'lucide-react';
import { useBranches } from '@/hooks/useBranches';
import type { TeamUser } from '@/hooks/useUsers';
import type { UserRole } from '@/types';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';

interface EditUserModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: TeamUser | null;
  onSave: (userId: string, updates: Partial<TeamUser>) => Promise<void>;
  loading?: boolean;
}

/**
 * The roles POST /auth/assignRole accepts (backend
 * functions/src/core/validation.ts → assignRoleSchema). Brand-level roles are
 * provisioned outside this console, so they can neither be assigned here nor
 * edited through the claims route (PAR-02b).
 */
export const ASSIGNABLE_USER_ROLES: UserRole[] = [
  'branch_staff',
  'branch_owner',
  'regional_manager',
  'support',
];

const ROLE_LABELS: Record<UserRole, string> = {
  branch_staff: 'Kitchen Staff (KDS Operator)',
  branch_owner: 'Branch Owner / Store GM',
  regional_manager: 'Regional City Manager',
  support: 'Support Specialist',
  developer: 'Developer / Lead Engineer',
  brand_owner: 'Brand Executive (CEO)',
  customer: 'Customer',
};

export function isBrandLevelRole(role: UserRole): boolean {
  return role === 'brand_owner' || role === 'developer';
}

export interface UserEditFormData {
  name: string;
  phone: string;
  role: UserRole;
  branchIds: string[];
  cityIds: string[];
}

/**
 * Builds the update payload for the edit modal. A brand-level target (current
 * role) and a brand-level request are both stripped to non-privileged profile
 * fields: the claims route rejects those roles, and a direct role write is
 * exactly the defect PAR-02 removed.
 */
export function buildUserEditUpdates(
  target: Pick<TeamUser, 'role'>,
  formData: UserEditFormData
): Partial<TeamUser> {
  const profile = { name: formData.name, phone: formData.phone };
  if (isBrandLevelRole(target.role) || isBrandLevelRole(formData.role)) {
    return profile;
  }
  return {
    ...profile,
    role: formData.role,
    branchIds: formData.branchIds,
    cityIds: formData.cityIds,
  };
}

export const EditUserModal: React.FC<EditUserModalProps> = ({
  isOpen,
  onClose,
  user,
  onSave,
  loading = false,
}) => {
  const {
    branches,
    isError: branchesError,
    error: branchesErrorValue,
    refetch: refetchBranches,
    isFetching: branchesFetching,
  } = useBranches();
  const [formData, setFormData] = useState({
    name: '',
    phone: '',
    role: 'branch_staff' as UserRole,
    branchIds: [] as string[],
    cityIds: [] as string[],
  });

  useEffect(() => {
    if (user) {
      setFormData({
        name: user.name || '',
        phone: user.phone || '',
        role: user.role,
        branchIds: user.branchIds || [],
        cityIds: user.cityIds || [],
      });
    }
  }, [user, isOpen]);

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: isOpen && !!user,
    onEscape: onClose,
  });
  const [validationError, setValidationError] = useState<string | null>(null);

  if (!isOpen || !user) return null;

  const isBranchScopedTarget = (role: UserRole) =>
    role === 'branch_staff' || role === 'branch_owner';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    if (!formData.name.trim()) return;

    // A branch-scoped member with NO outlet would send `branchIds: []`, which the
    // server treats as an explicit scope CLEAR (revoking their outlet access and
    // tokens) - it is not an empty selection. Refuse it here with readable copy.
    if (isBranchScopedTarget(formData.role) && formData.branchIds.length === 0) {
      setValidationError(
        'Assign at least one store outlet - saving with none clears the member\'s outlet access.',
      );
      return;
    }
    if (isBranchScopedTarget(formData.role) && branchesError) {
      setValidationError(
        'The outlet list could not be read, so the current outlets cannot be confirmed. Retry the outlet read before saving.',
      );
      return;
    }

    await onSave(user.id, buildUserEditUpdates(user, formData));
    onClose();
  };

  const roleLocked = isBrandLevelRole(user.role);
  const availableCities = [...new Set([...branches.map((b) => b.city), ...formData.cityIds])];

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm select-none">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-staff-title"
        className="bg-surface border border-border rounded-2xl w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto shadow-2xl text-white outline-none"
      >
        {/* Header */}
        <div className="p-6 border-b border-border flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-surface-hover text-accent-light border border-border">
              <User className="w-5 h-5" />
            </div>
            <div>
              <h2 id="edit-staff-title" className="text-base font-bold text-white">Edit Team Member</h2>
              <p className="text-xs text-zinc-400">{user.email}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="min-h-11 min-w-11 inline-flex items-center justify-center p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-surface-hover cursor-pointer"
           aria-label="Close" type="button">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label htmlFor="edit-staff-name" className="block text-xs font-semibold text-zinc-300 mb-1">
              Full Name <span className="text-accent-light">*</span>
            </label>
            <input
              id="edit-staff-name"
              type="text"
              required
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className="w-full min-h-11 px-3.5 py-2.5 text-base sm:text-xs bg-bg border border-border rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
            />
          </div>

          <div>
            <label htmlFor="edit-staff-phone" className="block text-xs font-semibold text-zinc-300 mb-1">
              Mobile Number
            </label>
            <input
              id="edit-staff-phone"
              type="tel"
              value={formData.phone}
              onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
              className="w-full min-h-11 px-3.5 py-2.5 text-base sm:text-xs bg-bg border border-border rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
            />
          </div>

          <div>
            <label htmlFor="edit-staff-role" className="block text-xs font-semibold text-zinc-300 mb-1">
              Role Permission Tier
            </label>
            {roleLocked ? (
              <>
                <div className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-zinc-300">
                  {ROLE_LABELS[user.role]}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500">
                  This brand-level role cannot be changed from the partner console — the
                  role API only assigns Kitchen Staff, Branch Owner, Regional Manager and
                  Support. Name and phone can still be updated.
                </p>
              </>
            ) : (
              <select
                id="edit-staff-role"
                value={formData.role}
                onChange={(e) => setFormData({ ...formData, role: e.target.value as UserRole })}
                className="w-full min-h-11 px-3.5 py-2.5 text-base sm:text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              >
                {ASSIGNABLE_USER_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Branch Mapping. A branch owner may hold SEVERAL outlets: the old
              single select bound `branchIds[0]` and replaced the whole array
              with `[value]` on change, silently dropping the other outlets (and
              the server then revoked their tokens). Every checked outlet is
              kept; entries not present in this branch list are preserved too. */}
          {(formData.role === 'branch_staff' || formData.role === 'branch_owner') && (
            <fieldset id="edit-staff-outlets">
              <legend className="block text-xs font-semibold text-zinc-300 mb-1">
                Assigned Store Outlets
              </legend>
              <div className="grid grid-cols-1 gap-1 p-3 bg-bg rounded-xl border border-border text-xs">
                {branchesError ? (
                  <div role="alert" className="space-y-2 rounded-xl border border-rose-800/60 bg-rose-950/40 p-3">
                    <p className="text-[11px] text-rose-200/80">
                      The outlet read failed, so this is not an empty outlet list and
                      the current outlets cannot be edited. Retry before saving.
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
                      {branchesFetching ? 'Retrying.' : 'Retry'}
                    </button>
                  </div>
                ) : (
                  <>
                    {branches.map((b) => {
                      const checked = formData.branchIds.includes(b.id);
                      return (
                        <label
                          key={b.id}
                          className="flex min-h-11 items-center gap-2 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...new Set([...formData.branchIds, b.id])]
                                : formData.branchIds.filter((id) => id !== b.id);
                              setFormData({ ...formData, branchIds: next });
                            }}
                            className="accent-[#D95D0F]"
                          />
                          <span>
                            {b.name} ({b.city})
                          </span>
                        </label>
                      );
                    })}
                    {branches.length === 0 && (
                      <p className="text-[11px] text-zinc-500">
                        No outlets were returned for this brand.
                      </p>
                    )}
                  </>
                )}
              </div>
            </fieldset>
          )}

          {/* City Mapping */}
          {formData.role === 'regional_manager' && (
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">
                Supervised Metro Cities
              </label>
              <div className="grid grid-cols-2 gap-2 p-3 bg-bg rounded-xl border border-border text-xs">
                {/* Cities come from the REAL outlet list (plus the member's own
                    current cities, so nothing already granted disappears), not a
                    hardcoded metro list that could invent or omit a city. */}
                {availableCities.map((city) => {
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
                        className="accent-[#D95D0F]"
                      />
                      <span>{city}</span>
                    </label>
                  );
                })}
                {availableCities.length === 0 && (
                  <p className="text-[11px] text-zinc-500">
                    No cities were returned for this brand.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Footer */}
          {validationError && (
            <div
              id="edit-user-validation"
              role="alert"
              className="rounded-xl border border-rose-800/60 bg-rose-950/40 p-3 text-[11px] text-rose-100"
            >
              {validationError}
            </div>
          )}
          <div className="pt-3 flex items-center justify-end space-x-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 px-4 py-2 text-xs font-semibold rounded-xl bg-surface-hover text-zinc-300 hover:text-white cursor-pointer"
             aria-label="Close">
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="min-h-11 px-5 py-2 text-xs font-bold rounded-xl bg-accent hover:bg-accent-hover text-white disabled:opacity-50 flex items-center space-x-1.5 shadow-md cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{loading ? 'Saving...' : 'Save Changes'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default EditUserModal;
