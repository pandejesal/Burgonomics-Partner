import React, { useState, useEffect, useMemo, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  CreditCard,
  Search,
  RefreshCw,
  TrendingUp,
  Clock,
  AlertOctagon,
  FileSpreadsheet,
  ShieldCheck,
  ShieldAlert,
  Play,
  Pause,
  AlertTriangle,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { StatusBadge } from "../components/Badges";
import { TransactionDetails } from "./paymentsData";
import {
  adminPaymentsService,
  deriveAggregateRefundStatus,
  type PaymentLedgerCoverage,
} from "../services/adminPaymentsService";
import { useAdmin } from "../hooks/useAdmin";
import { useStores } from "../dashboard/hooks/useDashboardData";
import { buildStoreOptions } from "./AdminOrdersPage";
import { toast } from "sonner";
import {
  escapeCsvValue,
  neutralizeFormulaInjection,
} from "@/utils/exportCsv";
import { istDayKey } from "@/utils/analyticsMath";

/**
 * Escape a value for an HTML-table (.xls) cell: HTML-escape it so customer /
 * store text can never become markup, and neutralise a leading spreadsheet
 * formula trigger the same way `escapeCsvValue` does for CSV.
 */
function escapeExcelCell(value: string): string {
  const escaped = value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  // Prefix last (via the shared escaper, so LF/FF/VT match CSV) so the
  // text-marker apostrophe survives HTML escaping as-is.
  return neutralizeFormulaInjection(escaped);
}

function positivePaise(value: unknown): number | null {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return Math.round(numeric);
}

/**
 * Refund total stamped on a row outside its `refunds[]` entries (injected /
 * older rows): an order's `refundedTotalPaise` carried as a row field (or in
 * `metadata`). Null when the row carries no usable total.
 */
function rowRefundTotalPaise(t: TransactionDetails): number | null {
  const extra = t as unknown as Record<string, unknown>;
  return (
    positivePaise(extra.refundedTotalPaise) ??
    positivePaise(extra.refundTotalPaise) ??
    positivePaise(extra.refundedPaise) ??
    positivePaise(t.metadata?.refundedTotalPaise) ??
    positivePaise(t.metadata?.refundTotalPaise) ??
    positivePaise(t.metadata?.refundedPaise)
  );
}

function rowIndicatesRefund(t: TransactionDetails): boolean {
  if (t.status === "REFUNDED" || t.status === "PARTIALLY_REFUNDED") return true;
  const extra = t as unknown as Record<string, unknown>;
  const refundStatus = String(
    extra.refundStatus ?? t.metadata?.refundStatus ?? "",
  )
    .trim()
    .toLowerCase();
  return (
    refundStatus === "refunded" ||
    refundStatus === "partially_refunded" ||
    refundStatus === "partial_refund"
  );
}

export interface RefundOutflowBreakdown {
  /** Settled (COMPLETED) refunds only; null when any refund amount's
   *  settlement cannot be classified — the card then labels it Unknown. */
  settledPaise: number | null;
  pendingPaise: number;
  failedPaise: number;
  pendingRows: number;
  failedRows: number;
}

/**
 * Refunds outflow for the filtered rows. Only settled refunds count as money
 * returned: a gateway-pending or failed refund (explicit entry, aggregate
 * entry, or a row-level `refundStatus`/request-status word) is reported in
 * the pending/failed buckets and excluded, never summed. Normalized order
 * rows carry the order's cumulative refund total as an aggregate `refunds[]`
 * entry (older / injected rows may carry only a refund-total field or a
 * refunded status). Returns null settled when any refund-indicating row's
 * amount cannot be classified as settled — the card then labels it Unknown,
 * never a fabricated ₹0.
 */
export function describeRefundOutflow(
  list: readonly TransactionDetails[],
): RefundOutflowBreakdown {
  let settledPaise = 0;
  let pendingPaise = 0;
  let failedPaise = 0;
  let pendingRows = 0;
  let failedRows = 0;
  let unknown = false;
  for (const t of list) {
    const entries = Array.isArray(t.refunds) ? t.refunds : [];
    if (entries.length > 0) {
      let sawPending = false;
      let sawFailed = false;
      for (const r of entries) {
        const amountPaise = positivePaise(r?.amountPaise);
        if (!amountPaise) {
          unknown = true;
          continue;
        }
        if (r?.status === "COMPLETED") settledPaise += amountPaise;
        else if (r?.status === "PENDING") {
          pendingPaise += amountPaise;
          sawPending = true;
        } else if (r?.status === "FAILED") {
          failedPaise += amountPaise;
          sawFailed = true;
        } else {
          // UNKNOWN (or a status-less injected entry): not provably settled.
          unknown = true;
        }
      }
      if (sawPending) pendingRows += 1;
      if (sawFailed) failedRows += 1;
      continue;
    }
    const rowTotalPaise = rowRefundTotalPaise(t);
    const extra = t as unknown as Record<string, unknown>;
    const aggregateStatus = deriveAggregateRefundStatus(
      [
        t.status,
        extra.refundStatus,
        extra.refundRequestStatus,
        extra.gatewayRefundStatus,
        extra.refundGatewayStatus,
        t.metadata?.refundStatus,
        t.metadata?.refundRequestStatus,
        t.metadata?.gatewayRefundStatus,
      ],
      Boolean(extra.refundPendingGatewayId),
    );
    if (aggregateStatus === "COMPLETED") {
      if (rowTotalPaise) settledPaise += rowTotalPaise;
      else if (rowIndicatesRefund(t)) unknown = true;
    } else if (aggregateStatus === "PENDING") {
      if (rowTotalPaise) pendingPaise += rowTotalPaise;
      pendingRows += 1;
    } else if (aggregateStatus === "FAILED") {
      if (rowTotalPaise) failedPaise += rowTotalPaise;
      failedRows += 1;
    } else if (rowTotalPaise || rowIndicatesRefund(t)) {
      unknown = true;
    }
  }
  return {
    settledPaise: unknown ? null : settledPaise,
    pendingPaise,
    failedPaise,
    pendingRows,
    failedRows,
  };
}

export function deriveRefundOutflowPaise(
  list: readonly TransactionDetails[],
): number | null {
  return describeRefundOutflow(list).settledPaise;
}

/**
 * IST calendar day (YYYY-MM-DD) of a row timestamp.
 *
 * W6-R3-F6: this used the DEVICE calendar day. The payments backend stamps
 * UTC ISO instants and a business day in this product is Asia/Kolkata, so on a
 * non-IST (or UTC) device every payment between 00:00 and 05:29 IST fell into
 * the previous day's revenue and out of the "today" filter. `istDayKey`
 * formats in Asia/Kolkata and is device-timezone independent.
 */
function paymentIstDayKey(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value) return null;
  return istDayKey(value) || null;
}

