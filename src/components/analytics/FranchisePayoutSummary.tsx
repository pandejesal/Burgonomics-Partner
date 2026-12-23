import React from 'react';
import { Link } from 'react-router-dom';
import { Wallet } from 'lucide-react';
import { useSettlements } from '@/hooks/useSettlements';
import {
  defaultSettlementMonth,
  settlementMoney,
  settlementTotals,
  type SettlementStatement,
} from '@/features/settlements';
import { istMonthKey, istMonthLabel } from '@/utils/analyticsMath';
import { Spinner } from '@/components/ui/Spinner';

interface FranchisePayoutSummaryProps {
  /**
   * Statement month to read. Defaults to the last CLOSED IST month — the month
   * the server can already have issued a statement for. The running month has
   * not closed, so it would always render the empty state.
   */
  monthKey?: string;
  /** Test/render seam: statements already known, so the card renders offline. */
  initialStatements?: SettlementStatement[];
}

/**
 * Franchise payout summary on the analytics page.
 *
 * Every outlet is franchise-owned; the brand collects all online money and
 * settles each month through `branch_settlements`. This card is a READ of that
 * server statement: each figure is the stored field, summed by
 * `settlementTotals` — no client-side re-derivation, so it can never disagree
 * with the Settlements screen it links to.
 *
 * Confirmed model (confirmed by Aditya Dave on 2026-12-07): the statement also stores
 * a 2.36% gateway fee charged to the branch on online net after refunds, and a
 * 5% + 18% GST commission on completed cash and counter-UPI (branch walk-in UPI)
 * sales. Both are already inside the stored net payable, so the card shows them
 * beside the payable and never subtracts them a second time.
 *
 * Scope is whatever `useSettlements` already authorises: brand roles see every
 * branch, a branch owner sees its own. A role the hook refuses gets no card at
 * all (there is no second data source to fall back to).
 */
