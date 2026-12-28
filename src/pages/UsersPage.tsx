import React, { useState } from 'react';
import { toast } from 'sonner';
import {
  useUsers,
  isPartialProfileUpdateError,
  type PartialProfileUpdateError,
  type TeamUser,
} from '@/hooks/useUsers';
import { useBranches } from '@/hooks/useBranches';
import { useAuthStore } from '@/stores/authStore';
import { CreateStaffModal } from '@/features/users/components/CreateStaffModal';
import {
  copyInviteLinkToClipboard,
  extractPasswordResetLink,
  isNewlyCreatedInvite,
  isEmailUnverifiedRefusal,
} from '@/features/users/inviteLink';
import { EditUserModal } from '@/components/users/EditUserModal';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';
import { StaffMemberTable } from '@/features/users/components/StaffMemberTable';
import {
  UserPlus,
  Users,
  CheckCircle2,
  ChefHat,
  Cpu,
  Search,
  AlertTriangle,
} from 'lucide-react';

export function UsersPage() {
  const { user: currentUser } = useAuthStore();
  // E3 (session 20261129): the server accepts every staff mutation
  // (`/staff/invite`, `/auth/assignRole`, `/auth/revokeRole`,
  // `/auth/suspendStaff`) only from a brand owner or developer. `support` and
  // `regional_manager` may read this page, so they get the roster without
  // controls that would answer 403.
  const canManageStaff =
    currentUser?.role === 'brand_owner' || currentUser?.role === 'developer';
  const { users, isLoading, error, inviteUser, updateUser, toggleUserStatus, revokeUser } = useUsers();
  const profileReadFailures = users.filter((u) => u.profileReadFailed).length;
  const { branches } = useBranches();

  const [roleFilter, setRoleFilter] = useState<'all' | 'exec_regional' | 'store_staff' | 'support_dev'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [editingUser, setEditingUser] = useState<TeamUser | null>(null);
  const [revokingUser, setRevokingUser] = useState<TeamUser | null>(null);
  // One-time credential handoff: the server returns `passwordResetLink` when
  // the invite reused an existing account. It lives ONLY in this dialog state
  // — never logged, never persisted — and is cleared when the dialog closes.
  const [inviteLink, setInviteLink] = useState<{
    email: string;
    link: string;
    created: boolean;
  } | null>(null);
  const [inviteLinkCopied, setInviteLinkCopied] = useState(false);

  // Revoke dialog: closing is blocked while the mutation is in flight so a
  // late completion cannot be dismissed out from under the operator.
  const closeRevokingUser = () => {
    if (revokeUser.isPending) return;
    setRevokingUser(null);
  };
  const revokeDialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: revokingUser !== null,
    onEscape: closeRevokingUser,
  });

  const trimmedQuery = searchQuery.trim().toLowerCase();
  // Phone numbers are stored formatted (e.g. "+91 98765-43210"); compare
  // digits-only so formatted input like "98765 432" or "+91-98765" matches.
  // Only treat the query as a phone search when it contains nothing but
  // phone characters, otherwise its digits could false-match a phone.
  const isPhoneQuery = /^[+\d][\d\s\-()]*$/.test(trimmedQuery);
  const queryDigits = isPhoneQuery ? trimmedQuery.replace(/\D/g, '') : '';
  const filteredUsers = users.filter((member) => {
    const matchesSearch =
      (member.name || '').toLowerCase().includes(trimmedQuery) ||
      (member.email || '').toLowerCase().includes(trimmedQuery) ||
      (queryDigits.length > 0 &&
        (member.phone || '').replace(/\D/g, '').includes(queryDigits));

    if (!matchesSearch) return false;

    if (roleFilter === 'exec_regional') {
      return member.role === 'brand_owner' || member.role === 'regional_manager';
    }
    if (roleFilter === 'store_staff') {
      return member.role === 'branch_owner' || member.role === 'branch_staff';
    }
    if (roleFilter === 'support_dev') {
      return member.role === 'support' || member.role === 'developer';
    }
    return true;
  });

  // Loop 43/120: staff mutations hit rules walls (cross-user edits) — these
  // used to fail silently (hung modal / phantom revoke). Loud now. Invite
  // runs through POST /staff/invite and revoke through POST /auth/revokeRole;
  // the client cannot mint or clear roles by rules design.
  const handleInviteSubmit = async (data: any) => {
    try {
      const result = await inviteUser.mutateAsync(data);
      const link = extractPasswordResetLink(result);
      if (link) {
        // The server mailed nothing, so the brand delivers this one-time link
        // out-of-band. Surfaced ONCE, in the dialog below. `invited` tells the
        // dialog whether this account was just CREATED or reused.
        setInviteLinkCopied(false);
        setInviteLink({
          email: data.email,
          link,
          created: isNewlyCreatedInvite(result),
        });
      }
      toast.success('Staff invite recorded.');
    } catch (err) {
      // The caller is brand-only, so there is no enumeration concern: an
      // unverified-account refusal shows the backend's guidance verbatim
      // instead of a generic failure line.
      if (isEmailUnverifiedRefusal(err)) {
        toast.error(err instanceof Error ? err.message : String(err));
      } else {
        // Readiness-6: invites run through POST /staff/invite — failures carry
        // the server's message (validation, role, or gateway errors).
        toast.error('Invite NOT recorded.', {
          description: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
  };

  const closeInviteLinkDialog = () => {
    // Clearing state clears the secret: it was never logged or persisted.
    setInviteLink(null);
    setInviteLinkCopied(false);
  };
  const inviteLinkDialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: inviteLink !== null,
    onEscape: closeInviteLinkDialog,
  });

  const handleCopyInviteLink = async () => {
    if (!inviteLink) return;
    const copied = await copyInviteLinkToClipboard(inviteLink.link);
    if (copied) {
      setInviteLinkCopied(true);
    } else {
      toast.error('Copy failed — select the link and copy it manually.');
    }
  };

  // Partial failure: claims were applied server-side but the profile write
  // failed. Distinct message + a Retry that re-sends ONLY the profile patch
  // (claim fields stripped) — never the generic "Edit NOT saved", which would
  // wrongly claim the role/access change did not land.
  const reportPartialEdit = (partialErr: PartialProfileUpdateError) => {
    const retryProfileSave = async () => {
      try {
        await updateUser.mutateAsync({
          userId: partialErr.userId,
          updates: partialErr.profileUpdates,
        });
        toast.success('Profile details saved.');
        setEditingUser(null);
      } catch (retryErr) {
        toast.error('Partial save — role/access updated, but profile details NOT saved.', {
          description: `Retry failed: ${retryErr instanceof Error ? retryErr.message : String(retryErr)} The role/access change is still applied; retry again to save the profile details.`,
        });
      }
    };
    toast.error('Partial save — role/access updated, but profile details NOT saved.', {
      description:
        'The role/access (claims) change was applied, but the profile write failed. ' +
        'Use Retry to save only the profile details — do not resubmit the role change.',
      action: { label: 'Retry profile save', onClick: retryProfileSave },
    });
  };

  const handleEditSave = async (userId: string, updates: Partial<TeamUser>) => {
    try {
      await updateUser.mutateAsync({ userId, updates });
    } catch (err) {
      if (isPartialProfileUpdateError(err)) {
        reportPartialEdit(err);
      } else {
        toast.error('Edit NOT saved — check role permissions.', {
          description: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokingUser) return;
    const submittedUser = revokingUser;
    try {
      await revokeUser.mutateAsync(submittedUser.id);
      toast.success('Access revoked.', {
        description: `${submittedUser.name}'s RBAC claims were cleared server-side (role → customer); their profile record is kept.`,
      });
      // Only clear the dialog if it still shows the user just submitted —
      // a late completion must not close a different user's dialog.
      setRevokingUser((current) => (current?.id === submittedUser.id ? null : current));
    } catch (err) {
      toast.error('Revoke FAILED — access was NOT removed.', {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="space-y-6 select-none text-white">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black text-white tracking-wide">
              Team & Staff RBAC Management
            </h1>
            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#0E4825] text-[#4ADE80] border border-[#4ADE80]/40 font-mono uppercase">
              Staff Matrix
            </span>
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            Manage partner roles, multi-branch assignments, and KDS kitchen staff access (PIN sign-in is disabled; staff sign in with email and password)
          </p>
        </div>

        {canManageStaff && (
          <button
            type="button"
            onClick={() => setShowInviteModal(true)}
            className="flex min-h-11 items-center gap-2 px-4 py-2.5 bg-[#0E4825] hover:bg-[#155e32] text-white rounded-xl font-bold text-xs transition-colors shadow-md border border-[#4ADE80]/30 cursor-pointer"
          >
            <UserPlus className="w-4 h-4 text-[#4ADE80]" />
            <span>Onboard Team Member</span>
          </button>
        )}
      </div>

      {profileReadFailures > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-3 text-xs font-semibold text-amber-200"
        >
          {profileReadFailures} staff profile{profileReadFailures === 1 ? '' : 's'} could not be loaded — status shown as inactive may reflect a read error rather than a deactivated account.
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-[#112415] p-5 rounded-2xl border border-[#1E3A24] shadow-xl">
          <div className="flex items-center justify-between text-zinc-400 text-xs font-bold">
            <span>Total Team Roster</span>
            <Users className="w-4 h-4 text-[#4ADE80]" />
          </div>
          <div className="font-mono font-black text-2xl text-white mt-2">
            {users.length}
          </div>
          <div className="text-[10px] text-zinc-400 mt-1">Across 6 Role Tiers</div>
        </div>

        <div className="bg-[#112415] p-5 rounded-2xl border border-[#1E3A24] shadow-xl">
          <div className="flex items-center justify-between text-zinc-400 text-xs font-bold">
            <span>Active Live</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="font-mono font-black text-2xl text-emerald-400 mt-2">
            {users.filter((u) => u.active !== false).length}
          </div>
          <div className="text-[10px] text-zinc-400 mt-1">
            {profileReadFailures > 0
              ? `Confirmed active (${profileReadFailures} unreadable)`
              : 'Operational Accounts'}
          </div>
        </div>

        <div className="bg-[#112415] p-5 rounded-2xl border border-[#1E3A24] shadow-xl">
          <div className="flex items-center justify-between text-zinc-400 text-xs font-bold">
            <span>Store & Kitchen Staff</span>
            <ChefHat className="w-4 h-4 text-amber-400" />
          </div>
          <div className="font-mono font-black text-2xl text-amber-300 mt-2">
            {users.filter((u) => u.role === 'branch_owner' || u.role === 'branch_staff').length}
          </div>
          <div className="text-[10px] text-zinc-400 mt-1">Outlet POS & KDS Operators</div>
        </div>

        <div className="bg-[#112415] p-5 rounded-2xl border border-[#1E3A24] shadow-xl">
          <div className="flex items-center justify-between text-zinc-400 text-xs font-bold">
            <span>Support & Engineering</span>
            <Cpu className="w-4 h-4 text-rose-400" />
          </div>
          <div className="font-mono font-black text-2xl text-rose-300 mt-2">
            {users.filter((u) => u.role === 'support' || u.role === 'developer').length}
          </div>
          <div className="text-[10px] text-zinc-400 mt-1">Incident Escalation Desk</div>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="bg-[#112415] p-3 rounded-2xl border border-[#1E3A24] flex flex-col md:flex-row gap-3 items-center justify-between">
        <div role="group" aria-label="Filter team members by role" className="flex flex-wrap items-center gap-1.5 w-full md:w-auto">
          {(
            [
              { key: 'all', label: 'All Team Members' },
              { key: 'exec_regional', label: 'Brand & Regional' },
              { key: 'store_staff', label: 'Store Managers & Staff' },
              { key: 'support_dev', label: 'Support & Dev Desk' },
            ] as const
          ).map(({ key, label }) => (
            <button
              key={key}
              type="button"
              aria-pressed={roleFilter === key}
              onClick={() => setRoleFilter(key)}
              className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                roleFilter === key
                  ? 'bg-[#0E4825] text-white shadow-sm border border-[#4ADE80]/30'
                  : 'bg-[#0A0A0A] text-zinc-400 hover:text-white border border-[#1E3A24]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
          <input
            type="text"
            aria-label="Search staff by name, email, or phone"
            placeholder="Search staff, email, phone..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="min-h-11 w-full pl-9 pr-3 py-2 text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80]"
          />
        </div>
      </div>

      {/* Roster List */}
      {isLoading ? (
        <div className="p-16 text-center text-zinc-400 text-xs">Loading team roster...</div>
      ) : error ? (
        // A backend failure must be visible — NOT an all-zero roster that
        // reads as "no staff onboarded" (Runbook §8: no silent outages).
        <div className="text-center py-16 bg-[#2A1208] rounded-2xl border border-[#5A2A10] p-8 space-y-3">
          <AlertTriangle className="w-12 h-12 mx-auto text-orange-400" />
          <h3 className="font-bold text-white text-sm">Could not load team roster</h3>
          <p className="text-xs text-zinc-400 max-w-sm mx-auto">
            The staff list could not be read from Firestore — this is not an
            empty roster. Check the connection and retry; the failure was not
            silent.
          </p>
          <p className="text-xs text-orange-300 max-w-sm mx-auto font-mono break-words">
            {error instanceof Error ? error.message : String(error)}
          </p>
        </div>
      ) : filteredUsers.length === 0 ? (
        <div className="text-center py-16 bg-[#112415] rounded-2xl border border-[#1E3A24] p-8 space-y-3">
          <Users className="w-12 h-12 mx-auto text-zinc-600" />
          <h3 className="font-bold text-white text-sm">No team members found</h3>
          <p className="text-xs text-zinc-400 max-w-sm mx-auto">
            {canManageStaff
              ? 'Use the "Onboard Team Member" button above to add managers, kitchen staff, or developers.'
              : 'No staff match this view. Staff onboarding is available only to a brand owner or developer, so there is no onboard control on this screen.'}
          </p>
        </div>
      ) : (
        <StaffMemberTable
          users={filteredUsers}
          branches={branches}
          currentUserId={currentUser?.id}
          canManage={canManageStaff}
          onEdit={(user) => setEditingUser(user)}
          onToggleStatus={(userId, active) =>
            // L4: a rejected toggle used to leave the roster unchanged with no
            // feedback — surface the failure instead of failing silently.
            toggleUserStatus.mutate(
              { userId, active },
              {
                onError: (err) =>
                  toast.error('Status NOT changed.', {
                    description: err instanceof Error ? err.message : String(err),
                  }),
              }
            )
          }
          onRevoke={(user) => setRevokingUser(user)}
        />
      )}

      {/* Create Staff Modal */}
      <CreateStaffModal
        isOpen={showInviteModal}
        onClose={() => setShowInviteModal(false)}
        onInvite={handleInviteSubmit}
        loading={inviteUser.isPending}
        callerRole={currentUser?.role ?? null}
      />

      {/* One-time credential handoff: the server returns `passwordResetLink` for
          EVERY invite (a newly created Admin-SDK account has no password), so
          the link is rendered once here — never toasted, never mailed from the
          client, never auto-opened — and cleared from state when this dialog
          closes. The copy distinguishes a JUST-CREATED account from a reuse. */}
      {inviteLink && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm select-none">
          <div
            ref={inviteLinkDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="invite-link-title"
            className="bg-[#112415] border border-[#1E3A24] rounded-2xl w-full max-w-md p-6 space-y-4 text-white shadow-2xl"
          >
            <h3 id="invite-link-title" className="text-base font-bold text-white">
              {inviteLink.created
                ? 'Staff account created — share the set-password link'
                : 'Invite recorded — share the sign-in link'}
            </h3>
            <p className="text-xs text-zinc-300 leading-relaxed">
              {inviteLink.created
                ? `A brand-issued account was just created for ${inviteLink.email}, and no email was sent from the app. Send this one-time set-password link to the staff member over a secure channel; it expires.`
                : `${inviteLink.email} already had a brand-issued account, so no email was sent. Send this one-time link to the staff member over a secure channel; it expires.`}
            </p>
            <div>
              <label
                htmlFor="invite-link-value"
                className="block text-xs font-semibold text-zinc-300 mb-1"
              >
                One-time sign-in link
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="invite-link-value"
                  type="text"
                  readOnly
                  value={inviteLink.link}
                  aria-label="One-time sign-in link"
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-zinc-100 font-mono focus:outline-none focus:border-[#4ADE80]"
                />
                <button
                  type="button"
                  onClick={handleCopyInviteLink}
                  className="px-4 py-2 text-xs font-bold rounded-xl bg-[#0E4825] hover:bg-[#155e32] text-white border border-[#4ADE80]/30 cursor-pointer shrink-0"
                >
                  {inviteLinkCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
            <div className="flex items-center justify-end pt-2">
              <button
                type="button"
                onClick={closeInviteLinkDialog}
                className="px-5 py-2 text-xs font-bold rounded-xl bg-[#0A0A0A] text-zinc-200 hover:text-white border border-[#1E3A24] cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      <EditUserModal
        isOpen={!!editingUser}
        onClose={() => setEditingUser(null)}
        user={editingUser}
        onSave={handleEditSave}
        loading={updateUser.isPending}
      />

      {/* Revoke Confirmation Modal */}
      {revokingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm select-none">
          <div
            ref={revokeDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="revoke-access-title"
            className="bg-[#112415] border border-[#1E3A24] rounded-2xl w-full max-w-md p-6 space-y-4 text-white shadow-2xl"
          >
            <h3 id="revoke-access-title" className="text-base font-bold text-white flex items-center space-x-2 text-rose-400">
              <AlertTriangle className="w-5 h-5" />
              <span>Revoke Access for {revokingUser.name}?</span>
            </h3>
            <p className="text-xs text-zinc-300 leading-relaxed">
              Revoking clears this user's RBAC claims server-side (POST /auth/revokeRole): they
              drop to <span className="font-mono text-rose-300">customer</span>, their POS & KDS
              tokens refresh without the staff role, and the profile record is kept. Brand owners
              and developers only — anyone else gets a 403 from the server.
            </p>

            <div className="flex items-center justify-end space-x-3 pt-2">
              <button
                type="button"
                onClick={closeRevokingUser}
                disabled={revokeUser.isPending}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-[#0A0A0A] text-zinc-300 hover:text-white border border-[#1E3A24] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRevoke}
                disabled={revokeUser.isPending}
                className="px-5 py-2 text-xs font-bold rounded-xl bg-rose-600 hover:bg-rose-500 text-white disabled:opacity-50 cursor-pointer"
              >
                {revokeUser.isPending ? 'Revoking...' : 'Confirm Revoke'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default UsersPage;
