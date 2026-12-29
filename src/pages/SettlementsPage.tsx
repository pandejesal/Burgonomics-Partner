import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useBranches } from '@/hooks/useBranches';
import { useSettlements, settlementErrorMessage } from '@/hooks/useSettlements';
import {
  SETTLEMENT_FEE_EXPLAINER,
  canGenerateSettlement,
  canRecordSettlementPayment,
  seesEveryBranch,
  settlementAmountDue,
  settlementDateLabel,
  settlementMoney,
  settlementMonthOptions,
  settlementOutstanding,
  settlementNetLabel,
  settlementPaidLabel,
  settlementTotals,
  type SettlementMonthOption,
  type SettlementStatement,
} from '@/features/settlements';
import { downloadSettlementCsv } from '@/features/settlements/settlementCsv';
import { BranchListUnavailable } from '@/features/branches/components/BranchListUnavailable';
import { rupeesInputToPaise } from '@/admin/pages/refundsView';
import { istMonthLabel } from '@/utils/analyticsMath';
import { Spinner } from '@/components/ui/Spinner';
import {
  ArrowDownToLine,
  CalendarRange,
  CheckCircle2,
  IndianRupee,
  Info,
  RefreshCw,
  ShieldAlert,
  Store,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';

interface SettlementsPageProps {
  /** Test/render seam: statements already known, so the real markup renders offline. */
  initialStatements?: SettlementStatement[];
  initialMonthKey?: string;
}

/** Today's local `YYYY-MM-DD` for the paid-date input's default. */
function todayIso(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return parts;
}

/**
 * Franchise Settlements (owner decision 2026-11-20; commission model confirmed
 * by Aditya Dave on 2026-12-07).
 *
 * One statement per branch per Asia/Kolkata calendar month:
 *
 *   net payable = online collected - online refunds
 *                 - customer-paid courier fees
 *                 - online commission (5% of pre-GST net food + 18% GST)
 *                 - gateway fee (2.36% of online net after refunds)
 *                 - cash & counter UPI commission (5% of pre-GST food + 18% GST)
 *
 * Cash and counter-UPI (branch walk-in UPI) money is what the branch already
 * holds; its commission is billed in this same statement, so it is shown for
 * information only and never re-deducted here. The courier fee on a completed
 * cash delivery is recovered separately (the brand paid the courier). Every
 * amount on this screen comes from the server's stored statement; the screen
 * never re-derives money.
 *
 * "Mark as paid" records a reference and a date. The app moves no money.
 */
export function SettlementsPage({
  initialStatements,
  initialMonthKey,
}: SettlementsPageProps = {}) {
  const { user } = useAuthStore();
  const role = user?.role;

  const months = useMemo<SettlementMonthOption[]>(() => {
    // 24 closed months: the old 12-month window made a 13-month-old unpaid
    // statement unreachable from the app entirely.
    const closed = settlementMonthOptions(24);
    // A caller-supplied month (deep link, a test seam, or a month older than
    // the 12-month picker) must stay selectable — otherwise the control would
    // show a month its list does not contain.
    if (initialMonthKey && !closed.some((m) => m.monthKey === initialMonthKey)) {
      return [
        { monthKey: initialMonthKey, label: istMonthLabel(initialMonthKey) },
        ...closed,
      ];
    }
    return closed;
  }, [initialMonthKey]);
  const [monthKey, setMonthKey] = useState<string>(initialMonthKey || months[0]?.monthKey || '');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [paidTarget, setPaidTarget] = useState<SettlementStatement | null>(null);
  // Latest open form's statement id: a mark-paid success must only close and
  // clear THIS form, never one the operator opened while it was in flight.
  const paidTargetIdRef = useRef<string | null>(null);
  // A statement with a non-zero signed outstanding balance can record another
  // payment (a part payment, or a top-up after a regeneration/collect-back):
  // each payment carries its settledNetPaise and the remaining balance stays
  // visible. Zero outstanding is refused by the server with
  // SETTLEMENT_ALREADY_PAID, and no "additional payment" flag is sent — the
  // amount itself is the decision, never a silent double tap.
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(todayIso());
  const [note, setNote] = useState('');
  // A part payout is a real event: the operator types the amount evidenced by
  // the UTR, and the balance stays visible instead of the statement reading paid.
  const [amount, setAmount] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const paymentFormRef = useRef<HTMLDivElement | null>(null);
  const referenceInputRef = useRef<HTMLInputElement | null>(null);
  const paymentTriggerRef = useRef<HTMLButtonElement | null>(null);
  // A row clicked while the open form is dirty: held until the discard
  // confirmation (the same one Cancel uses) is answered.
  const pendingPaymentRef = useRef<{
    statement: SettlementStatement;
    trigger: HTMLButtonElement | null;
  } | null>(null);

  const formDirty =
    reference.trim() !== '' ||
    note.trim() !== '' ||
    amount.trim() !== '' ||
    paidOn !== todayIso();

  const openPaymentFormNow = (
    statement: SettlementStatement,
    trigger?: HTMLButtonElement | null,
  ) => {
    // A fresh open supersedes any deferred target held from an earlier
    // dirty-form row click; leaving it would reopen that stale row on the
    // next discard confirmation (see confirmDiscard).
    pendingPaymentRef.current = null;
    paymentTriggerRef.current = trigger ?? null;
    paidTargetIdRef.current = statement.id;
    setPaidTarget(statement);
    setReference('');
    setPaidOn(todayIso());
    setNote('');
    setAmount('');
    setCancelArmed(false);
  };

  const openPaymentForm = (
    statement: SettlementStatement,
    trigger?: HTMLButtonElement | null,
  ) => {
    if (paidTarget && formDirty) {
      pendingPaymentRef.current = { statement, trigger: trigger ?? null };
      setCancelArmed(true);
      return;
    }
    openPaymentFormNow(statement, trigger);
  };

  // Opening the form must actually bring it into view and put the cursor in the
  // first field; on a phone it renders below a 900px table.
  useEffect(() => {
    if (!paidTarget) return;
    const reduce =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    paymentFormRef.current?.scrollIntoView?.({
      block: 'start',
      behavior: reduce ? 'auto' : 'smooth',
    });
    referenceInputRef.current?.focus({ preventScroll: true });
  }, [paidTarget?.id]);

  const closePaymentForm = () => {
    pendingPaymentRef.current = null;
    setPaidTarget(null);
    setCancelArmed(false);
    const trigger = paymentTriggerRef.current;
    if (trigger && typeof document !== 'undefined' && document.contains(trigger)) {
      trigger.focus();
    }
  };

  const requestCancel = () => {
    if (!formDirty) {
      closePaymentForm();
      return;
    }
    setCancelArmed(true);
  };

  // The one discard confirmation serves both leaving the form (Cancel) and
  // opening another row's form over a dirty one (openPaymentForm above).
  const confirmDiscard = () => {
    const pending = pendingPaymentRef.current;
    pendingPaymentRef.current = null;
    if (pending) openPaymentFormNow(pending.statement, pending.trigger);
    else closePaymentForm();
  };

  const keepEditing = () => {
    pendingPaymentRef.current = null;
    setCancelArmed(false);
  };

  const hook = useSettlements({
    monthKey,
    ...(initialStatements ? { initialStatements } : {}),
  });

  const {
    branches,
    isError: branchesError,
    error: branchesErrorValue,
    refetch: refetchBranches,
    isFetching: branchesFetching,
  } = useBranches();
  const canGenerate = canGenerateSettlement(role);
  const canMarkPaid = canRecordSettlementPayment(role);
  const brandWide = seesEveryBranch(role);

  const statements = hook.statements;
  // A superseded, refreshed or now-blocked statement must close any open form.
  // Settled-to-zero is not actionable either: a form left open at 0 would keep
  // showing (and submit against) its stale snapshot amount.
  const targetId = paidTarget?.id ?? null;
  const targetStillActionable = !!paidTarget && statements.some((s) => {
    const outstanding = settlementOutstanding(s);
    return s.id === paidTarget.id && outstanding !== null && outstanding !== 0;
  });
  // Display follows the CURRENT statement for the open target, not the
  // snapshot taken when the form was opened; the snapshot stays in
  // `paidTarget` so handleMarkPaid can still reject a changed balance.
  const displayPaidTarget = paidTarget
    ? statements.find((s) => s.id === paidTarget.id) ?? paidTarget
    : null;
  const displayPaidOutstanding = displayPaidTarget
    ? settlementOutstanding(displayPaidTarget)
    : null;
  useEffect(() => {
    if (targetId && !targetStillActionable) {
      pendingPaymentRef.current = null;
      setPaidTarget(null);
    }
  }, [targetId, targetStillActionable]);
  if (hook.forbidden) {
    return (
      <div
        role="alert"
        className="rounded-2xl border border-rose-900/60 bg-rose-950/40 p-6 text-rose-200 space-y-2"
      >
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-5 h-5" />
          <h1 className="font-bold">Not available</h1>
        </div>
        <p className="text-sm">
          Settlement statements are visible to the owner, brand roles and a branch's own
          owner. This account does not have access.
        </p>
      </div>
    );
  }

  const totals = settlementTotals(statements);
  const hasBlockedStatement = totals.blockedCount > 0;
  const blockedWarningParts = [
    totals.blockedPayablePaise > 0
      ? `${settlementMoney(totals.blockedPayablePaise)} payable blocked / unknown`
      : null,
    totals.blockedOwesBrandPaise > 0
      ? `${settlementMoney(totals.blockedOwesBrandPaise)} owed to brand blocked / unknown`
      : null,
  ].filter((part): part is string => part !== null);

  const handleExport = async () => {
    setIsExporting(true);
    try {
      const result = await downloadSettlementCsv({ monthKey });
      toast.success(`Exported ${result.filename}`);
    } catch (err) {
      toast.error('CSV export failed — nothing was saved.', {
        description: settlementErrorMessage(err),
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleGenerate = async (branchId: string) => {
    try {
      const statement = await hook.generate(branchId);
      if (statement) toast.success('Settlement statement generated.');
      else toast.success('Nothing is owed for that branch in this month.');
    } catch (err) {
      toast.error('Statement NOT generated — nothing was stored.', {
        description: settlementErrorMessage(err),
      });
    }
  };

  const handleMarkPaid = async () => {
    if (!paidTarget || !canMarkPaid) return;
    const markingId = paidTarget.id;
    // A stale form must never no-op silently: if the outstanding balance
    // changed (or the statement became blocked/settled) since the form was
    // opened, say so clearly, record nothing, and refresh the form target
    // so a retry uses the current balance.
    const current = statements.find((s) => s.id === paidTarget.id);
    const currentOutstanding = current ? settlementOutstanding(current) : null;
    const targetOutstanding = settlementOutstanding(paidTarget);
    if (
      !current ||
      currentOutstanding === null ||
      currentOutstanding === 0 ||
      currentOutstanding !== targetOutstanding
    ) {
      toast.error('Payment NOT recorded — the outstanding amount changed.', {
        description:
          'The balance changed since you opened this form. Review the updated amount and try again — nothing was recorded.',
      });
      if (current && currentOutstanding !== null && currentOutstanding !== 0) {
        setPaidTarget(current);
      }
      return;
    }
    const trimmed = reference.trim();
    if (!trimmed) {
      toast.error('A payment reference is required (bank UTR, cheque or voucher number).');
      return;
    }
    // The server refuses a paid date that is empty, not a real calendar date,
    // or in the future; reject it here with the same honesty instead of
    // spending a guaranteed-failed API call on it.
    const paidOnIsRealDate =
      /^\d{4}-\d{2}-\d{2}$/.test(paidOn) &&
      !Number.isNaN(Date.parse(`${paidOn}T00:00:00Z`)) &&
      new Date(`${paidOn}T00:00:00Z`).toISOString().slice(0, 10) === paidOn;
    if (!paidOnIsRealDate || paidOn > todayIso()) {
      toast.error('Enter a real paid date — today or earlier.', {
        description: 'Nothing was recorded. Pick the date the payment was actually made.',
      });
      return;
    }
    const outstanding = settlementOutstanding(paidTarget) ?? 0;
    // Exact rupees→paise conversion: `Number(...)*100` float-rounds sub-paise
    // input (1.005 → 100) and silently accepts malformed strings. The shared
    // parser rejects >2dp/zero/invalid instead.
    const settledPaise =
      amount.trim() === ''
        ? Math.abs(outstanding)
        : rupeesInputToPaise(amount);
    if (settledPaise === null || settledPaise <= 0) {
      toast.error('Enter the amount this payment is for, in rupees (max 2 decimals).');
      return;
    }
    // A payment larger than the outstanding balance (either direction: a
    // payout above what is owed, or a collect-back above the negative
    // balance) is refused by the server; say so before the API call instead
    // of letting it fail as a generic recording error.
    if (settledPaise > Math.abs(outstanding)) {
      toast.error(
        `That amount is more than the ${settlementMoney(Math.abs(outstanding))} outstanding — nothing was recorded.`,
        {
          description:
            'Enter the amount this payment is for, up to the outstanding balance (leave blank for the full balance).',
        },
      );
      return;
    }
    // The API is signed: a collect-back is negative, a payout positive.
    const settledNetPaise = settledPaise * (outstanding < 0 ? -1 : 1);
    try {
      await hook.markPaid({
        statementId: paidTarget.id,
        reference: trimmed,
        paidOn,
        settledNetPaise,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      toast.success('Payment recorded. No money was moved by this app.');
      pendingPaymentRef.current = null;
      setCancelArmed(false);
      // Close/clear ONLY the form this payment belonged to. A newer form the
      // operator opened mid-flight keeps its typed reference/note/amount.
      const stillSameForm = paidTargetIdRef.current === markingId;
      setPaidTarget((current) => (current && current.id === markingId ? null : current));
      if (stillSameForm) {
        paidTargetIdRef.current = null;
        setReference('');
        setNote('');
        setAmount('');
      }
    } catch (err) {
      // A 4xx verdict is a refusal (nothing recorded). A network/timeout/5xx
      // outcome could have committed before the response was lost, so it must
      // NOT be announced as "not recorded".
      const status = Number((err as { status?: unknown } | null)?.status);
      const certainRefusal = Number.isFinite(status) && status >= 400 && status < 500;
      if (certainRefusal) {
        toast.error('Payment NOT recorded - the statement is unchanged.', {
          description: settlementErrorMessage(err),
        });
      } else {
        toast.warning('Payment outcome UNCONFIRMED - check the statement before retrying.', {
          description: `${settlementErrorMessage(err)} The server may have committed the payment; reload the month and compare before re-entering it.`,
        });
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-accent">
            <Wallet className="w-5 h-5" />
            <h1 className="text-xl font-black text-white">Settlements</h1>
          </div>
          <p className="text-xs text-zinc-400 mt-1 max-w-2xl">
            Month-end statement per branch. Online money is collected centrally; cash and
            counter money stays with the branch, with cash &amp; counter UPI commission billed
            monthly. {SETTLEMENT_FEE_EXPLAINER}
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
              Month
            </span>
            <div className="flex items-center gap-2 rounded-xl bg-neutral-950 border border-neutral-800 px-3">
              <CalendarRange className="w-4 h-4 text-zinc-500" />
              <select
                value={monthKey}
                onChange={(e) => setMonthKey(e.target.value)}
                className="min-h-11 bg-transparent text-white text-xs font-semibold focus:outline-none"
              >
                {months.map((month) => (
                  <option key={month.monthKey} value={month.monthKey}>
                    {month.label}
                  </option>
                ))}
              </select>
            </div>
            <span className="text-[10px] text-zinc-500">
              Last 24 closed months. Older statements are on the server ledger only.
            </span>
          </label>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={isExporting}
            className="min-h-11 px-4 py-2 rounded-xl bg-neutral-900 border border-neutral-700 text-white text-xs font-bold hover:border-accent disabled:opacity-50 inline-flex items-center gap-2"
          >
            {isExporting ? <Spinner size="sm" /> : <ArrowDownToLine className="w-4 h-4" />}
            Export CSV
          </button>
        </div>
      </div>

      {/* A failed load is exclusive: !error && !loading gate every branch
          below, so the empty state (with Generate buttons) can never mask
          a load failure as "no statements". */}
      {hook.error ? (
        <div
          role="alert"
          className="rounded-2xl border border-amber-500/40 bg-amber-950/30 p-4 text-amber-200 text-xs space-y-2"
        >
          <p className="font-bold">Settlements could not be loaded</p>
          <p>{hook.error}</p>
          <button
            type="button"
            onClick={() => hook.refetch()}
            className="min-h-11 px-3 py-1.5 rounded-lg bg-amber-900/40 border border-amber-700 text-amber-100 font-bold inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        </div>
      ) : hook.isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner size="lg" />
        </div>
      ) : statements.length === 0 ? (
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900 p-6 text-sm text-zinc-300">
          <p className="font-bold text-white">No settlement statements for this month.</p>
          <p className="mt-1 text-zinc-400">
            Statements are generated on the 1st of the month for the month just ended.
            {canGenerate
              ? ' You can generate one for a branch below.'
              : ' Ask the brand owner to generate the month.'}
          </p>
          {canGenerate && (
            branchesError ? (
              <BranchListUnavailable
                compact
                className="mt-4"
                error={branchesErrorValue}
                onRetry={() => void refetchBranches()}
                retrying={branchesFetching}
              >
                A statement cannot be generated per branch until the outlet list loads.
              </BranchListUnavailable>
            ) : (
              <div className="mt-4 flex flex-wrap gap-2">
                {branches.map((branch) => (
                  <button
                    key={branch.id}
                    type="button"
                    onClick={() => void handleGenerate(branch.id)}
                    disabled={hook.isGenerating}
                    className="min-h-11 px-3 py-2 rounded-xl bg-accent text-white text-xs font-bold disabled:opacity-50"
                  >
                    Generate statement · {branch.name}
                  </button>
                ))}
              </div>
            )
          )}
        </div>
      ) : (
        <>
          <p className="lg:hidden text-[11px] text-zinc-500">
            Swipe the table sideways for all columns. Actions stay pinned on the right.
          </p>
          <div className="overflow-x-auto rounded-2xl border border-neutral-800">
          <table className="w-full min-w-[900px] text-left text-xs">
            <caption className="sr-only">
              Settlement statements for the selected month, one row per branch
            </caption>
            <thead className="bg-neutral-950 text-zinc-400 uppercase text-[10px] tracking-wider">
              <tr>
                <th scope="col" className="px-4 py-3">Branch</th>
                <th scope="col" className="px-4 py-3 text-right">Online collected</th>
                <th scope="col" className="px-4 py-3 text-right">Online refunds</th>
                <th scope="col" className="px-4 py-3 text-right">Online commission</th>
                <th scope="col" className="px-4 py-3 text-right">Net payable</th>
                <th scope="col" className="px-4 py-3">Paid</th>
                <th scope="col" className="sticky right-0 z-10 bg-neutral-950 px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800">
              {statements.map((statement) => {
                const outstanding = settlementOutstanding(statement);
                // M6: `branchOwes` is the server's authoritative sign of the
                // NET PAYABLE (before payments). A negative outstanding with
                // branchOwes false is a collect-back — the brand already paid
                // more than the revised net, so the BRANCH returns it — not a
                // month whose net payable was itself negative.
                const owesBrand = statement.branchOwes === true;
                const collectBack = outstanding !== null && outstanding < 0 && !owesBrand;
                const negativeNet = (outstanding ?? 0) < 0;
                // Split only when BOTH stored parts exist: a legacy statement
                // carries only the combined `platformFeePaise`.
                const hasCommissionSplit =
                  typeof statement.brandCommissionPaise === 'number' &&
                  typeof statement.brandCommissionGstPaise === 'number';
                // Confirmed model (2026-12-07): gateway fee and cash commission
                // are stored fields. Each is rendered only when the server sent
                // it, so an older statement claims nothing it does not have.
                const hasGatewayFee = typeof statement.gatewayFeePaise === 'number';
                const hasCashCommissionSplit =
                  typeof statement.cashCommissionPaise === 'number' &&
                  typeof statement.cashCommissionGstPaise === 'number';
                const hasCashCommissionTotal =
                  typeof statement.cashCommissionTotalPaise === 'number';
                // Informational arithmetic for visibility only — the payable
                // stays the server's outstanding (cash courier is already in it).
                const courierFeePaise = Number(statement.courierFeePaise ?? 0);
                const cashCourierFeePaise = Number(statement.cashCourierFeePaise ?? 0);
                const cashRefundedTotalPaise = Number(statement.cashRefundedTotalPaise ?? 0);
                const netCashHeldPaise = Math.max(
                  0,
                  (statement.cashCollectedPaise ?? 0) - cashRefundedTotalPaise,
                );
                return (
                  <React.Fragment key={statement.id}>
                    <tr className="align-top">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 font-bold text-white">
                          <Store className="w-4 h-4 text-zinc-500" />
                          {statement.branchName}
                        </div>
                        <div className="mt-1 text-[11px] text-zinc-500">
                          {statement.monthKey} · v{statement.version}
                          {statement.feeApplicable === false && statement.feeApplicableReason
                            ? ` · no fee: ${statement.feeApplicableReason}`
                            : ''}
                        </div>
                        <div className="mt-1 text-[11px] text-zinc-400">
                          Cash the branch holds: {settlementMoney(netCashHeldPaise)}
                          {` (${statement.cashOrders} completed`}
                          {statement.cashPendingOrders > 0
                            ? `, ${statement.cashPendingOrders} still open)`
                            : ')'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right text-zinc-200">
                        {settlementMoney(statement.onlineCollectedPaise)}
                        <div className="text-[11px] text-zinc-500">
                          net {settlementMoney(statement.onlineNetPaise)} · {statement.onlineOrders} order
                          {statement.onlineOrders === 1 ? '' : 's'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right text-zinc-300">
                        {settlementMoney(statement.onlineRefundedPaise)}
                      </td>
                      <td className="px-4 py-3 text-right text-zinc-200">
                        {settlementMoney(statement.platformFeePaise)}
                      </td>
                      <td className={`px-4 py-3 text-right font-black ${outstanding === null ? 'text-amber-300' : negativeNet ? 'text-rose-300' : 'text-emerald-300'}`}>
                        {outstanding === null ? 'Blocked' : settlementMoney(outstanding)}
                        <div className="text-[11px] font-semibold text-zinc-400">
                          {settlementNetLabel(statement)}
                        </div>
                        {outstanding === null && Number(statement.unresolvedCaptures ?? 0) > 0 && (
                          <div className="text-[11px] font-semibold text-amber-300">
                            {statement.unresolvedCaptures} capture
                            {Number(statement.unresolvedCaptures) === 1 ? '' : 's'} need brand review
                          </div>
                        )}
                        {outstanding === null && statement.ordersTruncated === true && (
                          <div className="text-[11px] font-semibold text-amber-300">
                            Order scan truncated — amount unknown
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-zinc-300">
                        {settlementPaidLabel(statement)}
                        {statement.paidAtMs ? (
                          <div className="text-[11px] text-zinc-500">
                            {settlementDateLabel(statement.paidAtMs)}
                          </div>
                        ) : null}
                      </td>
                      <td className="sticky right-0 z-10 bg-neutral-950 px-4 py-3">
                        <div className="flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setExpandedId(expandedId === statement.id ? null : statement.id)}
                            aria-expanded={expandedId === statement.id}
                            className="min-h-11 px-3 py-2 rounded-lg bg-neutral-900 border border-neutral-700 text-zinc-200 font-bold"
                          >
                            {expandedId === statement.id ? 'Hide' : 'Details'}
                          </button>
                          {canMarkPaid && outstanding !== null && outstanding !== 0 && (
                            <button
                              type="button"
                              onClick={(e) => openPaymentForm(statement, e.currentTarget)}
                              className="min-h-11 px-3 py-2 rounded-lg bg-accent text-white font-bold"
                            >
                              Mark as paid
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {expandedId === statement.id && (
                      <tr className="bg-neutral-950/60">
                        <td colSpan={7} className="px-4 py-4">
                          <div className="grid gap-4 lg:grid-cols-3">
                            <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-3">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                                Online money
                              </p>
                              <ul className="mt-2 space-y-1 text-zinc-200">
                                <li className="flex justify-between gap-3">
                                  <span>Collected (Razorpay)</span>
                                  <span className="font-semibold">{settlementMoney(statement.onlineCollectedPaise)}</span>
                                </li>
                                <li className="flex justify-between gap-3">
                                  <span>Refunded</span>
                                  <span className="font-semibold">-{settlementMoney(statement.onlineRefundedPaise)}</span>
                                </li>
                                <li className="flex justify-between gap-3 border-t border-neutral-800 pt-1">
                                  <span>Online net</span>
                                  <span className="font-black">{settlementMoney(statement.onlineNetPaise)}</span>
                                </li>
                                {courierFeePaise > 0 && (
                                  <li className="flex justify-between gap-3">
                                    <span>Customer courier fee retained</span>
                                    <span className="font-semibold">{settlementMoney(courierFeePaise)}</span>
                                  </li>
                                )}
                                {cashCourierFeePaise > 0 && (
                                  <li className="flex justify-between gap-3">
                                    <span>Cash courier recovered</span>
                                    <span className="font-semibold">{settlementMoney(cashCourierFeePaise)}</span>
                                  </li>
                                )}
                              </ul>
                            </div>

                            <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-3">
                              <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                                Cash the branch holds
                                <Info className="w-3 h-3" aria-hidden="true" />
                              </p>
                              <ul className="mt-2 space-y-1 text-zinc-200">
                                <li className="flex justify-between gap-3">
                                  <span>Cash collected (gross)</span>
                                  <span className="font-semibold">{settlementMoney(statement.cashCollectedPaise)}</span>
                                </li>
                                {cashRefundedTotalPaise > 0 && (
                                  <li className="flex justify-between gap-3">
                                    <span>Cash handed back to customers</span>
                                    <span className="font-semibold">-{settlementMoney(cashRefundedTotalPaise)}</span>
                                  </li>
                                )}
                                <li className="flex justify-between gap-3">
                                  <span>Cash the branch holds</span>
                                  <span className="font-semibold">{settlementMoney(netCashHeldPaise)}</span>
                                </li>
                                <li className="flex justify-between gap-3">
                                  <span>Orders count</span>
                                  <span className="font-semibold">{statement.cashOrders}</span>
                                </li>
                                <li className="flex justify-between gap-3">
                                  <span>Counter UPI (not cash)</span>
                                  <span className="font-semibold">{settlementMoney(statement.branchUpiCollectedPaise ?? 0)}</span>
                                </li>
                                {statement.cashPendingOrders > 0 && (
                                  <li className="flex justify-between gap-3 text-amber-300">
                                    <span>Still open (not yet in hand)</span>
                                    <span className="font-semibold">{statement.cashPendingOrders}</span>
                                  </li>
                                )}
                              </ul>
                              <p className="mt-2 text-[11px] text-zinc-500">
                                Cash and counter-UPI money stays with the branch. Completed cash
                                and counter-UPI sales carry a 5% commission plus 18% GST billed
                                in this statement, so it is never added to the payable here; the
                                courier fee on a completed cash delivery is recovered
                                separately.
                              </p>
                            </div>

                            <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-3">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                                Commission, fees and GST
                              </p>
                              <ul className="mt-2 space-y-1 text-zinc-200">
                                {hasGatewayFee && (
                                  <li className="flex justify-between gap-3">
                                    <span>Gateway fee (2.36%)</span>
                                    <span className="font-semibold">
                                      {settlementMoney(statement.gatewayFeePaise)}
                                    </span>
                                  </li>
                                )}
                                {hasCommissionSplit ? (
                                  <>
                                    <li className="flex justify-between gap-3">
                                      <span>Online commission (5%)</span>
                                      <span className="font-semibold">{settlementMoney(statement.brandCommissionPaise)}</span>
                                    </li>
                                    <li className="flex justify-between gap-3">
                                      <span>GST on online commission (18%)</span>
                                      <span className="font-semibold">{settlementMoney(statement.brandCommissionGstPaise)}</span>
                                    </li>
                                  </>
                                ) : (
                                  <li className="flex justify-between gap-3">
                                    <span>Online commission + GST</span>
                                    <span className="font-semibold">{settlementMoney(statement.platformFeePaise)}</span>
                                  </li>
                                )}
                                {hasCashCommissionSplit ? (
                                  <>
                                    <li className="flex justify-between gap-3">
                                      <span>Cash &amp; counter UPI commission (5%)</span>
                                      <span className="font-semibold">
                                        {settlementMoney(statement.cashCommissionPaise)}
                                      </span>
                                    </li>
                                    <li className="flex justify-between gap-3">
                                      <span>GST on cash &amp; counter UPI commission (18%)</span>
                                      <span className="font-semibold">
                                        {settlementMoney(statement.cashCommissionGstPaise)}
                                      </span>
                                    </li>
                                  </>
                                ) : hasCashCommissionTotal ? (
                                  <li className="flex justify-between gap-3">
                                    <span>Cash &amp; counter UPI commission (5% + GST)</span>
                                    <span className="font-semibold">
                                      {settlementMoney(statement.cashCommissionTotalPaise)}
                                    </span>
                                  </li>
                                ) : null}
                                {typeof statement.netAdjustmentPaise === 'number' && statement.netAdjustmentPaise !== 0 && (
                                  <li className="flex justify-between gap-3 text-amber-300">
                                    <span>Correction vs v{Math.max(1, statement.version - 1)}</span>
                                    <span className="font-semibold">
                                      {statement.netAdjustmentPaise < 0 ? '-' : '+'}
                                      {settlementMoney(Math.abs(statement.netAdjustmentPaise))}
                                    </span>
                                  </li>
                                )}
                                <li className="flex justify-between gap-3 border-t border-neutral-800 pt-1">
                                  <span className="font-bold">Net payable</span>
                                  <span className={`font-black ${outstanding === null ? 'text-amber-300' : negativeNet ? 'text-rose-300' : 'text-emerald-300'}`}>
                                    {outstanding === null ? 'Blocked' : settlementMoney(outstanding)}
                                  </span>
                                </li>
                                {outstanding === null ? (
                                  <li className="flex justify-between gap-3 text-amber-300">
                                    <span>Balance owed</span>
                                    <span className="font-bold">Blocked — amount unknown</span>
                                  </li>
                                ) : owesBrand && (
                                  <li className="flex justify-between gap-3 text-rose-300">
                                    <span>Branch owes brand</span>
                                    <span className="font-bold">{settlementMoney(settlementAmountDue(statement))}</span>
                                  </li>
                                )}
                                {collectBack && (
                                  <li className="flex justify-between gap-3 text-amber-300">
                                    <span>Collect-back: brand paid above the revised net — branch returns this amount</span>
                                    <span className="font-bold">{settlementMoney(Math.abs(outstanding ?? 0))}</span>
                                  </li>
                                )}
                              </ul>
                              {typeof statement.cashCommissionBasePaise === 'number' &&
                                statement.cashCommissionBasePaise > 0 && (
                                  <p className="mt-2 text-[11px] text-zinc-500">
                                    Cash &amp; counter UPI commission is billed on{' '}
                                    {settlementMoney(statement.cashCommissionBasePaise)} of pre-GST
                                    completed cash and counter-UPI sales.
                                  </p>
                                )}
                              {outstanding === null && Number(statement.unresolvedCaptures ?? 0) > 0 && (
                                <p className="mt-2 text-[11px] font-semibold text-amber-300">
                                  {statement.unresolvedCaptures} online capture
                                  {Number(statement.unresolvedCaptures) === 1 ? '' : 's'} still need the
                                  brand team to confirm the money, so this month cannot be paid yet.
                                </p>
                              )}
                              {statement.feeNote && (
                                <p className="mt-2 text-[11px] text-zinc-500">{statement.feeNote}</p>
                              )}
                            </div>
                          </div>

                          {Array.isArray(statement.notes) && statement.notes.length > 0 && (
                            <ul className="mt-3 list-disc pl-5 text-[11px] text-amber-300">
                              {statement.notes.map((entry) => (
                                <li key={entry}>{entry}</li>
                              ))}
                            </ul>
                          )}

                          {Array.isArray(statement.payments) && statement.payments.length > 0 && (
                            <div className="mt-3 rounded-xl border border-neutral-800 bg-neutral-900 p-3">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                                Recorded payments
                              </p>
                              <ul className="mt-2 space-y-1 text-zinc-200">
                                {statement.payments.map((payment, index) => (
                                  <li key={`${payment.reference}-${payment.paidAtMs}-${index}`} className="flex flex-wrap justify-between gap-2">
                                    <span>
                                      {settlementDateLabel(payment.paidAtMs)} · {payment.reference}
                                    </span>
                                    <span className="font-semibold" data-testid="recorded-payment-amount">
                                      {settlementMoney(payment.settledNetPaise)}
                                    </span>
                                    <span className="text-zinc-500">
                                      {payment.recordedByEmail || payment.recordedBy}
                                      {payment.note ? ` · ${payment.note}` : ''}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
            {brandWide && (
              <tfoot className="bg-neutral-950 text-zinc-300 font-bold">
                <tr>
                  <td className="px-4 py-3">
                    All branches · {totals.branchCount}
                    <div className="text-[11px] font-normal text-zinc-500">
                      {totals.unpaidCount} unpaid · {totals.paidCount} paid
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {settlementMoney(totals.onlineCollectedPaise)}
                    <div className="text-[11px] font-normal text-zinc-500">
                      net {settlementMoney(totals.onlineNetPaise)}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right">{settlementMoney(totals.onlineRefundedPaise)}</td>
                  <td className="px-4 py-3 text-right">{settlementMoney(totals.feePaise)}</td>
                  <td className="px-4 py-3 text-right">
                    {settlementMoney(totals.payableToBranchesPaise)}
                    <div className="text-[11px] font-normal text-rose-300">
                      {`Owes brand ${settlementMoney(totals.owesBrandPaise)}`}
                      {hasBlockedStatement && (
                        <div>
                          {blockedWarningParts.join(' · ') || 'blocked / unknown'}
                        </div>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3"></td>
                  <td className="px-4 py-3"></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        </>
      )}

      {/* Mark as paid — evidence only */}
      {paidTarget && (
        <div
          ref={paymentFormRef}
          role="group"
          aria-labelledby="record-payment-title"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === 'Escape') requestCancel();
          }}
          className="rounded-2xl border border-neutral-800 bg-neutral-900 p-5 space-y-4 scroll-mt-24"
        >
          <div className="flex items-center gap-2">
            <IndianRupee className="w-4 h-4 text-accent" />
            <h2 id="record-payment-title" className="font-bold text-white">
              Record payment · {displayPaidTarget?.branchName} · {settlementMoney(displayPaidOutstanding)}
            </h2>
          </div>
          <p className="text-xs text-zinc-400">
            This records evidence of a payment you made outside the app. It moves no money
            and changes no amount on the statement.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                Payment reference
              </span>
              <input
                ref={referenceInputRef}
                type="text"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                maxLength={120}
                placeholder="Bank UTR / cheque / voucher number"
                className="min-h-11 rounded-xl bg-neutral-950 border border-neutral-700 px-3 text-white text-xs focus:outline-none focus:border-accent"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                Date paid (IST)
              </span>
              <input
                type="date"
                max={todayIso()}
                value={paidOn}
                onChange={(e) => setPaidOn(e.target.value)}
                className="min-h-11 rounded-xl bg-neutral-950 border border-neutral-700 px-3 text-white text-xs focus:outline-none focus:border-accent"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                Actual amount (₹)
              </span>
              <input
                type="number"
                inputMode="decimal"
                min={0.01}
                max={(Math.abs(displayPaidOutstanding ?? 0) / 100).toFixed(2)}
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={(Math.abs(displayPaidOutstanding ?? 0) / 100).toFixed(2)}
                className="min-h-11 rounded-xl bg-neutral-950 border border-neutral-700 px-3 text-white text-xs focus:outline-none focus:border-accent"
              />
              <span className="text-[11px] text-zinc-500">
                Leave blank to record the full outstanding balance.
              </span>
            </label>
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                Note (optional)
              </span>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={500}
                placeholder="e.g. part payout, balance next week"
                className="min-h-11 rounded-xl bg-neutral-950 border border-neutral-700 px-3 text-white text-xs focus:outline-none focus:border-accent"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleMarkPaid()}
              disabled={hook.isMarkingPaid}
              className="min-h-11 px-4 py-2 rounded-xl bg-accent text-white font-bold text-xs disabled:opacity-50 inline-flex items-center gap-2"
            >
              {hook.isMarkingPaid ? <Spinner size="sm" /> : <CheckCircle2 className="w-4 h-4" />}
              Record payment
            </button>
            {cancelArmed ? (
              <>
                <p role="status" className="w-full text-[11px] font-semibold text-amber-300">
                  Your reference, date, amount and note will be discarded. Nothing has been
                  recorded.
                </p>
                <button
                  type="button"
                  onClick={confirmDiscard}
                  className="min-h-11 px-4 py-2 rounded-xl bg-rose-700 text-white font-bold text-xs"
                >
                  Discard entry
                </button>
                <button
                  type="button"
                  onClick={keepEditing}
                  className="min-h-11 px-4 py-2 rounded-xl bg-neutral-800 text-zinc-200 font-bold text-xs"
                >
                  Keep editing
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={requestCancel}
                className="min-h-11 px-4 py-2 rounded-xl bg-neutral-800 text-zinc-200 font-bold text-xs"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}

      {canGenerate && !hook.error && statements.length > 0 && (
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 p-4">
          <p className="text-xs font-bold text-zinc-300">
            Generate a new version
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">
            A regeneration never overwrites history: it stores the next version of the
            statement.
          </p>
          {branchesError ? (
            <BranchListUnavailable
              compact
              className="mt-3"
              error={branchesErrorValue}
              onRetry={() => void refetchBranches()}
              retrying={branchesFetching}
            >
              A new statement version cannot be generated per branch until the
              outlet list loads.
            </BranchListUnavailable>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {branches.map((branch) => (
                <button
                  key={branch.id}
                  type="button"
                  onClick={() => void handleGenerate(branch.id)}
                  disabled={hook.isGenerating}
                  className="min-h-11 px-3 py-2 rounded-xl bg-neutral-950 border border-neutral-700 text-white text-xs font-bold disabled:opacity-50"
                >
                  {branch.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default SettlementsPage;
