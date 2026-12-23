import React, { useState, useEffect, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { motion, AnimatePresence, MotionConfig } from "motion/react";
import {
  RefreshCw,
  AlertTriangle,
  X,
  AlertCircle,
  Download,
  Info,
  AlertOctagon,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { StatusBadge } from "../components/Badges";
import { ConfirmDialog } from "../components/Utilities";
import { RefundDetails } from "./paymentsData";
import { loadRefundsFromServer } from "./refundsData";
import { exportToCsv } from "@/utils/exportCsv";
import {
  isCounterReturnMethodConflict,
  partnerFunctionsApi,
  type CounterReturnMethod,
} from "@/services/partnerFunctionsApi";
import { releaseRefundThroughApi } from "../services/refundRelease";
import {
  filterRefunds,
  getRefundRowActions,
  calculateRefundMetrics,
  getWithdrawReasonExplanation,
  paiseToRupeesInputValue,
  rupeesInputToPaise,
  type RefundTab,
} from "./refundsView";
import { checkRefundReleaseReadiness } from "../services/adminRefundContract";
import { displayOperatorName } from "../services/operatorIdentity";
import { useAdmin } from "../hooks/useAdmin";
import {
  canReleaseRefund,
  canRejectRefund,
  canRetryRefund,
} from "./refundRoles";
import { useDialogFocusTrap } from "@/components/ui/useDialogFocusTrap";
import { demoFixturesAllowed } from "../demoSurface";
import { toast } from "sonner";

/**
 * The server reports a possibly-money-moved refund failure with code
 * REFUND_RECONCILIATION_REQUIRED (claim retained — see classifyRefundFailure
 * in functions razorpay.service.ts). releaseRefundThroughApi surfaces only
 * the message string, so match the code/message text both ways. Never call
 * such a failure "no money moved".
 */
export function isUncertainRefundError(err: unknown): boolean {
  const text =
    typeof err === "string"
      ? err
      : err && typeof err === "object" && "message" in err
        ? String((err as { message?: unknown }).message ?? "")
        : "";
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  return (
    code === "REFUND_RECONCILIATION_REQUIRED" ||
    /REFUND_RECONCILIATION_REQUIRED|outcome (is )?uncertain|reconcile before issuing another refund/i.test(
      text,
    )
  );
}

export interface AdminRefundsPageProps {
  initialRefunds?: RefundDetails[];
  initialStreamError?: string | null;
}

/**
 * Rupee figure for a metric card. An unknown volume (a bucket containing a
 * row with no specified amount) reads "Unknown" — never a partial ₹ sum and
 * never ₹0.
 */
function moneyVolume(value: number | null): string {
  return value === null
    ? "Unknown"
    : `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
}

export const AdminRefundsPage: React.FC<AdminRefundsPageProps> = ({
  initialRefunds,
  initialStreamError = null,
}) => {
  const { role } = useAdmin();

  // The payment-detail route is a demo fixture board with no live source. In a
  // production bundle it renders an unavailable notice, so sending an operator
  // there from a real refund row would dead-end reconciliation. DEV keeps the
  // fixture inspection link.
  const paymentDetailFixturesAvailable = demoFixturesAllowed(import.meta.env.PROD);

  // Server-ledger state. EVERY role — brand included — reads the same
  // branch-scoped POST /refunds/list projection; there is no Firestore
  // subscription for refunds any more (rules deny it to branch staff).
  const [refunds, setRefunds] = useState<RefundDetails[]>(initialRefunds || []);
  const [streamError, setStreamError] = useState<string | null>(
    initialStreamError,
  );
  // Paging state: the loader follows server pages, but its safety bound can
  // still stop short — then the ledger is truncated and the resume cursor is
  // kept so staff can load the remainder instead of trusting a partial total.
  const [ledgerNextCursor, setLedgerNextCursor] = useState<string | null>(null);
  const [ledgerTruncated, setLedgerTruncated] = useState(false);
  const [isLoadingMoreRefunds, setIsLoadingMoreRefunds] = useState(false);
  // Bumping this re-reads the ledger after a server-confirmed return.
  const [ledgerRefreshKey, setLedgerRefreshKey] = useState(0);
  useEffect(() => {
    if (initialRefunds) return;
    let cancelled = false;
    void (async () => {
      try {
        const result = await loadRefundsFromServer({ limit: 200 });
        if (cancelled) return;
        setRefunds(result.refunds);
        setLedgerNextCursor(result.nextCursor);
        setLedgerTruncated(result.truncated);
        setStreamError(null);
      } catch (err) {
        if (cancelled) return;
        console.error("Refund ledger request failed:", err);
        const msg =
          err instanceof Error
            ? err.message
            : "Failed to load the refund ledger.";
        setStreamError(msg);
        toast.error("Failed to load the refund ledger.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialRefunds, ledgerRefreshKey]);

  const handleLoadMoreRefunds = async () => {
    if (!ledgerNextCursor || isLoadingMoreRefunds) return;
    setIsLoadingMoreRefunds(true);
    try {
      const result = await loadRefundsFromServer({ limit: 200, cursor: ledgerNextCursor });
      setRefunds((current) => {
        const seen = new Set(current.map((row) => row.id));
        return [...current, ...result.refunds.filter((row) => !seen.has(row.id))];
      });
      setLedgerNextCursor(result.nextCursor);
      setLedgerTruncated(result.truncated);
    } catch (err) {
      toast.error("Failed to load more refunds.", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsLoadingMoreRefunds(false);
    }
  };

  // UI state
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<RefundTab>("ALL");

  // Modal states
  const [approvingRefund, setApprovingRefund] = useState<RefundDetails | null>(
    null,
  );
  const [rejectingRefund, setRejectingRefund] = useState<RefundDetails | null>(
    null,
  );
  const [rejectionReason, setRejectionReason] = useState("");
  // A11Y-07: the reason is required, so its failure must live on the field (and
  // survive a screen reader that never hears the toast). The error text stays
  // mounted so `aria-describedby` always resolves.
  const [rejectionReasonError, setRejectionReasonError] = useState<
    string | null
  >(null);
  const rejectionReasonRef = useRef<HTMLTextAreaElement>(null);
  // Loop 5/120: server release in flight — blocks double-submit of the
  // money action (double POST is safe server-side too: idempotent per order).
  const [isReleasing, setIsReleasing] = useState(false);
  const [isSubmittingRejection, setIsSubmittingRejection] = useState(false);
  // Counter-return drafts are per row: amount typed in rupees (converted to
  // integer paise exactly once on submit, like every other figure here), the
  // tender actually handed over, and an optional note. `method` starts empty:
  // the operator must consciously choose UPI or cash before anything is written.
  const [counterReturnDrafts, setCounterReturnDrafts] = useState<
    Record<
      string,
      { amountRupees: string; note: string; method: "" | "upi" | "cash" }
    >
  >({});
  const [submittingCounterReturn, setSubmittingCounterReturn] = useState<
    string | null
  >(null);

  // Mirror of the open dialog so an in-flight rejection can tell whether
  // its late success still belongs to the dialog on screen. Closing or
  // reopening a different refund during the POST must not let the stale
  // success wipe the new dialog (or the reason typed into it).
  const rejectingRefundRef = useRef<RefundDetails | null>(null);
  useEffect(() => {
    rejectingRefundRef.current = rejectingRefund;
  }, [rejectingRefund]);

  const closeRejectDialog = () => {
    if (isSubmittingRejection) return;
    rejectingRefundRef.current = null;
    setRejectingRefund(null);
    setRejectionReason("");
    setRejectionReasonError(null);
  };

  const openRejectDialog = (refund: RefundDetails) => {
    // A counter return already in flight for this row is a disposition of
    // the same money: opening Reject now would race two server decisions
    // (markCounterReturn vs disposeRefund) against one refund.
    if (submittingCounterReturn === refund.id) {
      toast.error(
        "A counter return is being recorded for this refund — wait for it to finish before rejecting.",
      );
      return;
    }
    rejectingRefundRef.current = refund;
    setRejectionReason("");
    setRejectionReasonError(null);
    setRejectingRefund(refund);
  };

  // A11Y-05: the reject-refund dialog is a modal money/decision surface —
  // trap Tab inside it and close on Escape (unless a rejection is in flight).
  const rejectDialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: rejectingRefund !== null,
    onEscape: closeRejectDialog,
  });

  // RBAC checks — canonical Firestore roles only, matching the server gates
  // (functions/src/index.ts: /payments/refund + /refunds/dispose). The previous
  // comparisons used display strings ("Developer"/"Finance") that never equal a
  // canonical role, so every action was denied. Both predicates fail closed.
  const canRelease = canReleaseRefund(role);
  const canRetry = canRetryRefund(role);
  const canReject = canRejectRefund(role);

  // Filter Refunds
  const filteredRefunds = useMemo(() => {
    return filterRefunds(refunds, { activeTab, searchQuery });
  }, [refunds, searchQuery, activeTab]);

  // Aggregate metrics are overall-ledger claims ("TOTAL REFUNDS", "overall
  // claims filed"), so they must be computed from the full loaded refunds
  // list — never from filteredRefunds, or a tab/search would silently turn
  // the totals into subset figures. (Excludes UNKNOWN/WITHDRAWN amounts.)
  const metrics = useMemo(() => {
    return calculateRefundMetrics(refunds);
  }, [refunds]);

  // Handlers
  // Loop 5/120: approve = REAL server release (POST /payments/refund,
  // staff-only, idempotent). The old local-only mutation claimed money moved
  // while Razorpay + Firestore stayed untouched — never again.
  //
  // Both Approve and Retry route through releaseRefundThroughApi, which
  // re-checks readiness (status, gateway id, amount, exact-id key) and exits
  // before any network call when the row is not releasable.
  const releaseRefundServer = async (r: RefundDetails): Promise<boolean> => {
    const outcome = await releaseRefundThroughApi(r);

    if (!outcome.ok) {
      if (outcome.disabledReason) {
        toast.error("Refund release blocked — no money moved.", {
          description: outcome.disabledReason,
        });
      } else if (isUncertainRefundError(outcome.error)) {
        toast.error("Refund release outcome uncertain — reconcile before retrying.", {
          description: outcome.error,
        });
      } else {
        toast.error("Refund release failed — no money moved.", {
          description: outcome.error,
        });
      }
      return false;
    }

    toast.success(
      `Refund released via Razorpay${outcome.reused ? " (already processed — idempotent replay)" : ""}.`,
      { description: `Refund ID: ${outcome.id ?? r.id}` },
    );
    // The ledger row is a one-shot read; without this the row keeps rendering
    // PENDING with live Approve/Reject controls after a successful release.
    setLedgerRefreshKey((key) => key + 1);
    return true;
  };

  const handleApproveRelease = async () => {
    if (!approvingRefund || isReleasing) return;

    if (!canRelease) {
      toast.error(
        "Access Denied: Your administrative role is unauthorized to release refund payouts.",
      );
      setApprovingRefund(null);
      return;
    }

    // The dialog holds the row captured at click time; a ledger reload may
    // have corrected its amount/state since. Release the CURRENT row, never a
    // stale snapshot.
    const fresh = refunds.find((row) => row.id === approvingRefund.id);
    if (!fresh) {
      toast.error("Refund release blocked - the row is no longer in the ledger.", {
        description: "Reload the ledger before acting; nothing was released.",
      });
      setApprovingRefund(null);
      return;
    }
    if (fresh !== approvingRefund) setApprovingRefund(fresh);

    const readiness = checkRefundReleaseReadiness(fresh);
    if (!readiness.canRelease) {
      toast.error("Refund release blocked - no money moved.", {
        description: readiness.disabledReason,
      });
      setApprovingRefund(null);
      return;
    }

    setIsReleasing(true);
    try {
      const ok = await releaseRefundServer(fresh);
      if (ok) setApprovingRefund(null);
    } finally {
      setIsReleasing(false);
    }
  };

  const handleRejectRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingRefund || isSubmittingRejection) return;

    if (!canReject) {
      toast.error(
        "Access Denied: Your administrative role is unauthorized to reject refunds.",
      );
      closeRejectDialog();
      return;
    }

    if (!rejectionReason.trim()) {
      // A11Y-07: point at the field itself — aria-invalid + a persistent
      // describedby error + focus. The toast stays as a supplement for
      // operators who are not in the dialog.
      const message = "Please supply a reason for rejection.";
      setRejectionReasonError(message);
      rejectionReasonRef.current?.focus();
      toast.error(message);
      return;
    }
    setRejectionReasonError(null);

    // Loop 7/120: rejection records server-side via POST /refunds/dispose
    // (closes the Loop 5 carryover). Loud failure, dialog stays open.
    const target = rejectingRefund;
    // Defense in depth behind the disabled Reject control: never let a
    // rejection POST race a same-row counter return already in flight.
    if (submittingCounterReturn === target.id) {
      toast.error(
        "A counter return is being recorded for this refund — wait for it to finish before rejecting.",
      );
      return;
    }
    setIsSubmittingRejection(true);
    try {
      const res = await partnerFunctionsApi.disposeRefund({
        refundId: target.id,
        reason: rejectionReason.trim(),
      });
      // Ignore the dialog-state half of a late success for a different
      // refund: the operator may have closed this dialog and opened another
      // one while the POST was in flight, and that dialog (and its reason)
      // is theirs. The server record still succeeded, so toast + refresh.
      if (rejectingRefundRef.current?.id === target.id) {
        rejectingRefundRef.current = null;
        setRejectingRefund(null);
        setRejectionReason("");
        setRejectionReasonError(null);
      }
      toast.success(`Refund request ${res.id} rejected and recorded.`);
      // Same one-shot ledger as release: reload so the rejected row stops
      // showing live Approve/Reject controls.
      setLedgerRefreshKey((key) => key + 1);
    } catch (err) {
      toast.error("Rejection was not recorded — no change was made.", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsSubmittingRejection(false);
    }
  };

  // Loop 5/120: retry = re-attempt the REAL server release (idempotent —
  // an already-processed order replays the stored refund instead of double-paying).
  const handleRetryRefund = async (refundId: string) => {
    if (!canRetry) {
      toast.error(
        "Access Denied: Your administrative role is unauthorized to retry refund payouts.",
      );
      return;
    }

    const target = refunds.find((r) => r.id === refundId);
    if (!target) {
      toast.error("Refund row not found — refresh the live stream and retry.");
      return;
    }
    if (isReleasing) return;
    setIsReleasing(true);
    try {
      await releaseRefundServer(target);
    } finally {
      setIsReleasing(false);
    }
  };

  // A till refund is closed by recording the money actually returned at the
  // counter. The server owns the balance check and idempotency; this handler
  // only reflects its response, never a guessed local success.
  const handleMarkCounterReturn = async (
    refund: RefundDetails,
    draft: {
      amountRupees: string;
      note: string;
      method: "" | CounterReturnMethod;
    },
    outstandingBeforePaise: number | null,
  ) => {
    if (!getRefundRowActions(refund).isOpenCounterReturn) {
      toast.error(
        "This refund is not a counter-return review — nothing was recorded.",
      );
      return;
    }
    if (outstandingBeforePaise == null) {
      toast.error(
        "Outstanding balance is unknown — nothing was recorded. Refresh the live ledger and retry.",
      );
      return;
    }
    if (submittingCounterReturn) return;
    // Mirror guard: a rejection already in flight for this row must win the
    // disposition race, not a second counter-return POST behind it.
    if (
      isSubmittingRejection &&
      rejectingRefundRef.current?.id === refund.id
    ) {
      toast.error(
        "A rejection is being recorded for this refund — nothing was recorded.",
      );
      return;
    }
    // The customer's chosen tender is a required decision, not a default.
    if (draft.method !== "upi" && draft.method !== "cash") {
      toast.error("Choose how the money was returned — nothing was recorded.");
      return;
    }
    // The operator types rupees; convert to paise here, once, exactly.
    const returnedPaise = rupeesInputToPaise(draft.amountRupees);
    if (returnedPaise == null) {
      toast.error(
        "Enter a positive amount in rupees (for example 500 or 500.50) — nothing was recorded.",
      );
      return;
    }
    if (draft.note.length > 200) {
      toast.error(
        "Counter return note must be at most 200 characters — nothing was recorded.",
      );
      return;
    }

    setSubmittingCounterReturn(refund.id);
    try {
      const result = await partnerFunctionsApi.markCounterReturn({
        refundId: refund.id,
        outstandingBeforePaise,
        returnedPaise,
        method: draft.method,
        ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
      });
      setRefunds((current) =>
        current.map((row) =>
          row.id === result.refundId
            ? {
                ...row,
                counterReturn: {
                  returnedPaise: result.returnedPaise,
                  outstandingBeforePaise: result.outstandingBeforePaise,
                  outstandingPaise: result.outstandingPaise,
                  fullyReturned: result.fullyReturned,
                  returnMethod: result.returnMethod,
                },
              }
            : row,
        ),
      );
      toast.success(
        result.fullyReturned
          ? `Counter return recorded in full — ₹${(result.outstandingPaise / 100).toFixed(2)} outstanding.`
          : `Counter return recorded — ₹${(result.outstandingPaise / 100).toFixed(2)} still outstanding.`,
        {
          description: `Latest return ₹${(result.returnedPaise / 100).toFixed(2)} at the counter · Order ${result.orderId}`,
        },
      );
      // Drop the stale draft so the next attempt pre-fills from the server's
      // refreshed balance, not the amount typed for the previous attempt.
      setCounterReturnDrafts((current) => {
        const next = { ...current };
        delete next[result.refundId];
        return next;
      });
      setLedgerRefreshKey((key) => key + 1);
    } catch (err) {
      if (isCounterReturnMethodConflict(err)) {
        // Cumulative state is unchanged but the tender is contested. The row
        // must come from the server again — never mark it complete locally.
        toast.error(
          "This refund was already recorded with a different payment method.",
          {
            description:
              "The row changed on the server. Review the refreshed record before retrying.",
          },
        );
        setLedgerRefreshKey((key) => key + 1);
      } else {
        toast.error("Counter return was not recorded — no change was made.", {
          description: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      setSubmittingCounterReturn(null);
    }
  };

  const handleDownloadReport = () => {
    if (refunds.length === 0) {
      toast.error("No refund rows to export.");
      return;
    }
    // Shared encoder: doubles embedded quotes AND neutralizes spreadsheet
    // formula injection (a customer name or reason starting with = + - @).
    exportToCsv("burgonomics-refunds-ledger", refunds, [
      { header: "Refund ID", accessor: (r) => r.id },
      { header: "Payment ID", accessor: (r) => r.paymentId },
      { header: "Order Reference", accessor: (r) => r.orderId },
      { header: "Customer Name", accessor: (r) => r.customerName },
      { header: "Store Name", accessor: (r) => r.storeName },
      {
        header: "Amount",
        accessor: (r) =>
          r.amountPaise != null
            ? `₹${(r.amountPaise / 100).toFixed(2)}`
            : "Unspecified",
      },
      { header: "Reason", accessor: (r) => r.reason },
      { header: "Status", accessor: (r) => r.status },
      { header: "Processed By", accessor: (r) => r.processedBy },
      { header: "Timestamp", accessor: (r) => r.createdAt },
    ]);
  };

  return (
    <MotionConfig reducedMotion="user">
    <div className="space-y-6 font-sans text-xs">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <PageHeader
          title="Refund Clearance Terminal"
          description={
            canRelease
              ? "Refund requests. Release or reject payouts and record the reason."
              : "Refund requests. Your role has read-only access to payout release and rejection."
          }
          breadcrumbs={[{ label: "Refunds Center" }]}
        />

        <div className="flex gap-2 self-start md:self-center">
          <AdminButton
            variant="outline"
            size="sm"
            onClick={handleDownloadReport}
          >
            <Download size={13} className="mr-1" />
            <span>Export Refund Ledger</span>
          </AdminButton>
        </div>
      </div>

      {streamError && (
        <div
          role="alert"
          className="p-4 rounded-2xl bg-rose-950/30 border border-rose-800/50 text-xs text-rose-300 flex items-center justify-between shadow-sm"
        >
          <div className="flex items-center gap-2">
            <AlertOctagon size={16} className="text-rose-400 shrink-0" />
            <div>
              <p className="font-bold">Refund ledger unavailable</p>
              <p className="text-[11px] text-rose-400/90 mt-0.5">
                {streamError.includes("permission") ||
                streamError.includes("PERMISSION_DENIED")
                  ? "Access restricted: Your account does not have permission to read refund data."
                  : streamError}
              </p>
            </div>
          </div>
          {/* A one-shot ledger read has no live retry trigger of its own: without
              this the only recovery was a full page reload. */}
          <AdminButton
            variant="secondary"
            size="sm"
            onClick={() => {
              setStreamError(null);
              setLedgerRefreshKey((key) => key + 1);
            }}
          >
            <RefreshCw size={13} className="mr-1" />
            <span>Retry</span>
          </AdminButton>
        </div>
      )}

      {ledgerTruncated && !streamError && (
        <div
          role="status"
          className="p-4 rounded-2xl bg-amber-950/30 border border-amber-800/50 text-xs text-amber-300 flex items-center justify-between gap-3 shadow-sm"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} className="text-amber-400 shrink-0" />
            <p>
              Refund ledger truncated — showing {refunds.length} row
              {refunds.length === 1 ? "" : "s"}; totals and the CSV export cover
              only these loaded rows, not the complete ledger.
            </p>
          </div>
          {ledgerNextCursor && (
            <AdminButton
              variant="outline"
              size="sm"
              onClick={handleLoadMoreRefunds}
              disabled={isLoadingMoreRefunds}
            >
              {isLoadingMoreRefunds ? "Loading…" : "Load more refunds"}
            </AdminButton>
          )}
        </div>
      )}

      {/* Metric Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <AdminCard className="relative overflow-hidden">
          <div className="absolute top-0 right-0 w-24 h-24 bg-gray-100 rounded-full blur-2xl" />
          <span className="block text-[9px] font-black text-gray-400 uppercase tracking-widest font-mono">
            TOTAL REFUNDS
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {streamError ? "—" : moneyVolume(metrics.totalVolume)}
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            {streamError
              ? "Stream Unavailable"
              : `${metrics.totalCount} overall claims filed`}
          </span>
          {!streamError &&
            (metrics.rejectedCount > 0 ||
              metrics.failedCount > 0 ||
              metrics.unspecifiedAmountCount > 0) && (
              <span className="block text-[10px] text-gray-400 font-mono mt-0.5">
                {metrics.rejectedCount} rejected · {metrics.failedCount} failed
                claims excluded from money volume
                {metrics.unspecifiedAmountCount > 0
                  ? ` · ${metrics.unspecifiedAmountCount} amount unspecified`
                  : ""}
              </span>
            )}
        </AdminCard>

        <AdminCard className="relative overflow-hidden border-l-4 border-l-accent">
          <div className="absolute top-0 right-0 w-24 h-24 bg-orange-500/5 rounded-full blur-2xl" />
          <span className="block text-[9px] font-black text-accent dark:text-accent-light uppercase tracking-widest font-mono">
            AWAITING RELEASE
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {streamError ? "—" : moneyVolume(metrics.pendingVolume)}
          </span>
          <span className="block text-[10px] text-accent dark:text-accent-light font-mono mt-1">
            {streamError
              ? "Unavailable"
              : `${metrics.pendingCount} pending authorization${
                  metrics.pendingVolume === null ? " · amount unspecified" : ""
                }`}
          </span>
        </AdminCard>

        <AdminCard className="relative overflow-hidden border-l-4 border-l-[#0E4825]">
          <div className="absolute top-0 right-0 w-24 h-24 bg-primary/5 rounded-full blur-2xl" />
          <span className="block text-[9px] font-black text-primary uppercase tracking-widest font-mono">
            GATEWAY ACCEPTED
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {streamError ? "—" : moneyVolume(metrics.completedVolume)}
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            {streamError
              ? "Unavailable"
              : `${metrics.gatewayAcceptedCount} accepted by the gateway — bank credit takes 5–7 working days`}
          </span>
          {!streamError && metrics.counterReturnedCount > 0 && (
            <span className="block text-[10px] text-amber-600 dark:text-amber-400 font-mono mt-0.5">
              Counter returns: {moneyVolume(metrics.counterReturnedVolume)}{" "}
              returned · {moneyVolume(metrics.counterOutstandingVolume)} still
              owed
            </span>
          )}
        </AdminCard>

        <AdminCard className="relative overflow-hidden border-l-4 border-l-red-600">
          <div className="absolute top-0 right-0 w-24 h-24 bg-red-500/5 rounded-full blur-2xl" />
          <span className="block text-[9px] font-black text-red-600 uppercase tracking-widest font-mono">
            FAILED RE-QUEUES
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {streamError ? "—" : moneyVolume(metrics.failedVolume)}
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            {streamError
              ? "Unavailable"
              : `${metrics.failedCount} failed release attempts`}
          </span>
        </AdminCard>
      </div>

      {/* Tab select & Search Filters */}
      <AdminCard className="p-5">
        <div className="flex flex-col sm:flex-row gap-4 items-center justify-between">
          {/* Tabs. Live finding: at 1024px the strip held ~552px of labels in a
              ~397px column, so REJECTED rendered as "REJ" and WITHDRAWN sat
              entirely off-strip with no scroll affordance — a reviewer could
              not reach two of the six filters. Tabs now wrap instead of
              clipping, and each label keeps its full width. */}
          <div
            role="tablist"
            aria-label="Refund status filters"
            className="flex flex-wrap gap-1.5 p-1 bg-gray-50 dark:bg-gray-900/50 rounded-2xl w-full sm:w-auto"
          >
            {(
              [
                "ALL",
                "PENDING",
                "COMPLETED",
                "FAILED",
                "REJECTED",
                "WITHDRAWN",
              ] as const
            ).map((tab) => (
              <button
                key={tab}
                role="tab"
                aria-selected={activeTab === tab}
                onClick={() => setActiveTab(tab)}
                className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-bold transition-all uppercase font-mono ${
                  activeTab === tab
                    ? "bg-primary text-white shadow-sm"
                    : "text-gray-400 hover:text-gray-900 dark:hover:text-white"
                }`}
              >
                {tab === "ALL"
                  ? "All Payouts"
                  : tab === "WITHDRAWN"
                    ? "Withdrawn"
                    : tab}
              </button>
            ))}
          </div>

          {/* Search bar. The old placeholder was long enough to clip mid-word at
              1024px; the field also had no accessible name beyond a placeholder
              that was partly hidden. */}
          <div className="relative w-full sm:w-80 min-w-0">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search refunds by customer or order ID"
              placeholder="Search customer or order ID"
              className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800/80 rounded-xl py-2 px-4 pl-10 text-xs font-semibold focus:outline-none"
            />
            <Info
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
              aria-hidden="true"
            />
          </div>
        </div>

        {metrics.unknownCount > 0 && (
          <p className="mt-3 text-[10px] font-mono text-amber-600 dark:text-amber-400">
            {metrics.unknownCount} refund{metrics.unknownCount === 1 ? "" : "s"}{" "}
            quarantined — status missing or unrecognized, no money action
            available.
          </p>
        )}
      </AdminCard>

      {/* Main Refunds Stream Grid */}
      <AdminCard title="Filing Escalations Folder">
        {filteredRefunds.length === 0 ? (
          <div className="py-12 text-center text-gray-400">
            <Info size={24} className="mx-auto mb-2 opacity-50" />
            <h5 className="font-bold text-gray-900 dark:text-white text-xs">
              {streamError
                ? "Refund ledger unavailable"
                : "No Refund Escalations Found"}
            </h5>
            <p className="text-[10px] text-gray-400 mt-0.5">
              {streamError
                ? "The refund ledger request failed. Use Retry above, or check the connection and permissions."
                : "There are no active refund requests matching this tab criteria."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {filteredRefunds.map((r) => {
              // One shared decision object drives every money control below —
              // PENDING and FAILED both obey the same readiness gate.
              const actions = getRefundRowActions(r);

              const counterReturnComplete =
                r.counterReturn?.fullyReturned === true;
              // A COMPLETED row with a partial counter return is still open:
              // money remains outstanding, so it never reads as complete.
              const isOpenCounterReturn = actions.isOpenCounterReturn;
              let statusStyle:
                "active" | "pending" | "failed" | "warning" | "neutral" =
                "pending";
              if (counterReturnComplete) statusStyle = "active";
              else if (isOpenCounterReturn) statusStyle = "pending";
              else if (r.status === "COMPLETED") statusStyle = "active";
              else if (r.status === "FAILED") statusStyle = "failed";
              else if (r.status === "REJECTED" || r.status === "UNKNOWN")
                statusStyle = "warning";
              else if (r.status === "WITHDRAWN") statusStyle = "neutral";

              const isPending = r.status === "PENDING";
              const isFailed = r.status === "FAILED";
              const counterDraft = counterReturnDrafts[r.id] ?? {
                // Server-confirmed outstanding balance takes precedence after
                // a partial till return; never recompute it locally. Shown
                // in rupees like every other figure on the page.
                amountRupees: paiseToRupeesInputValue(
                  r.counterReturn?.outstandingPaise ?? r.amountPaise ?? null,
                ),
                note: "",
                // No tender is assumed: staff choose UPI or cash every time.
                method: "" as const,
              };

              return (
                <div
                  key={r.id}
                  className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-5 shadow-sm space-y-4 hover:shadow-md transition-all relative overflow-hidden"
                >
                  {/* Top line with refund and order ID */}
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="block text-[8px] font-black text-gray-400 uppercase tracking-widest font-mono">
                        CLAIM REF ID
                      </span>
                      <span className="font-mono font-black text-gray-900 dark:text-white text-xs block">
                        {r.id}
                      </span>
                    </div>

                    <StatusBadge
                      status={statusStyle}
                      label={
                        counterReturnComplete
                          ? "Counter return complete"
                          : isOpenCounterReturn
                            ? r.status === "COMPLETED"
                              ? "Partially returned · Return at counter (UPI)"
                              : "PENDING · Return at counter (UPI)"
                            : actions.isManualCounterUpi
                              ? "PENDING · Return at counter (UPI)"
                              : r.status === "WITHDRAWN"
                                ? "Withdrawn"
                                : r.status
                      }
                    />
                  </div>

                  {/* Customer, store, amount block */}
                  <div className="grid grid-cols-3 gap-3 border-y border-gray-50 dark:border-gray-800/40 py-3 text-xs font-sans">
                    <div>
                      <span className="text-[9px] text-gray-400 uppercase font-bold block">
                        Customer
                      </span>
                      <span className="font-extrabold text-gray-800 dark:text-gray-200 block truncate">
                        {r.customerName || "Unknown Customer"}
                      </span>
                    </div>
                    <div>
                      <span className="text-[9px] text-gray-400 uppercase font-bold block">
                        Store
                      </span>
                      <span className="font-bold text-gray-500 block truncate">
                        {r.storeName
                          ? r.storeName.replace("Burgonomics ", "")
                          : "Unknown Store"}
                      </span>
                    </div>
                    <div>
                      <span className="text-[9px] text-gray-400 uppercase font-bold block">
                        Refund Total
                      </span>
                      <span className="font-black text-gray-900 dark:text-white font-mono block">
                        {r.amountPaise != null
                          ? `₹${(r.amountPaise / 100).toFixed(2)}`
                          : "Amount unspecified"}
                      </span>
                    </div>
                  </div>

                  {/* Reason & processed by details */}
                  <div className="space-y-2 text-[11px] leading-normal text-gray-500 font-sans">
                    <p className="font-medium">
                      <span className="font-black text-gray-900 dark:text-gray-300 font-mono text-[9px] uppercase tracking-wider block">
                        Refund Justification:
                      </span>
                      {r.reason}
                    </p>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between text-[10px] text-gray-400 font-mono gap-1 pt-1">
                      <span>
                        Auth Operator:{" "}
                        {displayOperatorName(r.processedBy, "Unknown Processor")}
                      </span>
                      <span>
                        Filed:{" "}
                        {typeof r.createdAt === "string"
                          ? r.createdAt
                          : String(r.createdAt || "Unknown")}
                      </span>
                    </div>
                    {r.source && (
                      <span className="block text-[10px] text-gray-400 font-mono">
                        Source: {r.source}
                      </span>
                    )}
                  </div>

                  {/* Counter-UPI till return — manual disposition, no gateway payout. */}
                  {actions.isManualCounterUpi && (
                    <div className="p-3 bg-amber-50 dark:bg-amber-950/10 border border-amber-200 dark:border-amber-900/30 rounded-xl flex gap-2 text-amber-700 dark:text-amber-400">
                      <Info size={14} className="shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold block text-[10px]">
                          Return at counter (UPI) — manual disposition
                        </span>
                        <span className="text-[9px] block mt-0.5 leading-normal">
                          {actions.manualInstruction}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Server-confirmed till return: real balances, no gateway claim. */}
                  {r.counterReturn && (
                    <div
                      role="status"
                      className="p-3 bg-emerald-50 dark:bg-emerald-950/10 border border-emerald-200 dark:border-emerald-900/30 rounded-xl flex gap-2 text-emerald-700 dark:text-emerald-400"
                    >
                      <Info size={14} className="shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold block text-[10px]">
                          Counter return recorded —{" "}
                          {r.counterReturn.fullyReturned
                            ? "fully returned"
                            : "partially returned"}
                        </span>
                        <span className="text-[9px] block mt-0.5 leading-normal">
                          Latest return ₹
                          {(r.counterReturn.returnedPaise / 100).toFixed(2)} at
                          the counter (latest segment only, not the cumulative
                          total returned) · ₹
                          {(r.counterReturn.outstandingPaise / 100).toFixed(2)}{" "}
                          outstanding. No gateway payout was made.
                        </span>
                        {r.counterReturn.returnMethod && (
                          <span className="text-[9px] block mt-0.5 font-bold">
                            {r.counterReturn.returnMethod === "upi"
                              ? "Returned by UPI"
                              : "Returned as cash"}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Quarantined status — unrecognized raw status, no money action */}
                  {actions.isQuarantined && (
                    <div className="p-3 bg-amber-50 dark:bg-amber-950/10 border border-amber-200 dark:border-amber-900/30 rounded-xl flex gap-2 text-amber-700 dark:text-amber-400">
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold block text-[10px]">
                          Status unverified — refund quarantined
                        </span>
                        <span className="text-[9px] block mt-0.5 leading-normal">
                          The stored status is missing or unrecognized. No
                          release, retry, or rejection is available until the
                          backend record is reviewed.
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Withdrawn status — inactive review, no money action */}
                  {r.status === "WITHDRAWN" && (
                    <div className="p-3 bg-gray-50 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-800 rounded-xl flex gap-2 text-gray-600 dark:text-gray-400">
                      <Info
                        size={14}
                        className="shrink-0 mt-0.5 text-gray-400"
                      />
                      <div>
                        <span className="font-bold block text-[10px] text-gray-700 dark:text-gray-300">
                          Inactive review — review withdrawn
                        </span>
                        <span className="text-[9px] block mt-0.5 leading-normal">
                          {getWithdrawReasonExplanation(
                            r.withdrawReason,
                            r.supersededBy,
                          )}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Diagnostic details if failed */}
                  {isFailed && (
                    <div className="p-3 bg-red-50 dark:bg-red-950/10 border border-red-100 dark:border-red-900/30 rounded-xl flex gap-2 text-red-700 dark:text-red-400">
                      <AlertCircle size={14} className="shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold block text-[10px]">
                          Gateway status:{" "}
                          {r.gatewayStatus ||
                            "Failure reason unavailable — inspect the gateway record"}
                        </span>
                        {r.gatewayStatus ===
                          "insufficient_merchant_balance" && (
                          <span className="text-[9px] block mt-0.5 leading-normal">
                            The gateway reported insufficient merchant balance.
                            Please refill your merchant balance before retrying
                            release.
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Actions footer */}
                  <div className="flex items-center justify-between pt-3 border-t border-gray-50 dark:border-gray-800/40 gap-2">
                    {r.paymentId ? (
                      paymentDetailFixturesAvailable ? (
                        <Link
                          to={`/admin/payments/${r.paymentId}`}
                          className="text-[10px] font-black uppercase text-primary dark:text-emerald-400 hover:underline font-mono"
                        >
                          View Original Txn ID
                        </Link>
                      ) : (
                        <button
                          type="button"
                          aria-disabled="true"
                          title="Payment detail has no live source in this build"
                          onClick={() =>
                            toast.info(
                              "Payment detail is disabled: its route renders demo fixtures, not this refund's live payment.",
                              {
                                description:
                                  "Reconciliation and refunds are handled server-side, not from this board.",
                              },
                            )
                          }
                          className="text-[10px] font-black uppercase text-gray-400 font-mono cursor-not-allowed"
                        >
                          View Original Txn ID (unavailable)
                        </button>
                      )
                    ) : (
                      <span className="text-[10px] font-mono text-gray-400 uppercase">
                        No Gateway Txn ID
                      </span>
                    )}

                    <div className="flex items-center gap-1.5">
                      {actions.canReject &&
                        !counterReturnComplete &&
                        (r.requiresBrandDispose === true && !canRelease ? (
                          // The server refuses a branch disposal of a machine-cut
                          // cancellation refund. Offering the button was a
                          // guaranteed 403 dead end.
                          <span className="text-[10px] font-bold uppercase text-gray-400">
                            Brand / support only
                          </span>
                        ) : (
                        <button
                          disabled={submittingCounterReturn === r.id}
                          onClick={() => {
                            if (!canReject) {
                              toast.error(
                                "Access Denied: Your administrative role is unauthorized to reject refunds.",
                              );
                              return;
                            }
                            openRejectDialog(r);
                          }}
                          className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-[10px] font-extrabold uppercase transition-all cursor-pointer min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Reject
                        </button>
                        ))}

                      {(isPending || actions.isOpenCounterReturn) &&
                        (actions.isOpenCounterReturn &&
                        !counterReturnComplete ? (
                          // No gateway exists for a till UPI transfer: the only
                          // action is recording the money returned at the counter.
                          // Also shown for a COMPLETED row whose counter return
                          // was only partial — the remainder is still owed.
                          <div className="flex flex-wrap items-center gap-1.5">
                            <label
                              htmlFor={`counter-return-rupees-${r.id}`}
                              className="text-[10px] font-bold whitespace-nowrap"
                            >
                              ₹ amount in rupees
                            </label>
                            <input
                              id={`counter-return-rupees-${r.id}`}
                              type="number"
                              min={0.01}
                              step={0.01}
                              inputMode="decimal"
                              placeholder="0.00"
                              aria-describedby={`counter-return-rupees-hint-${r.id}`}
                              value={counterDraft.amountRupees}
                              onChange={(event) =>
                                setCounterReturnDrafts((current) => ({
                                  ...current,
                                  [r.id]: {
                                    ...(current[r.id] ?? counterDraft),
                                    amountRupees: event.target.value,
                                  },
                                }))
                              }
                              className="w-24 px-2 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-[10px] font-mono min-h-[44px]"
                            />
                            <span
                              id={`counter-return-rupees-hint-${r.id}`}
                              className="sr-only"
                            >
                              Enter rupees, not paise — for example 500 means
                              ₹500.00
                            </span>
                            {/* The customer's tender choice is required. A
                                native radio group gives it one accessible name
                                and keyboard behaviour; nothing is preselected. */}
                            <fieldset className="flex items-center gap-2">
                              <legend className="sr-only">
                                How was the money returned to the customer?
                              </legend>
                              {(["upi", "cash"] as const).map((method) => (
                                <label
                                  key={method}
                                  htmlFor={`counter-return-method-${r.id}-${method}`}
                                  className="flex items-center gap-1 text-[10px] font-bold min-h-[44px] cursor-pointer"
                                >
                                  <input
                                    id={`counter-return-method-${r.id}-${method}`}
                                    type="radio"
                                    name={`counter-return-method-${r.id}`}
                                    value={method}
                                    checked={counterDraft.method === method}
                                    onChange={() =>
                                      setCounterReturnDrafts((current) => ({
                                        ...current,
                                        [r.id]: {
                                          ...(current[r.id] ?? counterDraft),
                                          method,
                                        },
                                      }))
                                    }
                                    className="h-4 w-4 accent-[#0E4825]"
                                  />
                                  {method === "upi"
                                    ? "Returned by UPI"
                                    : "Cash at counter"}
                                </label>
                              ))}
                            </fieldset>
                            <label
                              className="sr-only"
                              htmlFor={`counter-return-note-${r.id}`}
                            >
                              Counter return note (optional)
                            </label>
                            <input
                              id={`counter-return-note-${r.id}`}
                              type="text"
                              maxLength={200}
                              value={counterDraft.note}
                              onChange={(event) =>
                                setCounterReturnDrafts((current) => ({
                                  ...current,
                                  [r.id]: {
                                    ...(current[r.id] ?? counterDraft),
                                    note: event.target.value,
                                  },
                                }))
                              }
                              placeholder="Optional note"
                              className="w-32 px-2 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-[10px] min-h-[44px]"
                            />
                            <button
                              type="button"
                              disabled={
                                submittingCounterReturn === r.id ||
                                (isSubmittingRejection &&
                                  rejectingRefund?.id === r.id)
                              }
                              onClick={() =>
                                void handleMarkCounterReturn(
                                  r,
                                  counterDraft,
                                  r.counterReturn?.outstandingPaise ??
                                    r.amountPaise ??
                                    null,
                                )
                              }
                              className="px-3 py-1.5 rounded-lg bg-primary text-white hover:bg-[#0B3A1D] text-[10px] font-extrabold uppercase transition-all cursor-pointer shadow-sm min-h-[44px] disabled:opacity-70 disabled:cursor-not-allowed"
                            >
                              {submittingCounterReturn === r.id
                                ? "Recording…"
                                : "Mark returned at counter"}
                            </button>
                          </div>
                        ) : actions.isManualCounterUpi &&
                          counterReturnComplete ? (
                          <span className="text-[10px] font-black uppercase text-emerald-600 dark:text-emerald-400 font-mono">
                            Counter return complete
                          </span>
                        ) : actions.canApprove ? (
                          <button
                            onClick={() => {
                              if (!canRelease) {
                                toast.error(
                                  "Access Denied: Your administrative role is unauthorized to release refunds.",
                                );
                                return;
                              }
                              setApprovingRefund(r);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-primary text-white hover:bg-[#0B3A1D] text-[10px] font-extrabold uppercase transition-all cursor-pointer shadow-sm min-h-[44px]"
                          >
                            Approve Payout
                          </button>
                        ) : (
                          <button
                            disabled
                            title={actions.releaseDisabledReason}
                            aria-label={actions.releaseDisabledReason}
                            className="px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 border border-gray-200 dark:border-gray-700 text-[10px] font-extrabold uppercase transition-all cursor-not-allowed opacity-80 min-h-[44px]"
                          >
                            {actions.releaseDisabledLabel ??
                              "Release Unavailable"}
                          </button>
                        ))}

                      {isFailed &&
                        (actions.canRetry ? (
                          <button
                            onClick={() => handleRetryRefund(r.id)}
                            className="px-3 py-1.5 rounded-lg bg-gray-900 text-white dark:bg-gray-850 hover:bg-gray-800 text-[10px] font-extrabold uppercase transition-all cursor-pointer shadow-sm flex items-center gap-1 min-h-[44px]"
                          >
                            <RefreshCw size={10} />
                            <span>Retry Release</span>
                          </button>
                        ) : (
                          <button
                            disabled
                            title={actions.releaseDisabledReason}
                            aria-label={actions.releaseDisabledReason}
                            className="px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 border border-gray-200 dark:border-gray-700 text-[10px] font-extrabold uppercase transition-all cursor-not-allowed opacity-80 flex items-center gap-1 min-h-[44px]"
                          >
                            <RefreshCw size={10} />
                            <span>
                              {actions.releaseDisabledLabel ??
                                "Retry Unavailable"}
                            </span>
                          </button>
                        ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </AdminCard>

      {/* Confirmation Dialogs */}
      {approvingRefund && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setApprovingRefund(null)}
          onConfirm={handleApproveRelease}
          title="Authorize Refund Clearance Payout?"
          description={`Are you sure you want to approve the refund payout of ${approvingRefund.amountPaise != null ? `₹${(approvingRefund.amountPaise / 100).toFixed(2)}` : "unspecified amount"} for ${approvingRefund.customerName}? This submits the refund to Razorpay; bank credit usually takes 5–7 working days and is not instant.`}
          confirmLabel={isReleasing ? "Releasing…" : "Approve & Release"}
        />
      )}

      {/* Reject Refund Modal */}
      <AnimatePresence>
        {rejectingRefund && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]">
            <motion.div
              ref={rejectDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="reject-refund-title"
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white dark:bg-[#1A1A1A] w-full max-w-sm rounded-[20px] p-6 shadow-2xl border border-gray-100 dark:border-gray-800"
            >
              <div className="flex items-center justify-between border-b border-gray-50 dark:border-gray-800/60 pb-3 mb-4">
                <h3
                  id="reject-refund-title"
                  className="text-xs font-black text-gray-900 dark:text-white uppercase tracking-tight"
                >
                  Reject Refund Request
                </h3>
                <button
                  type="button"
                  disabled={isSubmittingRejection}
                  onClick={closeRejectDialog}
                  aria-label="Close reject refund dialog"
                  className="h-6 w-6 flex items-center justify-center rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-400 hover:text-gray-900 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <X size={12} />
                </button>
              </div>

              <form onSubmit={handleRejectRefund} className="space-y-4">
                <div className="space-y-1">
                  <label
                    htmlFor="reject-refund-reason"
                    className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono"
                  >
                    Rejection Reason
                  </label>
                  <textarea
                    id="reject-refund-reason"
                    ref={rejectionReasonRef}
                    required
                    rows={3}
                    value={rejectionReason}
                    onChange={(e) => {
                      setRejectionReason(e.target.value);
                      if (rejectionReasonError) setRejectionReasonError(null);
                    }}
                    aria-invalid={rejectionReasonError ? true : undefined}
                    aria-describedby="reject-refund-reason-error"
                    placeholder="Specify the reason why this refund request was rejected..."
                    className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-50 dark:border-gray-800/80 rounded-xl p-3 focus:outline-none placeholder-gray-400 leading-normal"
                  />
                  {/* Always mounted so aria-describedby always resolves; it is
                      empty (and silent) until the field is submitted empty. */}
                  <p
                    id="reject-refund-reason-error"
                    role="alert"
                    className="text-[10px] font-bold text-rose-600 dark:text-rose-400 empty:hidden"
                  >
                    {rejectionReasonError}
                  </p>
                </div>

                <div className="flex gap-2 pt-3 border-t border-gray-50 dark:border-gray-800/60">
                  <button
                    type="button"
                    disabled={isSubmittingRejection}
                    onClick={closeRejectDialog}
                    className="flex-1 py-2 text-center font-bold border border-gray-100 dark:border-gray-800 rounded-lg hover:bg-gray-50 text-gray-400 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Cancel
                  </button>
                  <AdminButton
                    type="submit"
                    variant="secondary"
                    isLoading={isSubmittingRejection}
                    className="flex-1 py-2 text-center rounded-lg"
                  >
                    Reject Claim
                  </AdminButton>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
    </MotionConfig>
  );
};
export default AdminRefundsPage;
