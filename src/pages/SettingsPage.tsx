import { LegalLinks } from '@/components/LegalLinks';
import React, { useState } from 'react';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { useBranches } from '@/hooks/useBranches';
import {
  ThermalPrinterSettings,
  AudioNotificationTester,
  StoreOperatingToggle,
} from '@/features/settings';
import { resolveSettingsBranch } from '@/features/settings/branchSelection';
import { BranchListUnavailable } from '@/features/branches/components/BranchListUnavailable';
import { DevDiagnosticsModal } from '@/components/admin/DevDiagnosticsModal';
import {
  LogOut,
  Smartphone,
} from 'lucide-react';

const roleLabels: Record<string, string> = {
  brand_owner: 'Brand Owner / Global Admin',
  developer: 'Developer Team Admin',
  support: 'Support Operations Team',
  regional_manager: 'Regional City Manager',
  branch_owner: 'Branch Owner / Outlet Manager',
  branch_staff: 'Kitchen Staff (KDS Operator)',
};

export function SettingsPage() {
  const { user, signOut } = useAuthStore();
  const {
    branches,
    isLoading: branchesLoading,
    isFetching: branchesFetching,
    isError: branchesError,
    error: branchesErrorValue,
    refetch: refetchBranches,
  } = useBranches();
  const selectedBranchId = useAppStore((s) => s.selectedBranchId);
  const [showDevDiagnostics, setShowDevDiagnostics] = useState(false);
  const canViewDiagnostics = user?.role === 'developer' || user?.role === 'brand_owner';

  // Bind the store controls to the outlet the operator is actually looking at.
  // `selectedBranchId` is persisted (localStorage-forgeable), so it is clamped
  // to the assigned branches via resolveScopedBranchIds — a stale/forged id
  // must never bind the toggle to an unassigned outlet. Only a single-outlet
  // account can default; a multi-outlet owner gets no arbitrary outlet.
  const myBranch = resolveSettingsBranch(branches, user, selectedBranchId);

  // A whitespace-only name (e.g. from a synced/imported profile) is truthy, so
  // `user.name || fallback` would render a blank heading and avatar. Trim first.
  const displayName = user?.name?.trim() || 'Store Operator';
  const operatorInitial = user?.name?.trim()?.charAt(0).toUpperCase() || 'B';
  const outletLabel =
    myBranch?.name ??
    (branchesLoading
      ? 'Loading outlet…'
      : branchesError
        ? 'Outlet list unavailable'
        : user?.branchIds?.length
          ? 'Outlet unavailable'
          : 'Not assigned to an outlet');

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-16 select-none">
      {/* Top Header */}
      <div>
        <h1 className="text-2xl font-black text-white tracking-wide">
          Settings & Operational Preferences
        </h1>
        <p className="text-xs text-neutral-400">
          Hardware configuration, live KOT thermal printing, acoustic alerts, and store surge controls
        </p>
      </div>

      {/* 1. Store Operating & Surge Status. A failed outlet read must not
          render as "NO OUTLET" with the control defaulted to closed. */}
      {branchesError ? (
        <BranchListUnavailable
          error={branchesErrorValue}
          onRetry={() => void refetchBranches()}
          retrying={branchesFetching}
        >
          Store operating status cannot be shown or changed: the outlet list could
          not be read, so the current store state is unknown (not closed).
        </BranchListUnavailable>
      ) : (
        <StoreOperatingToggle branch={myBranch} />
      )}

      {/* 2. Thermal KOT Printer Setup */}
      <ThermalPrinterSettings />

      {/* 3. Audio & FCM Push Notification Tester */}
      <AudioNotificationTester />

      {/* 4. Operator Profile & Auth Role Card */}
      <div className="p-6 rounded-3xl bg-neutral-900 border border-neutral-800 space-y-4 text-white">
        <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:justify-between border-b border-neutral-800 pb-4">
          <div className="flex flex-wrap sm:flex-nowrap items-start sm:items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-[#0E4825] border border-emerald-500/40 flex items-center justify-center text-emerald-300 font-black text-lg shrink-0">
              {operatorInitial}
            </div>
            <div className="min-w-0">
              <h3 className="font-black text-base text-white break-words min-w-0">{displayName}</h3>
              <p className="text-xs text-emerald-400 font-bold break-words">
                {roleLabels[user?.role || 'branch_staff'] || user?.role}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => signOut()}
            className="min-h-11 px-3.5 py-2 rounded-xl bg-rose-950/60 hover:bg-rose-900 border border-rose-800/60 text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0 self-start sm:self-auto"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-2xl bg-neutral-950 border border-neutral-850 space-y-1">
            <span className="text-neutral-500 font-bold uppercase text-[10px] block">Email</span>
            <p className="font-semibold text-neutral-200 truncate" title={user?.email || undefined}>{user?.email || 'N/A'}</p>
          </div>

          <div className="p-3 rounded-2xl bg-neutral-950 border border-neutral-850 space-y-1">
            <span className="text-neutral-500 font-bold uppercase text-[10px] block">Assigned Outlet</span>
            <p className="font-semibold text-neutral-200 truncate" title={outletLabel}>
              {outletLabel}
            </p>
          </div>

          <div className="p-3 rounded-2xl bg-neutral-950 border border-neutral-850 space-y-1">
            <span className="text-neutral-500 font-bold uppercase text-[10px] block">RBAC Security</span>
            <p className={user ? 'font-semibold text-emerald-400' : 'font-semibold text-neutral-300'}>
              {user ? `Signed in as ${roleLabels[user.role] || user.role}` : 'Session unavailable'}
            </p>
          </div>
        </div>
      </div>

      <LegalLinks />

      {/* 5. System Diagnostics & Info */}
      <div className="p-4 rounded-2xl bg-neutral-950 border border-neutral-850 flex flex-wrap items-center justify-between gap-3 text-xs text-neutral-400">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Smartphone className="w-4 h-4 text-[#FF6600] shrink-0" />
          <span className="break-words min-w-0">Burgonomics Partner POS • v2.4.0</span>
        </div>

        {canViewDiagnostics && <button
          type="button"
          onClick={() => setShowDevDiagnostics(true)}
          className="min-h-11 px-2 inline-flex items-center text-neutral-400 hover:text-white font-bold text-[11px] underline cursor-pointer"
        >
          Dev Diagnostics
        </button>}
      </div>

      {/* Dev Diagnostics Modal */}
      {canViewDiagnostics && <DevDiagnosticsModal
        isOpen={showDevDiagnostics}
        onClose={() => setShowDevDiagnostics(false)}
      />}
    </div>
  );
}

export default SettingsPage;
