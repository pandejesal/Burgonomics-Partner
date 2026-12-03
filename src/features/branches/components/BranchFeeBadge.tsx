import React from 'react';
import { CreditCard } from 'lucide-react';
import { DEFAULT_MONTHLY_FEE } from '@/utils/commercialFees';

interface BranchFeeBadgeProps {
  /** Fee from `branch_secrets` (brand-only). `null` means the business default. */
  fee: number | null | undefined;
  /** Brand roles only. Every other role renders nothing — no badge, no value. */
  canView: boolean;
}

/**
 * The outlet-card Monthly Fee badge. Commercial terms are brand-only, so a
 * role that may not view them gets NO badge at all — not a blank, not a
 * tooltip, and no value in any attribute.
 */
export function BranchFeeBadge({ fee, canView }: BranchFeeBadgeProps) {
  if (!canView) return null;
  return (
    <div className="p-2 rounded-xl bg-[#0A0A0A] border border-[#1E3A24]">
      <div className="text-zinc-400 flex items-center gap-1">
        <CreditCard className="w-3 h-3 text-[#FF6600]" />
        <span>Monthly Fee:</span>
      </div>
      <div className="font-mono font-bold text-white mt-0.5">
        {fee != null ? `₹${fee.toLocaleString()} / month` : `₹${DEFAULT_MONTHLY_FEE.toLocaleString()} / month (default)`}
      </div>
    </div>
  );
}

export default BranchFeeBadge;