export function FranchisePayoutSummary({
  monthKey: monthKeyProp,
  initialStatements,
}: FranchisePayoutSummaryProps = {}) {
  const monthKey =
    monthKeyProp || defaultSettlementMonth() || istMonthKey(new Date()) || '';
  const { statements, isLoading, error, forbidden, refetch } = useSettlements({
    monthKey,
    ...(initialStatements ? { initialStatements } : {}),
  });

  if (forbidden || !monthKey) return null;

  const totals = settlementTotals(statements);
  const monthLabel = istMonthLabel(monthKey) || monthKey;

  return (
    <section
      aria-labelledby="franchise-payout-heading"
      className="bg-surface rounded-2xl border border-border p-6 shadow-xl space-y-5 select-none"
    >
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-surface-hover text-accent-light border border-border">
            <Wallet className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h2
              id="franchise-payout-heading"
              className="font-bold text-white text-base tracking-wide"
            >
              Franchise payout summary
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              {monthLabel} month-end statements. Online money is collected centrally; cash and
              counter money stay with the outlet, with cash &amp; counter UPI commission billed
              monthly.
            </p>
          </div>
        </div>

        <Link
          to="/settlements"
          className="inline-flex items-center gap-1.5 min-h-11 px-3.5 py-2 rounded-xl bg-bg border border-border text-xs font-bold text-zinc-200 hover:text-white hover:border-accent focus-visible:outline-2 focus-visible:outline-accent"
        >
          Open settlements
        </Link>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner size="sm" />
        </div>
      ) : error ? (
        <div role="alert" className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-4 space-y-2">
          <p className="text-sm font-bold text-amber-200">
            Settlement statements could not be loaded.
          </p>
          <p className="text-xs text-amber-300/90">{error}</p>
          <button
            type="button"
            onClick={() => refetch()}
            className="min-h-11 px-3 py-1.5 rounded-lg bg-amber-900/40 border border-amber-700 text-amber-100 text-xs font-bold focus-visible:outline-2 focus-visible:outline-accent"
          >
            Retry
          </button>
        </div>
      ) : statements.length === 0 ? (
        <div className="rounded-xl border border-border bg-bg p-4">
          <p className="text-sm font-bold text-white">
            No settlement statements for this month yet.
          </p>
          <p className="text-xs text-zinc-400 mt-1">
            Statements are issued for a month once it has closed. Nothing is owed until the
            server has written the statement.
          </p>
        </div>
      ) : (
        <>
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <div className="bg-bg rounded-xl border border-border p-4">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Online net
              </dt>
              <dd className="font-mono font-black text-lg text-white mt-1">
                {settlementMoney(totals.onlineNetPaise)}
              </dd>
            </div>
            <div className="bg-bg rounded-xl border border-border p-4">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Gateway fee (2.36%)
              </dt>
              <dd className="font-mono font-black text-lg text-amber-300 mt-1">
                {settlementMoney(totals.gatewayFeePaise)}
              </dd>
              <p className="text-[10px] text-zinc-500 mt-1">
                {totals.gatewayFeePaise === 0
                  ? 'Not on these statements'
                  : 'Charged to the branch on online net after refunds'}
              </p>
            </div>
            <div className="bg-bg rounded-xl border border-border p-4">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Online commission (5%)
              </dt>
              {totals.brandCommissionPaise === 0 &&
              totals.brandCommissionGstPaise === 0 &&
              totals.feePaise > 0 ? (
                <>
                  <dd className="font-mono font-black text-lg text-purple-300 mt-1">
                    {settlementMoney(totals.feePaise)}
                  </dd>
                  <p className="text-[10px] text-zinc-500 mt-1">
                    Legacy statement: combined platform fee (split not stored)
                  </p>
                </>
              ) : (
                <dd className="font-mono font-black text-lg text-purple-300 mt-1">
                  {settlementMoney(totals.brandCommissionPaise)}
                </dd>
              )}
            </div>
            <div className="bg-bg rounded-xl border border-border p-4">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                GST on online commission (18%)
              </dt>
              <dd className="font-mono font-black text-lg text-purple-300 mt-1">
                {totals.brandCommissionGstPaise > 0 || totals.feePaise === 0
                  ? settlementMoney(totals.brandCommissionGstPaise)
                  : 'In platform fee'}
              </dd>
            </div>
            <div className="bg-bg rounded-xl border border-border p-4">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Cash &amp; counter UPI commission (5% + GST)
              </dt>
              <dd className="font-mono font-black text-lg text-purple-300 mt-1">
                {settlementMoney(totals.cashCommissionTotalPaise)}
              </dd>
              <p className="text-[10px] text-zinc-500 mt-1">
                {totals.cashCommissionBasePaise > 0 || totals.cashCommissionPaise > 0
                  ? `${settlementMoney(totals.cashCommissionPaise)} commission + ${settlementMoney(
                      totals.cashCommissionGstPaise,
                    )} GST on ${settlementMoney(totals.cashCommissionBasePaise)} cash & counter UPI food`
                  : 'Not on these statements'}
              </p>
            </div>
            <div className="bg-bg rounded-xl border border-border p-4">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Courier fees retained
              </dt>
              <dd className="font-mono font-black text-lg text-amber-300 mt-1">
                {settlementMoney(totals.courierFeePaise + totals.cashCourierFeePaise)}
              </dd>
              <p className="text-[10px] text-zinc-500 mt-1">
                Includes courier recovered on cash orders
              </p>
            </div>
            <div className="bg-bg rounded-xl border border-border p-4">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Net payable to franchises
              </dt>
              <dd className="font-mono font-black text-lg text-emerald-300 mt-1">
                {settlementMoney(totals.payableToBranchesPaise)}
              </dd>
              {totals.owesBrandPaise > 0 && (
                <p className="text-[10px] text-rose-300 mt-1">
                  {settlementMoney(totals.owesBrandPaise)} collect-back owed to the brand, kept separate
                </p>
              )}
              {totals.blockedCount > 0 && (
                <p className="text-[10px] text-amber-300 mt-1">
                  {settlementMoney(totals.blockedPayablePaise)} blocked (NOT included) across{' '}
                  {totals.blockedCount} statement{totals.blockedCount === 1 ? '' : 's'}
                  {totals.blockedOwesBrandPaise > 0
                    ? `, plus ${settlementMoney(totals.blockedOwesBrandPaise)} blocked collect-back`
                    : ''}
                  {' '}- resolve the capture issues first.
                </p>
              )}
            </div>
            <div className="bg-bg rounded-xl border border-border p-4">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Settlement status
              </dt>
              <dd className="font-mono font-black text-lg text-white mt-1">
                {totals.paidCount} paid · {totals.unpaidCount} unpaid
              </dd>
              <p className="text-[10px] text-zinc-500 mt-1">
                {totals.branchCount} branch statement{totals.branchCount === 1 ? '' : 's'}
              </p>
            </div>
          </dl>
          <p className="text-[11px] text-zinc-500">
            Source: the stored month-end statement. Net payable is that statement&rsquo;s
            outstanding balance — the fee lines above are read from it, never subtracted again
            by this card.
          </p>
          <p className="text-[11px] text-zinc-500">
            Confirmed 2026-12-07: the 2.36% gateway fee is charged to the branch on online
            net after refunds, and cash &amp; counter UPI commission is billed on completed cash
            and counter-UPI sales at month end (5% of pre-GST food plus 18% GST on it).
          </p>
        </>
      )}
    </section>
  );
}

export default FranchisePayoutSummary;
