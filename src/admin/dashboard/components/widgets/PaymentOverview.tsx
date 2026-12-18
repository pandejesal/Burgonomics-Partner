import React from "react";
import {
  useDuplicatePayments,
  usePaymentReconciliation,
  useRecentRefunds,
} from "../../hooks/useDashboardData";
import {
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Clock,
} from "lucide-react";

/**
 * Qualifier for "Recorded Payments Less Refunds".
 *
 * A capped payments page undercounts money IN, so the net is a lower bound
 * (`≥`). A capped refunds page undercounts money OUT, so the net is an UPPER
 * bound (`≤`) — printing `≥` there would overstate the floor. With both caps
 * the direction is unknown, so no bound symbol is shown at all.
 */
function netBoundPrefix(paymentsCapped: boolean, refundsCapped: boolean): string {
  if (paymentsCapped && refundsCapped) return "Not exact ";
  if (paymentsCapped) return "≥ ";
  if (refundsCapped) return "≤ ";
  return "";
}

/** Per-combination disclosure so the notice never claims a floor it lacks. */
function boundedMoneyNotice(paymentsCapped: boolean, refundsCapped: boolean): string | null {
  if (paymentsCapped && refundsCapped) {
    return "Bounded read — payments and refunds both hit their page cap, so the net figure is not exact (payments may be higher and refunds may be higher).";
  }
  if (paymentsCapped) {
    return "Bounded read — payments hit their page cap, so the payment and net figures are at least the shown amount.";
  }
  if (refundsCapped) {
    return "Bounded read — refunds hit their page cap, so the refunded ledger is at least the shown amount while the net figure is at most the shown amount.";
  }
  return null;
}