/**
 * Gateway statuses where money was captured. A later refund does not
 * un-capture the payment: the revenue basis is GROSS CAPTURED, so a partially
 * or fully refunded capture stays in revenue while the Refunds Outflow card
 * reports the refunded money separately (never subtracted twice).
 */
const CAPTURED_BASIS_STATUSES: readonly TransactionDetails["status"][] = [
  "CAPTURED",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
];

function isCapturedBasis(t: Pick<TransactionDetails, "status">): boolean {
  return CAPTURED_BASIS_STATUSES.includes(t.status);
}

export interface PaymentMetrics {
  todayRevenue: number;
  yesterdayRevenue: number;
  /** Captured-basis rows; the SAME set is the success-rate numerator. */
  successfulCount: number;
  pendingCount: number;
  failedCount: number;
  refundedAmt: number | null;
  refundedRowsCount: number;
  refundRequestsCount: number;
  failedRefundRowsCount: number;
  totalAttempts: number;
  gatewaySuccessRate: string;
  revenueDeltaPct: string | null;
}

/**
 * KPI figures for the payments board.
 *
 * Revenue basis is GROSS CAPTURED: CAPTURED + PARTIALLY_REFUNDED + REFUNDED.
 * A capture that was partially or fully refunded is still a capture, and the
 * Refunds Outflow card carries the refunded money, so revenue is never
 * netted twice. The captured count and the success-rate numerator use the
 * SAME set, so the card and the rate cannot disagree about what "captured"
 * means.
 *
 * Day figures use the IST calendar day of `createdAt`, the same day the date
 * filter compares against.
 */
export function computePaymentMetrics(
  list: readonly TransactionDetails[],
  days: { today: string; yesterday: string },
): PaymentMetrics {
  const captured = list.filter(isCapturedBasis);

  const todayRevenue =
    captured
      .filter((t) => paymentIstDayKey(t.createdAt) === days.today)
      .reduce((sum, t) => sum + t.amountPaise, 0) / 100;

  const yesterdayRevenue =
    captured
      .filter((t) => paymentIstDayKey(t.createdAt) === days.yesterday)
      .reduce((sum, t) => sum + t.amountPaise, 0) / 100;

  const successfulCount = captured.length;
  const pendingCount = list.filter(
    (t) => t.status === "PENDING" || t.status === "AUTHORIZED",
  ).length;
  const failedCount = list.filter((t) => t.status === "FAILED").length;

  // Null = a refunded row's amount is not derivable from its refund
  // total/status; the card renders "Unknown", never ₹0 for that case.
  // Settled refunds only: pending/failed refunds are labelled explicitly
  // below and excluded from the outflow total.
  const refundBreakdown = describeRefundOutflow(list);
  const refundOutflowPaise = refundBreakdown.settledPaise;
  const refundedAmt =
    refundOutflowPaise === null ? null : refundOutflowPaise / 100;
  const refundedRowsCount = list.filter(rowIndicatesRefund).length;

  const refundRequestsCount = refundBreakdown.pendingRows;
  const failedRefundRowsCount = refundBreakdown.failedRows;

  const totalAttempts = list.length;
  const gatewaySuccessRate =
    totalAttempts > 0
      ? ((successfulCount / totalAttempts) * 100).toFixed(1)
      : "—";

  // Honest day-over-day delta: null when there is no prior-day data to
  // compare against (no fabricated "+14.2%").
  const revenueDeltaPct =
    yesterdayRevenue > 0
      ? (((todayRevenue - yesterdayRevenue) / yesterdayRevenue) * 100).toFixed(
          1,
        )
      : null;

  return {
    todayRevenue,
    yesterdayRevenue,
    successfulCount,
    pendingCount,
    failedCount,
    refundedAmt,
    refundedRowsCount,
    refundRequestsCount,
    failedRefundRowsCount,
    totalAttempts,
    gatewaySuccessRate,
    revenueDeltaPct,
  };
}

export interface AdminPaymentsPageProps {
  initialTxns?: TransactionDetails[];
  initialStreamError?: string | null;
}