export const PaymentOverview: React.FC<{
  dateRange: { from: string; to: string };
  /** W10-R3-F1: the money ledgers are branch-scoped reads, not outlet reads. */
  storeId?: string;
}> = ({ dateRange, storeId }) => {
  const {
    data: duplicates,
    isLoading: isDupLoading,
    isError: isDupError,
    refetch: refetchDups,
  } = useDuplicatePayments(60);
  const {
    data: reconcile,
    isLoading: isRecLoading,
    isError: isRecError,
    refetch: refetchRec,
  } = usePaymentReconciliation(dateRange);
  const {
    data: refunds,
    isLoading: isRefLoading,
    isError: isRefError,
    refetch: refetchRefs,
  } = useRecentRefunds(5);

  const handleRefresh = () => {
    refetchDups();
    refetchRec();
    refetchRefs();
  };

  const isLoading = isDupLoading || isRecLoading || isRefLoading;
  const isError = isDupError || isRecError || isRefError;

  if (isLoading) {
    return (
      <div className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-6 space-y-4 animate-pulse">
        <div className="h-5 w-40 bg-gray-100 dark:bg-gray-800 rounded" />
        <div className="h-28 bg-gray-50 dark:bg-gray-900 rounded-xl" />
        <div className="h-28 bg-gray-50 dark:bg-gray-900 rounded-xl" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-[20px] border border-red-100 dark:border-red-950/20 bg-red-50/10 dark:bg-red-950/5 p-6 space-y-3">
        <div className="flex justify-between items-center">
          <span className="font-bold text-sm text-gray-900 dark:text-white uppercase font-sans">
            Payment & Gateway Operations
          </span>
          <AlertTriangle size={18} className="text-red-500" />
        </div>
        <p className="text-xs font-semibold text-gray-400">
          Failed to load payment reconciliations, gateways, or transaction locks.
        </p>
        <button
          onClick={handleRefresh}
          className="px-4 py-2 rounded-xl bg-red-50 dark:bg-red-950/15 text-red-600 dark:text-red-400 text-xs font-bold transition-all cursor-pointer"
        >
          Retry Load
        </button>
      </div>
    );
  }

  const dupRead = duplicates;
  const dupCount = dupRead?.rows.length ?? 0;
  const duplicatesUnavailable = dupRead?.available === false;
  const duplicatesCapped = dupRead?.capped === true;
  const discrepancies = reconcile?.discrepancies || [];
  const hasDiscrepancies = discrepancies.length > 0;
  const isReconciliationUnavailable = !reconcile || reconcile.reconciliationStatus === "unavailable";
  // A failed money source is not ₹0.00: the cards say Unavailable instead.
  const paymentsUnavailable = !!reconcile && reconcile.paymentsAvailable === false;
  const refundsUnavailable = !!reconcile && reconcile.refundsAvailable === false;
  const moneyUnavailable = paymentsUnavailable || refundsUnavailable;
  // A capped page is a bound, not an exact figure, and the DIRECTION differs
  // per source: capped payments undercount money in (net is a lower bound),
  // capped refunds undercount money out (net is an upper bound).
  const paymentsCapped = reconcile?.paymentsCapped === true;
  const refundsCapped = reconcile?.refundsCapped === true;
  const moneyCapped = paymentsCapped || refundsCapped;
  const refundsListUnavailable = refunds?.available === false;

  const formatPaise = (paise: number) =>
    `₹${(paise / 100).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  return (
    <div className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-6 shadow-[0_4px_20px_rgba(0,0,0,0.02)] h-full flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between pb-4 border-b border-gray-50 dark:border-gray-800/50 mb-5">
          <div>
            <h4 className="text-sm font-black text-gray-900 dark:text-white font-sans uppercase">
              Razorpay Gateway Ops & Ledger
            </h4>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mt-0.5">
              Live ledger reconciliation, gateway fraud filters, and payment locks
            </p>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            aria-label="Refresh payment overview"
            className="p-2 rounded-xl border border-gray-100 dark:border-gray-800 hover:border-primary dark:hover:border-emerald-800 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-all cursor-pointer"
          >
            <RefreshCw size={13} />
          </button>
        </div>

        {/* Duplicate queue: a failed read is unavailable, never "no duplicates". */}
        {duplicatesUnavailable ? (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 dark:bg-amber-950/20 dark:border-amber-900/50 dark:text-amber-400 mb-4 flex items-start gap-3">
            <AlertTriangle className="shrink-0 mt-0.5" size={18} />
            <div>
              <span className="block font-black text-xs uppercase tracking-wider">
                Duplicate payment queue unavailable
              </span>
              <p className="text-[11px] font-medium mt-1 leading-relaxed">
                The discrepancy queue could not be read, so duplicates are unknown — not zero.
              </p>
            </div>
          </div>
        ) : dupCount > 0 ? (
          <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 dark:bg-red-950/30 dark:border-red-900/60 dark:text-red-400 mb-4 flex items-start gap-3 animate-bounce">
            <AlertTriangle className="shrink-0 text-red-500 mt-0.5 animate-pulse" size={18} />
            <div>
              <span className="block font-black text-xs uppercase tracking-wider">
                CRITICAL: DUPLICATE TRANSACTIONS ENCOUNTERED
              </span>
              <p className="text-[11px] font-medium mt-1 leading-relaxed">
                Found {duplicatesCapped ? "at least " : ""}
                {dupCount} order(s) with multiple captured payment locks within the 60-minute
                transaction gateway window. Immediate audit required.
              </p>
            </div>
          </div>
        ) : duplicatesCapped ? (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 dark:bg-amber-950/20 dark:border-amber-900/50 dark:text-amber-400 mb-4 flex items-start gap-3">
            <AlertTriangle className="shrink-0 mt-0.5" size={18} />
            <div>
              <span className="block font-black text-xs uppercase tracking-wider">
                Duplicate queue page is capped
              </span>
              <p className="text-[11px] font-medium mt-1 leading-relaxed">
                This page hit its row cap with no duplicates on it, so duplicates may exist
                beyond it. An empty capped page is not proof that there are none.
              </p>
            </div>
          </div>
        ) : null}

        {/* Reconciliation overview */}
        <div className="grid grid-cols-2 gap-4 mb-2">
          <div className="p-3.5 rounded-2xl border border-gray-50 dark:border-gray-900 bg-gray-50/20 dark:bg-gray-900/10">
            <span className="block text-[8px] font-black text-gray-400 uppercase tracking-wider">
              Recorded Payments Less Refunds
            </span>
            {moneyUnavailable ? (
              <span className="block text-base font-black font-mono text-gray-400 mt-1">
                Unavailable
              </span>
            ) : (
              <span className="block text-base font-black font-mono text-primary dark:text-emerald-400 mt-1">
                {netBoundPrefix(paymentsCapped, refundsCapped)}
                {formatPaise((reconcile?.totalPaise ?? 0) - (reconcile?.refundedPaise ?? 0))}
              </span>
            )}
          </div>

          <div className="p-3.5 rounded-2xl border border-gray-50 dark:border-gray-900 bg-gray-50/20 dark:bg-gray-900/10">
            <span className="block text-[8px] font-black text-gray-400 uppercase tracking-wider">
              Refunded Ledger
            </span>
            {refundsUnavailable ? (
              <span className="block text-base font-black font-mono text-gray-400 mt-1">
                Unavailable
              </span>
            ) : (
              <span className="block text-base font-black font-mono text-accent dark:text-accent-light mt-1">
                {refundsCapped ? "≥ " : ""}
                {formatPaise(reconcile?.refundedPaise ?? 0)}
              </span>
            )}
          </div>
        </div>
        {moneyCapped && !moneyUnavailable && (
          <p className="text-[9px] font-bold text-amber-600 dark:text-amber-400 uppercase tracking-wider mb-4">
            {boundedMoneyNotice(paymentsCapped, refundsCapped)}
          </p>
        )}
        {storeId ? (
          <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider mb-4">
            Ledger scope: your assigned branches — the outlet filter does not narrow this panel
          </p>
        ) : null}
        {!moneyCapped && <div className="mb-4" />}

        {/* Ledger discrepancies logs */}
        <div className="space-y-3 mb-5 text-xs">
          <div className="flex items-center justify-between pb-1.5 border-b border-gray-50 dark:border-gray-900/40">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">
              Ledger Discrepancy Audits
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${hasDiscrepancies || isReconciliationUnavailable ? "bg-red-50 text-red-600 dark:bg-red-950/20" : "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/20"}`}
            >
              {isReconciliationUnavailable ? "Reconciliation unavailable" : hasDiscrepancies ? `${discrepancies.length} alerts` : "No open discrepancies"}
            </span>
          </div>

          {hasDiscrepancies ? (
            <div className="space-y-2 max-h-[120px] overflow-y-auto no-scrollbar">
              {discrepancies.map((d, i) => (
                <div
                  key={i}
                  className="p-2 rounded-xl border border-red-50 dark:border-red-950/10 bg-red-50/10 dark:bg-red-950/5 flex items-start gap-2"
                >
                  <AlertTriangle size={12} className="text-red-500 shrink-0 mt-0.5" />
                  <p className="text-[10px] font-medium text-red-700 dark:text-red-400 leading-normal">
                    <span className="font-bold">{d.paymentId}:</span> {d.reason}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-2 flex items-center gap-2 text-[10px] font-bold text-gray-400 uppercase">
              {isReconciliationUnavailable ? <AlertTriangle size={14} /> : <ShieldCheck size={14} className="text-emerald-500" />}
              <span>{isReconciliationUnavailable ? "The discrepancy queue could not be fully read. Retry to check." : "No open discrepancies in this date range and access scope. Bank settlement is not verified."}</span>
            </div>
          )}
        </div>

        {/* Refund logs list */}
        <div className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between pb-1 border-b border-gray-50 dark:border-gray-900/40">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">
              Recent Refunds Pipeline
            </span>
            <span className="text-[9px] font-bold text-gray-400 uppercase">Status</span>
          </div>

          <div className="space-y-2">
            {refundsListUnavailable ? (
              <span className="block py-2 text-[10px] font-bold text-amber-600 dark:text-amber-400 uppercase text-center">
                Refund ledger unavailable — the read failed, so this is not “no refunds”.
              </span>
            ) : refunds && refunds.rows.length > 0 ? (
              refunds.rows.map((ref) => {
                const isSuccess = ref.status === "COMPLETED";
                const isPending = ref.status === "PENDING";

                return (
                  <div
                    key={ref.id}
                    className="flex items-center justify-between py-1 border-b border-dashed border-gray-50 dark:border-gray-900/20 last:border-b-0"
                  >
                    <div className="space-y-0.5">
                      <span className="block font-bold text-[11px] text-gray-800 dark:text-gray-200">
                        ₹{(ref.amountPaise / 100).toFixed(2)}
                      </span>
                      <span className="block text-[9px] text-gray-400 truncate max-w-[200px]">
                        {ref.reason || "Customer request"} • {ref.id}
                      </span>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[8px] font-black uppercase ${
                        isSuccess
                          ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/20"
                          : isPending
                            ? "bg-amber-50 text-amber-600 dark:bg-amber-950/20"
                            : "bg-red-50 text-red-600 dark:bg-red-950/20"
                      }`}
                    >
                      {isSuccess ? (
                        <CheckCircle2 size={8} />
                      ) : isPending ? (
                        <Clock size={8} />
                      ) : (
                        <XCircle size={8} />
                      )}
                      {ref.status}
                    </span>
                  </div>
                );
              })
            ) : (
              <span className="block py-2 text-[10px] font-bold text-gray-400 uppercase text-center">
                No recent refund transactions processed.
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