export const AdminPaymentsPage: React.FC<AdminPaymentsPageProps> = ({
  initialTxns,
  initialStreamError = null,
}) => {
  const { admin, role, assignedStoreIds = [] } = useAdmin();

  // Real-time state subscription
  const [txns, setTxns] = useState<TransactionDetails[]>(initialTxns || []);
  const [liveCoverage, setLiveCoverage] = useState<PaymentLedgerCoverage | null>(null);
  const [streamError, setStreamError] = useState<string | null>(
    initialStreamError,
  );
  // W12-R3-F10: the "pause" control used to be decorative — the listener kept
  // applying updates. Pausing now really holds updates: the listener callback
  // parks the latest snapshot in a ref, and resuming applies it. The ref (not
  // state) is read by the long-lived subscription so it never goes stale.
  const [isLiveActive, setIsLiveActive] = useState(true);
  const liveActiveRef = useRef(true);
  const pendingLiveRef = useRef<{
    txns: TransactionDetails[];
    coverage: PaymentLedgerCoverage;
  } | null>(null);
  useEffect(() => {
    if (initialTxns) return;
    const unsubscribe = adminPaymentsService.listenLiveTransactions(
      (data, coverage) => {
        if (!liveActiveRef.current) {
          pendingLiveRef.current = { txns: data, coverage };
          return;
        }
        setTxns(data);
        setLiveCoverage(coverage);
        setStreamError(null);
      },
      (err) => {
        console.error("Live transaction listener error:", err);
        const msg =
          err instanceof Error
            ? err.message
            : "Failed to connect to live payment stream.";
        setStreamError(msg);
        toast.error("Failed to connect to live payment stream.");
      },
      200,
    );
    return () => unsubscribe();
  }, [initialTxns]);

  const toggleLiveUpdates = () => {
    if (isLiveActive) {
      liveActiveRef.current = false;
      setIsLiveActive(false);
      return;
    }
    liveActiveRef.current = true;
    setIsLiveActive(true);
    const pending = pendingLiveRef.current;
    pendingLiveRef.current = null;
    if (pending) {
      setTxns(pending.txns);
      setLiveCoverage(pending.coverage);
      setStreamError(null);
    }
  };

  const { data: storeDirectory = [] } = useStores();
  const storeOptions = useMemo(
    () => buildStoreOptions(storeDirectory, txns),
    [storeDirectory, txns],
  );

  // Search & Filters state
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStore, setSelectedStore] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [selectedGateway, setSelectedGateway] = useState("all");
  const [selectedDate, setSelectedDate] = useState("all");
  const [amountRange, setAmountRange] = useState("all");

  // Dynamic date bounds for filters/metrics — never hardcoded. W6-R3-F6: both
  // bounds are IST calendar days (`istDayKey`), matching how ledger rows are
  // bucketed, whatever the device timezone is.
  const now = new Date();
  const todayStr = istDayKey(now);
  const yesterdayStr = istDayKey(new Date(now.getTime() - 86400000));

  // Live update indicator pulse (decorative).
  const [pulseLive] = useState(false);

  // Branch scope comes from the signed-in session (assignedStoreIds, sourced
  // from the user's branchIds) — never a hardcoded fixture outlet. The live
  // service already reads only the registry/session-scoped branches; this
  // client-side clamp is defense-in-depth and also covers injected rows.
  // A branch role with no assignment fails closed to an honest empty state
  // below, instead of another branch's ledger.
  const isBranchRole = role === "branch_owner" || role === "branch_staff";
  const assignedScope = useMemo(() => {
    const fromSession = (assignedStoreIds ?? []).filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    const legacy = admin?.assignedStoreId;
    const ids = fromSession.length > 0 ? fromSession : legacy ? [legacy] : [];
    return [...new Set(ids)];
  }, [assignedStoreIds, admin?.assignedStoreId]);

  // Store ids this branch scope may show: the assigned ids themselves (rows
  // whose store fell back to branchId), plus directory outlets linked to an
  // assigned branch via their branch fields when the directory carries them.
  const allowedStoreIds = useMemo(() => {
    const allowed = new Set<string>(assignedScope);
    for (const store of storeDirectory) {
      const record = store as unknown as Record<string, unknown>;
      const linkedBranch =
        typeof record.branchId === "string"
          ? record.branchId
          : typeof record.partnerBranchId === "string"
            ? record.partnerBranchId
            : null;
      if (linkedBranch && assignedScope.includes(linkedBranch) && store.id) {
        allowed.add(store.id);
      }
    }
    return allowed;
  }, [assignedScope, storeDirectory]);

  const hasBranchAssignment = !isBranchRole || assignedScope.length > 0;
  const scopedStoreOptions = useMemo(
    () =>
      isBranchRole
        ? storeOptions.filter((opt) => allowedStoreIds.has(opt.id))
        : storeOptions,
    [isBranchRole, allowedStoreIds, storeOptions],
  );
  const assignedScopeLabel = useMemo(() => {
    const names = storeDirectory
      .filter((s) => s.id && allowedStoreIds.has(s.id))
      .map((s) => s.name)
      .filter(Boolean);
    return names.length > 0 ? names.join(", ") : assignedScope.join(", ");
  }, [allowedStoreIds, assignedScope, storeDirectory]);

  // What this ledger can and cannot see. Rendered verbatim so the board never
  // implies a complete historical ledger from a bounded page. Once the live
  // listener reports, its coverage wins — including `capped` when any branch
  // chunk hit the read cap and older orders in it were not loaded.
  const ledgerCoverage = liveCoverage ?? adminPaymentsService.ledgerCoverage();

  // Handle Manual Force Sync (Loop 26/120 honesty: the list is live-
  // subscribed, so there is no handshake to run — the old "Mocked for UI
  // feel" timer faked one. This reports actual listener state instead.)
  const handleForceSync = () => {
    if (streamError) {
      toast.error(
        `Live stream unavailable — cannot sync. ${streamError}`,
        {
          description:
            "The live transaction listener is errored; rows in view may be stale.",
        },
      );
      return;
    }
    toast.success(
      `Live stream active — ${txns.length} transaction${txns.length === 1 ? "" : "s"} in view.`,
      {
        description:
          "Rows update automatically from Firestore; no manual sync needed.",
      },
    );
  };

  // Export functions
  const handleExport = (type: "csv" | "excel") => {
    const header = [
      "Transaction ID",
      "Order Number",
      "Customer",
      "Store",
      "Amount",
      "Status",
      "Gateway",
      "Date",
    ];
    // Keep cells as arrays: building rows by joining/splitting on commas
    // corrupted any customer/store name containing a comma.
    const rows = filteredTxns.map((t) => [
      t.id,
      t.orderId,
      t.customer.name,
      t.store.name,
      `₹${(t.amountPaise / 100).toFixed(2)}`,
      t.status,
      t.gateway,
      t.createdAt,
    ]);
    // Real files, generated immediately from the live ledger — no fake
    // "thread dispatch" and no text/plain blob misnamed as PDF. CSV cells go
    // through the shared escaper (quoting + formula-injection prefix); XLS
    // cells are HTML-escaped individually from the cell arrays.
    const content =
      type === "excel"
        ? `<table><thead><tr>${header.map((h) => `<th>${escapeExcelCell(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeExcelCell(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
        : [
            header.map(escapeCsvValue).join(","),
            ...rows.map((r) => r.map(escapeCsvValue).join(",")),
          ].join("\n");
    if (filteredTxns.length === 0) {
      // Never report a download that contains no rows.
      toast.info("No transactions match the current filters — nothing to export.");
      return;
    }
    // UTF-8 BOM so Excel/Sheets decode ₹ and other non-ASCII names correctly.
    const file = new Blob(["\uFEFF" + content], {
      type: type === "excel" ? "application/vnd.ms-excel" : "text/csv",
    });
    const element = document.createElement("a");
    const objectUrl = URL.createObjectURL(file);
    element.href = objectUrl;
    element.download = `burgonomics-payments-export.${type === "excel" ? "xls" : "csv"}`;
    document.body.appendChild(element);
    element.click();
    document.body.removeChild(element);
    // Revoking in the same tick can abort the download in some engines (the
    // shared exporter documents this); revoke after the download has started.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
    toast.success(
      `Downloaded ${filteredTxns.length} transaction${filteredTxns.length === 1 ? "" : "s"} as ${type.toUpperCase()}.`,
    );
  };

  // Filtered Payments list
  const filteredTxns = useMemo(() => {
    return txns.filter((t) => {
      // Branch scope restriction: branch roles see only assigned outlets;
      // no assignment means no rows (fail closed, honest empty state).
      if (isBranchRole && !allowedStoreIds.has(t.store.id)) {
        return false;
      }

      // Search Query
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const matchesSearch =
          t.id.toLowerCase().includes(query) ||
          t.orderId.toLowerCase().includes(query) ||
          t.gatewayPaymentId.toLowerCase().includes(query) ||
          t.customer.name.toLowerCase().includes(query) ||
          t.customer.phone.toLowerCase().includes(query) ||
          t.customer.email.toLowerCase().includes(query);
        if (!matchesSearch) return false;
      }

      // Store Filter
      if (selectedStore !== "all" && t.store.id !== selectedStore) return false;

      // Status Filter
      if (selectedStatus !== "all" && t.status !== selectedStatus) return false;

      // Gateway Filter
      if (selectedGateway !== "all") {
        if (selectedGateway === "UPI" && !t.gateway.includes("UPI"))
          return false;
        if (selectedGateway === "Card" && !t.gateway.includes("Card"))
          return false;
        if (
          selectedGateway === "Netbanking" &&
          !t.gateway.includes("Netbanking")
        )
          return false;
      }

      // Date Filter — compare the IST calendar day of the UTC timestamp, the
      // same day the KPI cards use (never the raw UTC date prefix).
      if (selectedDate !== "all") {
        const datePart = paymentIstDayKey(t.createdAt);
        if (selectedDate === "today" && datePart !== todayStr) return false;
        if (selectedDate === "yesterday" && datePart !== yesterdayStr)
          return false;
      }

      // Amount Range
      if (amountRange !== "all") {
        const amountRs = t.amountPaise / 100;
        if (amountRange === "under250" && amountRs >= 250) return false;
        if (amountRange === "250-500" && (amountRs < 250 || amountRs > 500))
          return false;
        if (amountRange === "over500" && amountRs <= 500) return false;
      }

      return true;
    });
  }, [
    txns,
    searchQuery,
    selectedStore,
    selectedStatus,
    selectedGateway,
    selectedDate,
    amountRange,
    isBranchRole,
    allowedStoreIds,
  ]);

  // Aggregate Metrics. These are the current view's figures: every filter and
  // the search box narrow the set, so the cards are labelled as a filtered
  // view whenever one is active (see `isViewFiltered` below).
  const metrics = useMemo(
    () =>
      computePaymentMetrics(filteredTxns, {
        today: todayStr,
        yesterday: yesterdayStr,
      }),
    [filteredTxns, todayStr, yesterdayStr],
  );

  // True when the operator narrowed the ledger. The KPI cards then describe
  // this view, not the whole day/ledger, and say so on every card title.
  const isViewFiltered =
    searchQuery.length > 0 ||
    selectedStore !== "all" ||
    selectedStatus !== "all" ||
    selectedGateway !== "all" ||
    selectedDate !== "all" ||
    amountRange !== "all";

  // F10: the drill-down route (/admin/payments/:id) resolves its record from
  // the local demo fixture store, never from the live row rendered above — so
  // it opened a different (fabricated) transaction than the one clicked.
  // Rows therefore report the limitation instead of navigating.
  const handleRowClick = () => {
    toast.info(
      "Row detail is disabled: this screen's detail route renders demo fixtures, not the record above.",
      {
        description:
          "Reconciliation and refunds are handled server-side, not from this board.",
      },
    );
  };

  return (
    <div className="space-y-6">
      {/* Dynamic Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <PageHeader
          title="Payment Operations Terminal"
          description={[
            ledgerCoverage.statement,
            isBranchRole && assignedScope.length > 0
              ? `Scoped to your assigned branch${assignedScope.length === 1 ? "" : "es"}: ${assignedScopeLabel}.`
              : isBranchRole
                ? "No branch is assigned to this account, so no payments are shown."
                : null,
            "Detail drill-down and refund controls on this board do not settle money.",
          ]
            .filter(Boolean)
            .join(" ")}
          breadcrumbs={[{ label: "Payments Center" }]}
          actions={
            <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[9px] font-black uppercase bg-gray-800 text-amber-300 border border-amber-400/40">
              Demo detail board
            </span>
          }
        />

        {/* Real-time Indicator Panel */}
        <div className="flex flex-wrap items-center gap-3 self-start md:self-center">
          {streamError ? (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/30 dark:bg-rose-900/20 dark:text-rose-400 text-xs font-bold">
              <span className="w-2 h-2 rounded-full bg-rose-500" />
              <span>Offline / Restricted</span>
            </div>
          ) : (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold transition-all ${
                isLiveActive
                  ? "border-green-200 bg-green-50 text-green-700 dark:border-green-900/30 dark:bg-green-900/20 dark:text-green-400"
                  : "border-gray-200 bg-gray-50 text-gray-500 dark:border-gray-800 dark:bg-gray-800/50 dark:text-gray-400"
              }`}
            >
              <div className="relative flex h-2 w-2">
                {isLiveActive && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-75"></span>
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${isLiveActive ? "bg-green-500" : "bg-gray-400"}`}
                ></span>
              </div>
              <span
                className={`font-mono transition-all ${pulseLive ? "text-accent dark:text-accent-light scale-110 font-black" : "text-gray-900 dark:text-white"}`}
              >
                {isLiveActive ? "Live" : "Paused"}
              </span>
              <button
                type="button"
                onClick={toggleLiveUpdates}
                className="ml-2 text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
                aria-label={isLiveActive ? "Pause live updates" : "Resume live updates"}
                title={
                  isLiveActive
                    ? "Pause applying live updates (the stream keeps running)"
                    : "Resume live updates and apply the latest snapshot"
                }
              >
                {isLiveActive ? <Pause size={12} /> : <Play size={12} />}
              </button>
            </div>
          )}

          <AdminButton
            variant="outline"
            size="sm"
            onClick={handleForceSync}
            className="h-9"
          >
            <RefreshCw size={12} className="mr-1" />
            <span>Force Sync</span>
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
              <p className="font-bold">Live Payment Stream Unavailable</p>
              <p className="text-[11px] text-rose-400/90 mt-0.5">
                {streamError.includes("permission") ||
                streamError.includes("PERMISSION_DENIED")
                  ? "Access restricted: Your account does not have permission to stream live transaction data."
                  : streamError}
              </p>
            </div>
          </div>
        </div>
      )}

      {!hasBranchAssignment && (
        <div
          role="status"
          className="flex gap-2.5 rounded-xl border border-gray-200 bg-gray-50 p-3.5 text-gray-900 dark:border-gray-800 dark:bg-gray-900/40 dark:text-white"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-gray-400" />
          <div className="text-xs font-sans leading-relaxed">
            <span className="font-extrabold block">
              No branch assigned to this account
            </span>
            <span className="text-[11px] block mt-0.5 text-gray-500 dark:text-gray-400">
              This payments ledger is scoped to your signed-in branch
              assignment. No branch is assigned to this account, so no
              transactions are shown — ask a brand owner to assign a branch
              before payments can appear here.
            </span>
          </div>
        </div>
      )}

      {/* Honesty notice: what this board actually reads vs. what is fixture */}
      <div className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300">
        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
        <div className="text-xs font-sans leading-relaxed">
          <span className="font-extrabold block">
            Demo detail board — rows do not open a per-transaction record
          </span>
          <span className="text-[11px] block mt-0.5">
            The list above is derived live from each order's own payment
            record in the Firestore{" "}
            <span className="font-mono font-bold">orders</span> collection
            (bounded page — see the coverage statement above). The drill-down
            route renders local demo fixtures, so it cannot show the row you
            clicked — it is disabled here. Reconciliation and refunds run
            server-side (Ticket Resolution autoRefund), not from this screen.
          </span>
        </div>
      </div>

      {/* Grid of enterprise cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <AdminCard className="relative overflow-hidden">
          <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 rounded-full blur-3xl -mr-8 -mt-8" />
          <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-widest font-mono">
            TODAY'S GATEWAY REVENUE (IST){isViewFiltered ? " · FILTERED VIEW" : ""}
          </span>
          <span className="block text-3xl font-black font-mono tracking-tight text-gray-900 dark:text-white mt-1">
            {streamError
              ? "—"
              : `₹${metrics.todayRevenue.toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`}
          </span>
          <div className="flex items-center gap-1 text-[10px] font-black text-primary dark:text-emerald-400 uppercase tracking-wider font-sans mt-3">
            <TrendingUp size={11} />
            <span>
              {streamError
                ? "Stream Unavailable"
                : metrics.revenueDeltaPct === null
                  ? "No prior-day data"
                  : `${Number(metrics.revenueDeltaPct) >= 0 ? "+" : ""}${metrics.revenueDeltaPct}% vs yesterday`}
            </span>
          </div>
          <span className="block text-[9px] font-mono text-gray-400 mt-1">
            Gross captured
          </span>
        </AdminCard>

        <AdminCard className="relative overflow-hidden">
          <div className="absolute top-0 right-0 w-32 h-32 bg-amber-500/5 rounded-full blur-3xl -mr-8 -mt-8" />
          <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-widest font-mono">
            GATEWAY STATUS{isViewFiltered ? " · FILTERED VIEW" : ""}
          </span>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="text-3xl font-black font-mono tracking-tight text-gray-900 dark:text-white">
              {streamError ? "—" : metrics.successfulCount}
            </span>
            <span className="text-xs font-semibold text-gray-400">
              {streamError ? "" : "Captured incl. refunded"}
            </span>
          </div>
          <div className="flex items-center gap-3 text-[10px] font-bold text-gray-400 mt-3 font-mono">
            {streamError ? (
              <span className="text-rose-400">Unavailable</span>
            ) : (
              <>
                <span className="text-amber-500 flex items-center gap-0.5">
                  <Clock size={10} /> {metrics.pendingCount} Pending
                </span>
                <span className="text-red-500 flex items-center gap-0.5">
                  <AlertOctagon size={10} /> {metrics.failedCount} Failed
                </span>
              </>
            )}
          </div>
        </AdminCard>

        <AdminCard className="relative overflow-hidden">
          <div className="absolute top-0 right-0 w-32 h-32 bg-accent/5 rounded-full blur-3xl -mr-8 -mt-8" />
          <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-widest font-mono">
            REFUNDS OUTFLOW{isViewFiltered ? " · FILTERED VIEW" : ""}
          </span>
          <span className="block text-3xl font-black font-mono tracking-tight text-gray-900 dark:text-white mt-1">
            {streamError
              ? "—"
              : metrics.refundedAmt === null
                ? "Unknown"
                : `₹${metrics.refundedAmt.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`}
          </span>
          <div className="flex items-center gap-2 text-[10px] font-black text-accent dark:text-accent-light uppercase tracking-wider font-mono mt-3">
            <span>
              {streamError
                ? "● UNAVAILABLE"
                : metrics.refundedAmt === null
                  ? `● AMOUNT UNKNOWN — ${metrics.refundedRowsCount} REFUNDED ROW${metrics.refundedRowsCount === 1 ? "" : "S"}`
                  : metrics.refundRequestsCount > 0 || metrics.failedRefundRowsCount > 0
                    ? `● ${metrics.refundRequestsCount} PENDING · ${metrics.failedRefundRowsCount} FAILED — NOT IN OUTFLOW`
                    : `● ${metrics.refundRequestsCount} ACTIVE REQUESTS`}
            </span>
          </div>
        </AdminCard>

        <AdminCard className="relative overflow-hidden bg-gradient-to-br from-primary to-[#082915] text-white">
          <div className="absolute top-0 right-0 w-24 h-24 bg-white/5 rounded-full blur-2xl" />
          <span className="block text-[10px] font-bold text-green-200 uppercase tracking-widest font-mono">
            KPI SUCCESS RATE{isViewFiltered ? " · FILTERED VIEW" : ""}
          </span>
          <span className="block text-3xl font-black font-mono tracking-tight text-white mt-1">
            {streamError ? "—" : `${metrics.gatewaySuccessRate}%`}
          </span>
          <div className="flex items-center justify-between text-[10px] font-bold text-green-200 uppercase tracking-wider font-sans mt-3">
            <span>
              {streamError ? "Stream Unavailable" : "Live from Firestore"}
            </span>
          </div>
          <span className="block text-[9px] font-mono text-green-200/80 mt-1">
            {streamError
              ? ""
              : `${metrics.successfulCount} of ${metrics.totalAttempts} attempts captured`}
          </span>
        </AdminCard>
      </div>

      {/* Basis disclosure: the revenue figure is gross, refunds are separate. */}
      {!streamError && (
        <p className="text-[10px] font-mono text-gray-400 -mt-2">
          Revenue is gross captured (CAPTURED + PARTIALLY_REFUNDED + REFUNDED)
          on the IST calendar day; settled refunds appear only in Refunds
          Outflow and are never subtracted from revenue.
        </p>
      )}

      {/* Filters Area */}
      <AdminCard className="bg-white dark:bg-[#1A1A1A] p-5">
        <div className="space-y-4 font-sans">
          {/* Main search and export row */}
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="relative flex-1">
              <Search
                className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400"
                size={16}
              />
              <input
                type="text"
                aria-label="Search transaction ledger by ID, order reference, customer or mobile"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search transaction ledger by ID, order reference, customer, mobile..."
                className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800/80 rounded-2xl py-3 pl-12 pr-4 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[#0E4825]/10 dark:focus:ring-emerald-500/10 placeholder-gray-400 dark:text-white"
              />
            </div>

            {/* Export buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => handleExport("csv")}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-gray-100 dark:border-gray-800/80 hover:bg-gray-50 dark:hover:bg-gray-900 text-xs font-bold text-gray-500 hover:text-gray-900 dark:hover:text-white transition-all shadow-sm"
              >
                <FileSpreadsheet
                  size={13}
                  className="text-primary dark:text-emerald-400"
                />
                <span>CSV</span>
              </button>
              <button
                onClick={() => handleExport("excel")}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-gray-100 dark:border-gray-800/80 hover:bg-gray-50 dark:hover:bg-gray-900 text-xs font-bold text-gray-500 hover:text-gray-900 dark:hover:text-white transition-all shadow-sm"
              >
                <FileSpreadsheet size={13} className="text-emerald-600" />
                <span>Excel</span>
              </button>
            </div>
          </div>

          {/* Collapsible filters grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2 border-t border-gray-50 dark:border-gray-800/40">
            {/* Store dropdown */}
            <div className="space-y-1">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono">
                Store Outlet
              </label>
              <select
                aria-label="Store outlet"
                value={selectedStore}
                onChange={(e) => setSelectedStore(e.target.value)}
                className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-50 dark:border-gray-800/80 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none dark:text-white"
              >
                <option value="all">
                  {isBranchRole ? "All Assigned Outlets" : "All Outlets"}
                </option>
                {scopedStoreOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Status dropdown */}
            <div className="space-y-1">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono">
                Ledger Status
              </label>
              <select
                aria-label="Ledger status"
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value)}
                className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-50 dark:border-gray-800/80 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none dark:text-white"
              >
                <option value="all">All Statuses</option>
                <option value="CAPTURED">CAPTURED (Settled)</option>
                <option value="AUTHORIZED">AUTHORIZED (Held)</option>
                <option value="PENDING">PENDING</option>
                <option value="REFUNDED">REFUNDED</option>
                <option value="PARTIALLY_REFUNDED">PARTIALLY REFUNDED</option>
                <option value="FAILED">FAILED</option>
                <option value="DISPUTED">DISPUTED (Chargeback)</option>
              </select>
            </div>

            {/* Gateway filter */}
            <div className="space-y-1">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono">
                Gateway Interface
              </label>
              <select
                aria-label="Gateway interface"
                value={selectedGateway}
                onChange={(e) => setSelectedGateway(e.target.value)}
                className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-50 dark:border-gray-800/80 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none dark:text-white"
              >
                <option value="all">All Gateways</option>
                <option value="UPI">Razorpay UPI</option>
                <option value="Card">Razorpay Card</option>
                <option value="Netbanking">Netbanking</option>
              </select>
            </div>

            {/* Date filter */}
            <div className="space-y-1">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono">
                Timestamp Range
              </label>
              <select
                aria-label="Timestamp range"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-50 dark:border-gray-800/80 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none dark:text-white"
              >
                <option value="all">All History</option>
                <option value="today">Today ({todayStr})</option>
                <option value="yesterday">Yesterday ({yesterdayStr})</option>
              </select>
            </div>

            {/* Amount range dropdown */}
            <div className="space-y-1">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider font-mono">
                Amount bracket
              </label>
              <select
                aria-label="Amount bracket"
                value={amountRange}
                onChange={(e) => setAmountRange(e.target.value)}
                className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-50 dark:border-gray-800/80 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none dark:text-white"
              >
                <option value="all">All Amounts</option>
                <option value="under250">Under ₹250.00</option>
                <option value="250-500">₹250.00 - ₹500.00</option>
                <option value="over500">Above ₹500.00</option>
              </select>
            </div>

            {/* Clear Filters Button */}
            <div className="flex items-end">
              <button
                onClick={() => {
                  setSearchQuery("");
                  setSelectedStore("all");
                  setSelectedStatus("all");
                  setSelectedGateway("all");
                  setSelectedDate("all");
                  setAmountRange("all");
                  toast.success("Filters reset successfully.");
                }}
                className="w-full h-9 bg-gray-100 dark:bg-gray-900 border border-transparent hover:bg-gray-200 dark:hover:bg-gray-800 text-xs font-extrabold text-gray-500 hover:text-gray-900 dark:hover:text-white rounded-xl transition-all"
              >
                Clear Filters
              </button>
            </div>
          </div>
        </div>
      </AdminCard>

      {/* Live Payment Feed */}
      <AdminCard
        title="Ledger Transactions & Webhooks Live Stream"
        subtitle={`Showing ${filteredTxns.length} captured payment records derived from orders (bounded page of ${ledgerCoverage.limit})`}
      >
        {filteredTxns.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center font-sans">
            <div className="h-12 w-12 rounded-2xl bg-gray-50 dark:bg-gray-900 text-gray-300 flex items-center justify-center mb-3">
              <CreditCard size={20} />
            </div>
            <h5 className="text-xs font-bold text-gray-900 dark:text-white">
              {streamError
                ? "Live Transaction Stream Unavailable"
                : !hasBranchAssignment
                  ? "No branch assigned to this account"
                  : "No Transactions Match Filter Criteria"}
            </h5>
            <p className="text-[10px] text-gray-400 mt-1 max-w-sm">
              {streamError
                ? "Live payments data could not be retrieved from Firestore. Check permissions or network connection."
                : !hasBranchAssignment
                  ? "Payments are scoped to the branch assigned to your signed-in account, and this account has no branch assignment — so this empty ledger is expected, not a missing payment. Ask a brand owner to assign a branch."
                  : `No captured payment appears in the ${ledgerCoverage.limit} most recent orders loaded by this page. This is a bounded read, not proof that no payment exists - widen the date range or open a specific order.`}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto no-scrollbar rounded-xl border border-gray-100 dark:border-gray-800">
            <table className="w-full text-left border-collapse font-sans text-xs">
              <thead>
                <tr className="border-b border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/40 text-[10px] font-black uppercase tracking-wider text-gray-400 font-mono">
                  <th className="py-3 px-4">Date & Time</th>
                  <th className="py-3 px-4">Order & ID</th>
                  <th className="py-3 px-4">Customer & Phone</th>
                  <th className="py-3 px-4">Store</th>
                  <th className="py-3 px-4">Channel</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4 text-center">Status</th>
                  <th className="py-3 px-4 text-center">Security Check</th>
                  <th className="py-3 px-4 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800/40 font-medium">
                <AnimatePresence initial={false}>
                  {filteredTxns.map((t) => {
                    const amountInRs = t.amountPaise / 100;

                    // Normalize badges status
                    let statusType:
                      "active" | "pending" | "failed" | "warning" = "pending";
                    if (t.status === "CAPTURED") statusType = "active";
                    else if (
                      t.status === "FAILED" ||
                      t.status === "CANCELLED" ||
                      t.status === "EXPIRED"
                    )
                      statusType = "failed";
                    else if (
                      t.status === "REFUNDED" ||
                      t.status === "PARTIALLY_REFUNDED"
                    )
                      statusType = "warning";
                    else if (
                      t.status === "DISPUTED" ||
                      t.status === "CHARGEBACK"
                    )
                      statusType = "failed";

                    return (
                      <motion.tr
                        key={t.id}
                        layoutId={t.id}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="hover:bg-gray-50/20 dark:hover:bg-gray-900/10 transition-colors cursor-not-allowed"
                        onClick={handleRowClick}
                        title="Row detail is a demo fixture view — disabled on live rows"
                      >
                        {/* Timestamp */}
                        <td className="py-4 px-4 font-mono text-[10px] text-gray-400 whitespace-nowrap">
                          {t.createdAt}
                        </td>

                        {/* Order Number & ID */}
                        <td className="py-4 px-4">
                          <span className="block font-black text-gray-900 dark:text-white font-mono">
                            {t.orderId}
                          </span>
                          <span className="block text-[10px] text-gray-400 font-mono mt-0.5">
                            {t.id}
                          </span>
                        </td>

                        {/* Customer & Phone */}
                        <td className="py-4 px-4 whitespace-nowrap">
                          <span className="block font-black text-gray-900 dark:text-white">
                            {t.customer.name}
                          </span>
                          <span className="block text-[10px] text-gray-400 font-mono mt-0.5">
                            {t.customer.phone}
                          </span>
                        </td>

                        {/* Store name */}
                        <td className="py-4 px-4 font-bold text-gray-500 whitespace-nowrap">
                          {t.store.name.replace("Burgonomics ", "")}
                        </td>

                        {/* Gateway channel */}
                        <td className="py-4 px-4 whitespace-nowrap">
                          <span className="text-[10px] font-black uppercase tracking-wider text-gray-400 bg-gray-50 dark:bg-gray-950 px-2 py-1 rounded-md font-mono">
                            {t.gateway}
                          </span>
                        </td>

                        {/* Amount */}
                        <td className="py-4 px-4 text-right font-mono font-black text-gray-900 dark:text-white whitespace-nowrap">
                          ₹{amountInRs.toFixed(2)}
                        </td>

                        {/* Status */}
                        <td className="py-4 px-4 text-center whitespace-nowrap">
                          <StatusBadge
                            status={statusType}
                            label={t.status.replace("_", " ")}
                          />
                        </td>

                        {/* Verification Check */}
                        <td className="py-4 px-4 text-center whitespace-nowrap">
                          {t.verificationStatus === "VERIFIED" ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-600 bg-emerald-50 dark:bg-emerald-950/20 dark:text-emerald-400 px-2.5 py-1 rounded-full font-mono">
                              <ShieldCheck size={10} />
                              <span>SECURED</span>
                            </span>
                          ) : t.verificationStatus === "FAILED" ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black text-red-500 bg-red-50 dark:bg-red-950/20 dark:text-red-400 px-2.5 py-1 rounded-full font-mono">
                              <ShieldAlert size={10} />
                              <span>SIG FAIL</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black text-amber-500 bg-amber-50 dark:bg-amber-950/20 dark:text-amber-400 px-2.5 py-1 rounded-full font-mono">
                              <Clock size={10} />
                              <span>UNCHECKED</span>
                            </span>
                          )}
                        </td>

                        {/* No drill-down: the detail route is fixture-backed (F10) */}
                        <td className="py-4 px-4 text-center">
                          <span className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[9px] font-black uppercase tracking-wider text-amber-700 font-mono dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-400">
                            Demo detail off
                          </span>
                        </td>
                      </motion.tr>
                    );
                  })}
                </AnimatePresence>
              </tbody>
            </table>
          </div>
        )}
      </AdminCard>
    </div>
  );
};
export default AdminPaymentsPage;
