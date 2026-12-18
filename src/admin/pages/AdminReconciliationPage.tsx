import React, { useState, useEffect, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import {
  RefreshCw,
  CheckCircle,
  Search,
  AlertCircle,
  Link2,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { DemoSurfaceUnavailable } from "../components/DemoSurfaceUnavailable";
import { paymentStorage, DiscrepancyDetails, DuplicateAttempt } from "./paymentsData";
import { demoFixturesAllowed } from "../demoSurface";
import {
  adminPaymentsService,
  DISCREPANCY_PAGE_LIMIT,
  type DiscrepancyPageCoverage,
} from "../services/adminPaymentsService";
import { displayOperatorName } from "../services/operatorIdentity";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import { useAdmin } from "../hooks/useAdmin";
import { toast } from "sonner";

// Loop 25/120: maps server-parked payment_discrepancies docs (written by the
// payments verifier) onto the page's display contract. Server reasons map
// onto the closest review type; anything unrecognized lands in
// VERIFICATION_FAILURE rather than inventing precision.
//
// M9: exact known-reason mappings come FIRST. The old substring chain tested
// "CAPTUR" before duplicates, so the producer's SECOND_CAPTURE_MISMATCH —
// a second DISTINCT captured payment — was rendered as FAILED_CAPTURE.
const DISCREPANCY_TYPE_BY_REASON: Record<string, DiscrepancyDetails["type"]> = {
  SECOND_CAPTURE_MISMATCH: "DUPLICATE_PAYMENT",
  AMOUNT_MISMATCH: "AMOUNT_MISMATCH",
  PAYMENT_NOT_CAPTURED: "FAILED_CAPTURE",
  ORDER_MISMATCH: "VERIFICATION_FAILURE",
  CURRENCY_MISMATCH: "VERIFICATION_FAILURE",
};

export function mapDiscrepancyType(reason: string): DiscrepancyDetails["type"] {
  const exact = DISCREPANCY_TYPE_BY_REASON[reason];
  if (exact) return exact;
  // Fallback for unlisted/legacy reasons only: closest substring match, with
  // the duplicate branch checked before the capture branch.
  return reason.includes("AMOUNT") ? "AMOUNT_MISMATCH"
    : reason.includes("DUPLICATE") ? "DUPLICATE_PAYMENT"
    : reason.includes("CAPTUR") ? "FAILED_CAPTURE"
    : reason.includes("MISSING") ? "MISSING_PAYMENT"
    : reason.includes("SETTLE") ? "SETTLEMENT_ISSUE"
    : "VERIFICATION_FAILURE";
}

export function mapServerDiscrepancy(id: string, d: any): DiscrepancyDetails {
  const reason = String(d?.reason || "VERIFICATION_FAILURE");
  const type: DiscrepancyDetails["type"] = mapDiscrepancyType(reason);
  return {
    id,
    orderId: String(d?.orderId || ""),
    paymentId: String(d?.razorpayPaymentId || ""),
    type,
    reason,
    internalAmountPaise: Number(d?.expectedPaise || 0),
    gatewayAmountPaise: Number(d?.actualPaise || 0),
    // Fail closed: only the resolver's exact "resolved" is RESOLVED. Every
    // other status (needs_review, unknown, missing) stays UNRESOLVED so an
    // open money discrepancy can never render as cleared.
    status: d?.status === "resolved" ? "RESOLVED" : "UNRESOLVED",
    resolvedAt: typeof d?.resolution?.decidedAt === "string" ? d.resolution.decidedAt : undefined,
    resolvedBy: typeof d?.resolution?.decidedBy === "string" ? d.resolution.decidedBy : undefined,
  };
}

export type DiscrepancyListView = "loading" | "error" | "filtered-empty" | "queue-empty" | "list";

// M8: an empty FILTERED view is not proof the ledger is coherent, and the
// query is bounded to 100 rows, so even a genuinely empty queue is not a
// system-wide reconciliation result. Each state says only what it knows.
export const DISCREPANCY_LIST_MESSAGES: Record<
  Exclude<DiscrepancyListView, "list">,
  string
> = {
  loading: "Loading the live discrepancy queue…",
  error:
    "Discrepancy queue unavailable — the live listener failed, so ledger coherence cannot be asserted.",
  "filtered-empty":
    "No discrepancies match the current search or type filter. Unresolved rows outside this filter are not shown.",
  "queue-empty":
    "No discrepancies in the loaded queue snapshot. This is a bounded read (up to 100 rows), not a system-wide reconciliation proof.",
};

export function resolveDiscrepancyListView(input: {
  isLoading: boolean;
  hasError: boolean;
  total: number;
  filteredCount: number;
}): DiscrepancyListView {
  if (input.hasError) return "error";
  // A refresh of an already-loaded queue must not hide its actionable rows, so
  // "loading" only covers a first read where nothing has been measured yet.
  if (input.isLoading && input.total === 0) return "loading";
  if (input.total === 0) return "queue-empty";
  if (input.filteredCount === 0) return "filtered-empty";
  return "list";
}

export type ScanLedgerOutcome =
  | { kind: "not-measured"; reason: "loading" | "error" }
  | { kind: "clean" }
  | { kind: "open"; openCount: number }
  | { kind: "capped"; openCount: number; limit: number };

/**
 * A Scan Ledger result is only "clean" from a delivered, error-free queue that
 * was NOT capped. A listener that errored or has not delivered yet measured
 * nothing, so the scan reports not-measured instead of a clean (zero-open)
 * result. W7-R3-F5: the listener reads a bounded page, and a FULL page proves
 * only that the page is full — older unresolved rows may exist beyond it, so a
 * capped page can never be reported as clean either.
 */
export function resolveScanLedgerOutcome(input: {
  isLoading: boolean;
  hasError: boolean;
  openCount: number;
  capped?: boolean;
  limit?: number;
}): ScanLedgerOutcome {
  if (input.hasError) return { kind: "not-measured", reason: "error" };
  if (input.isLoading) return { kind: "not-measured", reason: "loading" };
  if (input.capped) {
    return {
      kind: "capped",
      openCount: input.openCount,
      limit: typeof input.limit === "number" ? input.limit : DISCREPANCY_PAGE_LIMIT,
    };
  }
  return input.openCount === 0
    ? { kind: "clean" }
    : { kind: "open", openCount: input.openCount };
}

/** Null unless a live, non-empty queue was actually measured. */
export function computeCoherencePct(input: {
  isLoading: boolean;
  hasError: boolean;
  total: number;
  resolvedCount: number;
}): number | null {
  if (input.isLoading || input.hasError || input.total === 0) return null;
  return Math.round((input.resolvedCount / input.total) * 10000) / 100;
}

export const AdminReconciliationPage: React.FC = () => {
  const { role } = useAdmin();

  // Real-time state subscription — Loop 25/120: discrepancies come from the
  // LIVE server-parked queue (payment_discrepancies), never local fixtures.
  // (Duplicates below stay a labeled local demo queue: no live source.)
  const [discrepancies, setDiscrepancies] = useState<DiscrepancyDetails[]>([]);
  // E9 (session 20261129) + review MEDIUM: the duplicate queue has no live
  // source at all. Two separate lies were possible in a production bundle:
  // seeding it from the demo store (fabricated matches presented as an
  // operational queue), and — what the guard at :133 alone still allowed —
  // rendering it EMPTY, which reads as "no duplicate alerts reported", i.e. a
  // reconciliation result nobody measured. The queue is now a demo surface:
  // blocked with `DemoSurfaceUnavailable` outside a dev build. The LIVE
  // discrepancy queue on this page is a real server ledger and is untouched.
  const duplicatesAvailable = demoFixturesAllowed(import.meta.env.PROD);
  // The payment-detail route is a demo fixture board (no live source), so a
  // production build must not send an operator into it from a live
  // discrepancy row. DEV keeps the fixture inspection link.
  const paymentDetailFixturesAvailable = demoFixturesAllowed(import.meta.env.PROD);
  const [duplicates, setDuplicates] = useState<DuplicateAttempt[]>(() =>
    duplicatesAvailable ? paymentStorage.getDuplicates() : [],
  );
  // M8: track whether the queue has actually been read and whether the live
  // listener failed, so neither state can masquerade as ledger coherence.
  const [isLoadingDiscrepancies, setIsLoadingDiscrepancies] = useState(true);
  const [discrepancyLoadError, setDiscrepancyLoadError] = useState(false);
  // W7-R3-F5: the listener reads a bounded page. Without the coverage report a
  // full 100-row page rendered as an exact total and a 100-resolved page read
  // as a clean, coherent ledger — while older unresolved rows could exist.
  const [discrepancyCoverage, setDiscrepancyCoverage] = useState<DiscrepancyPageCoverage | null>(
    null,
  );

  useEffect(() => {
    const unsubscribe = adminPaymentsService.listenLiveDiscrepancies(
      (rows) => {
        // Loop 52/120: deterministic ids — the service stamps doc ids, so
        // fall back to order-derived ids, never random (stable keys keep
        // React from remounting rows and audit trails addressable).
        setDiscrepancies(
          (rows || []).map((r: any, i: number) =>
            mapServerDiscrepancy(String(r.id || r.orderId || `row-${i}`), r)
          )
        );
        setDiscrepancyLoadError(false);
        setIsLoadingDiscrepancies(false);
      },
      (err) => {
        console.error("Live discrepancy listener error:", err);
        setDiscrepancyLoadError(true);
        setIsLoadingDiscrepancies(false);
        // An errored listener measured nothing: its coverage is not evidence.
        setDiscrepancyCoverage(null);
        toast.error("Failed to connect to the live discrepancy queue.");
      },
      DISCREPANCY_PAGE_LIMIT,
      (coverage) => setDiscrepancyCoverage(coverage)
    );
    // The demo store is only read when the demo surface is available: without
    // this gate the subscription re-seeded `duplicates` after mount, so any
    // store change put fabricated matches back on a production screen that had
    // correctly started empty.
    const unsubLocal = duplicatesAvailable
      ? paymentStorage.subscribe(() => {
          setDuplicates([...paymentStorage.getDuplicates()]);
        })
      : () => undefined;
    return () => {
      if (typeof unsubscribe === "function") unsubscribe();
      unsubLocal();
    };
  }, [duplicatesAvailable]);

  // UI state
  const [isSyncingLedger, setIsSyncingLedger] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedType, setSelectedType] = useState("all");

  // RBAC checks
  const canPerformReconciliation = role === "brand_owner" || role === "developer";

  // Filter discrepancies
  const filteredDiscrepancies = useMemo(() => {
    return discrepancies.filter((d) => {
      // Search
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const matches =
          d.orderId.toLowerCase().includes(query) ||
          d.paymentId.toLowerCase().includes(query) ||
          d.reason.toLowerCase().includes(query);
        if (!matches) return false;
      }

      // Type filter
      if (selectedType !== "all" && d.type !== selectedType) {
        return false;
      }

      return true;
    });
  }, [discrepancies, searchQuery, selectedType]);

  // Live-data coherence: derived from the discrepancy registry, never a
  // hardcoded figure. 100% means zero open discrepancies — but only from a
  // live, non-empty read. Loading, a failed listener and an empty queue are
  // "not measured", never 100% (M8).
  const resolvedCount = discrepancies.filter((d) => d.status === "RESOLVED").length;
  const unresolvedCount = discrepancies.filter((d) => d.status === "UNRESOLVED").length;
  // W7-R3-F5: a FULL page is a lower bound, not a total, and its resolution
  // ratio is a fact about the page only — never about ledger coherence.
  const coverageLimit = discrepancyCoverage?.limit ?? DISCREPANCY_PAGE_LIMIT;
  const pageCapped = discrepancyCoverage?.capped === true;
  const countQualifier = pageCapped ? "+" : "";
  const coherencePct = pageCapped
    ? null
    : computeCoherencePct({
        isLoading: isLoadingDiscrepancies,
        hasError: discrepancyLoadError,
        total: discrepancies.length,
        resolvedCount,
      });

  const listView = resolveDiscrepancyListView({
    isLoading: isLoadingDiscrepancies,
    hasError: discrepancyLoadError,
    total: discrepancies.length,
    filteredCount: filteredDiscrepancies.length,
  });

  // A KPI is a fact only after a delivered, error-free snapshot.
  const queueMeasured = !isLoadingDiscrepancies && !discrepancyLoadError;

  /** Honest subtext for a count KPI (loading / error / capped / measured). */
  const countCaption = (measuredCopy: string): string => {
    if (discrepancyLoadError) return "Unavailable — the live queue listener failed";
    if (isLoadingDiscrepancies) return "Loading the live queue…";
    if (pageCapped) {
      return `Lower bound — the loaded page is capped at ${coverageLimit} rows; older rows may exist`;
    }
    return measuredCopy;
  };

  /**
   * W8-R3-F12: the Scan-Ledger handler is synchronous, so it must read the
   * CURRENT queue rather than a closure captured when the button was clicked.
   * The old `setTimeout(..., 800)` both faked work and let a listener update
   * land while the stale closure still reported the pre-update counts.
   */
  const liveQueueRef = useRef({
    isLoading: isLoadingDiscrepancies,
    hasError: discrepancyLoadError,
    rows: discrepancies,
    capped: pageCapped,
    limit: coverageLimit,
  });
  // Keep the ref current after each commit; the click handler reads it, so it
  // can never act on a render that has already been superseded.
  useEffect(() => {
    liveQueueRef.current = {
      isLoading: isLoadingDiscrepancies,
      hasError: discrepancyLoadError,
      rows: discrepancies,
      capped: pageCapped,
      limit: coverageLimit,
    };
  }, [
    isLoadingDiscrepancies,
    discrepancyLoadError,
    discrepancies,
    pageCapped,
    coverageLimit,
  ]);

  // Actions — Loop 25/120: resolutions record server-side via POST
  // /discrepancies/resolve. The old local-only clears faked ops review while
  // server-parked rows sat unread. Failures stay loud with no state change
  // (the live listener is the single source of truth).
  const handleResolveDiscrepancy = async (id: string) => {
    if (!canPerformReconciliation) {
      toast.error(
        "Access Denied: Your administrative role is unauthorized to mark financial discrepancies as resolved.",
      );
      return;
    }

    try {
      const res = await partnerFunctionsApi.resolveDiscrepancy({ discrepancyId: id, resolution: "resolved" });
      toast.success(`Discrepancy ${res.id} resolved and recorded.`);
    } catch (err) {
      toast.error("Resolution was NOT recorded.", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleRecheckDiscrepancy = (id: string) => {
    if (!canPerformReconciliation) {
      toast.error(
        "Access Denied: Your administrative role is unauthorized to re-run financial discrepancy checks.",
      );
      return;
    }

    // Loop 25/120 honesty: verification re-runs automatically on every
    // payment event — there is no manual recheck to trigger, and recording
    // anything here would wrongly resolve the row. Nothing changed.
    toast.info("Re-checks run automatically on every payment event.", {
      description: "This row stays under review until Resolved or refunded via Refunds.",
    });
  };

  const handleDuplicateAction = (orderId: string, action: "merge" | "ignore" | "investigate") => {
    if (!canPerformReconciliation) {
      toast.error(
        `Access Denied: Store Managers & Operations cannot resolve duplicate payments. Role authorized: brand owner/developer.`,
      );
      return;
    }

    paymentStorage.resolveDuplicate(orderId, action);
  };

  const handleRunReconciliationRun = () => {
    // Loop 25/120 honesty: the queue is live-subscribed, so a "scan" is a
    // recompute over current rows — never a pipeline, never zero-by-timer.
    // W8-R3-F12: no artificial 800ms delay, and the outcome is recomputed from
    // the queue as it stands NOW (ref), not from the render that created the
    // handler.
    setIsSyncingLedger(true);
    const current = liveQueueRef.current;
    const openCount = current.rows.filter((row) => row.status === "UNRESOLVED").length;
    const outcome = resolveScanLedgerOutcome({
      isLoading: current.isLoading,
      hasError: current.hasError,
      openCount,
      capped: current.capped,
      limit: current.limit,
    });
    setIsSyncingLedger(false);
    if (outcome.kind === "not-measured") {
      toast.error("Not measured: ledger coherence cannot be asserted.", {
        description:
          outcome.reason === "error"
            ? "The live discrepancy listener failed, so the queue was never measured — this is not a clean result."
            : "The live discrepancy queue has not delivered yet, so the queue was never measured — this is not a clean result.",
      });
    } else if (outcome.kind === "capped") {
      // A full page proves only that the page is full: never "no unresolved".
      toast.warning(
        `Recomputed ${outcome.openCount} unresolved in the loaded page — not a clean ledger result.`,
        {
          description: `The loaded page is capped at ${outcome.limit} rows, so unresolved rows older than this page may exist. This is a lower bound, not a total.`,
        },
      );
    } else if (outcome.kind === "clean") {
      toast.success("Recomputed: no unresolved discrepancies in the live queue.");
    } else {
      toast.warning(`Recomputed: ${outcome.openCount} unresolved discrepanc${outcome.openCount === 1 ? "y" : "ies"} in the live queue.`, {
        description: "Resolve each above or refund via Refunds.",
      });
    }
  };

  return (
    <div className="space-y-6 font-sans text-xs">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <PageHeader
          title="Financial Reconciliation & Deduplication Engine"
          description="Ledger integrity verification desk. Detect and resolve amount mismatches, uncaptured checkouts, duplicate webhook firings, and missing merchant signatures."
          breadcrumbs={[{ label: "Reconciliation Desk" }]}
        />

        <div className="flex gap-2 self-start md:self-center">
          <AdminButton
            variant="outline"
            size="sm"
            onClick={handleRunReconciliationRun}
            isLoading={isSyncingLedger}
          >
            <RefreshCw size={13} className={`mr-1.5 ${isSyncingLedger ? "animate-spin" : ""}`} />
            <span>Scan Ledger Discrepancies</span>
          </AdminButton>
        </div>
      </div>

      {/* Top statistics rows */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <AdminCard className="relative overflow-hidden border-l-4 border-l-amber-500">
          <span className="block text-[9px] font-black text-amber-500 uppercase tracking-widest font-mono">
            UNRESOLVED DISCREPANCIES
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {queueMeasured ? `${unresolvedCount}${countQualifier}` : "—"}
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            {countCaption("Pending manual clearing & audits")}
          </span>
        </AdminCard>

        <AdminCard className="relative overflow-hidden border-l-4 border-l-accent">
          <span className="block text-[9px] font-black text-accent dark:text-accent-light uppercase tracking-widest font-mono">
            DUPLICATE ALERTS
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {duplicatesAvailable ? duplicates.filter((dup) => dup.status === "UNRESOLVED").length : "—"}
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            {duplicatesAvailable
              ? "Demo fixture queue from the local payment store — no live duplicate source; actions touch demo rows only"
              : "Not measured — no live duplicate source; demo queue disabled in this build"}
          </span>
        </AdminCard>

        <AdminCard className="relative overflow-hidden border-l-4 border-l-emerald-600">
          <span className="block text-[9px] font-black text-emerald-600 uppercase tracking-widest font-mono">
            RESOLVED ALERTS
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 mt-1 dark:text-white">
            {queueMeasured ? `${resolvedCount}${countQualifier}` : "—"}
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            {countCaption("Resolved rows in the live discrepancy queue")}
          </span>
        </AdminCard>

        <AdminCard className="relative overflow-hidden bg-gradient-to-br from-primary to-[#0A321A] text-white">
          <span className="block text-[9px] font-black text-green-200 uppercase tracking-widest font-mono">
            LEDGER COHERENCE
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-white mt-1">
            {coherencePct === null ? "—" : `${coherencePct.toFixed(2)}%`}
          </span>
          <span className="block text-[10px] text-green-200 font-mono mt-1">
            {coherencePct !== null
              ? "Computed from the live discrepancy registry"
              : pageCapped
                ? `Not measured — the loaded page is capped at ${coverageLimit} rows, so ledger coherence cannot be asserted`
                : "Not measured — live queue unavailable, loading or empty"}
          </span>
        </AdminCard>
      </div>

      {/* Main Reconciliation Workspace Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Discrepancies listing (occupies 2/3 space) */}
        <div className="lg:col-span-2 space-y-6">
          {/* Discrepancy Filter Header */}
          <AdminCard className="p-4">
            <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
              {/* Search bar */}
              <div className="relative w-full sm:flex-1">
                <input
                  type="text"
                  aria-label="Search discrepancies"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search discrepancy registry by ID, order reference..."
                  className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800/80 rounded-xl py-2 px-4 pl-10 text-xs font-semibold focus:outline-none"
                />
                <Search
                  size={13}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400"
                />
              </div>

              {/* Filter Type */}
              <select
                aria-label="Filter by deviation type"
                value={selectedType}
                onChange={(e) => setSelectedType(e.target.value)}
                className="w-full sm:w-48 bg-gray-50 dark:bg-gray-900 border border-gray-50 dark:border-gray-800/80 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none dark:text-white"
              >
                <option value="all">All Deviation Types</option>
                <option value="AMOUNT_MISMATCH">Amount Mismatch</option>
                <option value="DUPLICATE_PAYMENT">Duplicate Webhook</option>
                <option value="FAILED_CAPTURE">Failed Capture</option>
                <option value="MISSING_PAYMENT">Missing Handshake</option>
              </select>
            </div>
          </AdminCard>

          {/* Discrepancies stream */}
          <AdminCard
            title="Gateway vs Database Discrepancy Ledger"
            subtitle={`${filteredDiscrepancies.length}${countQualifier} discrepancy warning${filteredDiscrepancies.length === 1 && !pageCapped ? '' : 's'} across system threads.${pageCapped ? ` The loaded page is full (${coverageLimit} rows), so older rows may exist beyond it.` : ''} Resolutions are recorded server-side; re-checks run automatically on every payment event. "Mark resolved" records the review decision only — no money moves from this board.`}
          >
            {!canPerformReconciliation && (
              <p
                id="reconciliation-role-reason"
                className="mb-4 rounded-xl border border-gray-100 bg-gray-50/60 p-3 text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:border-gray-800 dark:bg-gray-900/40 dark:text-gray-400"
              >
                Review-only role: Sync Recheck and Mark resolved are limited to brand owner or
                developer. Actions stay blocked, and the server records no resolution.
              </p>
            )}
            {listView !== "list" ? (
              <div className="py-8 text-center text-gray-400 font-mono">
                {DISCREPANCY_LIST_MESSAGES[listView]}
              </div>
            ) : (
              <div className="space-y-4 font-sans text-xs">
                {filteredDiscrepancies.map((d) => {
                  const isResolved = d.status === "RESOLVED";

                  return (
                    <div
                      key={d.id}
                      className={`border rounded-[20px] p-5 space-y-4 transition-all relative overflow-hidden ${
                        isResolved
                          ? "bg-gray-50/20 dark:bg-gray-900/10 border-gray-100 dark:border-gray-900"
                          : "bg-white dark:bg-[#1C1C1C]/40 border-gray-150 dark:border-gray-800"
                      }`}
                    >
                      {/* Top status line */}
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-2.5 py-0.5 rounded font-mono text-[9px] font-black uppercase ${
                              isResolved
                                ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/25 dark:text-emerald-400"
                                : "bg-amber-50 text-amber-600 dark:bg-amber-950/25 dark:text-amber-400"
                            }`}
                          >
                            {d.type.replace("_", " ")}
                          </span>

                          <span className="font-mono text-gray-400 font-bold text-[10px]">
                            ID: {d.id}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 text-[10px] font-bold font-mono">
                          {isResolved ? (
                            <span className="text-emerald-600 flex items-center gap-1">
                              <CheckCircle size={12} />
                              <span>RESOLVED</span>
                            </span>
                          ) : (
                            <span className="text-amber-500 flex items-center gap-1">
                              <AlertCircle size={12} />
                              <span>UNRESOLVED DRIFT</span>
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Content Comparison block */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-y border-gray-50 dark:border-gray-800/40 py-3 font-sans">
                        <div>
                          <span className="block text-[9px] font-bold text-gray-400 uppercase">
                            Internal DB Record
                          </span>
                          <span className="block font-black text-gray-800 dark:text-gray-200 mt-1">
                            ₹{(d.internalAmountPaise / 100).toFixed(2)}
                          </span>
                          <span className="block text-[9px] text-gray-400 font-mono mt-0.5">
                            Order Ref: {d.orderId}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[9px] font-bold text-gray-400 uppercase">
                            Razorpay API Payload
                          </span>
                          <span className="block font-black text-accent dark:text-accent-light mt-1 font-mono">
                            ₹{(d.gatewayAmountPaise / 100).toFixed(2)}
                          </span>
                          <span className="block text-[9px] text-gray-400 font-mono mt-0.5">
                            Payment ID: {d.paymentId}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[9px] font-bold text-gray-400 uppercase">
                            Audit Trail Variance
                          </span>
                          <span
                            className={`block font-black mt-1 font-mono ${
                              d.gatewayAmountPaise - d.internalAmountPaise === 0
                                ? "text-emerald-600"
                                : "text-red-500"
                            }`}
                          >
                            ₹{((d.gatewayAmountPaise - d.internalAmountPaise) / 100).toFixed(2)}
                          </span>
                          <span className="block text-[9px] text-gray-400 font-mono mt-0.5">
                            Variance Margin
                          </span>
                        </div>
                      </div>

                      {/* Explanation of drift */}
                      <div className="space-y-1">
                        <span className="block text-[9px] font-black text-gray-400 uppercase font-mono">
                          Drift Analysis Diagnostic:
                        </span>
                        <p className="text-gray-500 leading-normal text-[11px] font-medium font-sans">
                          {d.reason}
                        </p>
                      </div>

                      {/* Resolve actions */}
                      <div className="flex items-center justify-between pt-3 border-t border-gray-50 dark:border-gray-800/40">
                        {paymentDetailFixturesAvailable ? (
                          <Link
                            to={`/admin/payments/${d.paymentId}`}
                            className="text-[10px] font-black uppercase text-primary dark:text-emerald-400 hover:underline font-mono inline-flex items-center gap-1"
                          >
                            <Link2 size={10} />
                            <span>Audit Payment Flow</span>
                          </Link>
                        ) : (
                          <button
                            type="button"
                            aria-disabled="true"
                            title="Payment detail has no live source in this build"
                            onClick={() =>
                              toast.info(
                                "Payment detail is disabled: its route renders demo fixtures, not this discrepancy's live payment.",
                                {
                                  description:
                                    "Reconciliation and refunds are handled server-side, not from this board.",
                                },
                              )
                            }
                            className="text-[10px] font-black uppercase text-gray-400 font-mono inline-flex items-center gap-1 cursor-not-allowed"
                          >
                            <Link2 size={10} />
                            <span>Audit Payment Flow (unavailable)</span>
                          </button>
                        )}

                        {!isResolved && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleRecheckDiscrepancy(d.id)}
                              // A11Y lane: aria-disabled keeps the control
                              // focusable and described; the handler still
                              // fails closed with an access-denied toast.
                              aria-disabled={!canPerformReconciliation || undefined}
                              aria-describedby={
                                !canPerformReconciliation
                                  ? "reconciliation-role-reason"
                                  : undefined
                              }
                              title={
                                !canPerformReconciliation
                                  ? "Requires brand owner or developer role"
                                  : undefined
                              }
                              className="px-3 py-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 text-[10px] font-extrabold uppercase transition-all cursor-pointer font-sans aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                            >
                              Sync Recheck
                            </button>
                            <button
                              type="button"
                              onClick={() => handleResolveDiscrepancy(d.id)}
                              aria-disabled={!canPerformReconciliation || undefined}
                              aria-describedby={
                                !canPerformReconciliation
                                  ? "reconciliation-role-reason"
                                  : undefined
                              }
                              title={
                                !canPerformReconciliation
                                  ? "Requires brand owner or developer role"
                                  : "Records the resolution decision only — no money moves from this action"
                              }
                              className="px-3 py-1.5 rounded-lg bg-primary text-white hover:bg-[#0B3A1D] text-[10px] font-extrabold uppercase transition-all cursor-pointer shadow-sm font-sans aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                            >
                              Mark resolved
                            </button>
                          </div>
                        )}

                        {isResolved && d.resolvedAt && (
                          <div className="text-[10px] text-gray-400 font-mono">
                            Resolved by {displayOperatorName(d.resolvedBy, "Unknown operator")} on{" "}
                            {d.resolvedAt}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </AdminCard>
        </div>

        {/* Duplicate checkout attempts (occupies 1/3 space) */}
        <div className="space-y-6">
          <AdminCard
            title="Deduplication Analytics Sandbox"
            subtitle={
              duplicatesAvailable
                ? "Local demo queue — no live duplicate source is wired yet. Actions here touch demo rows only."
                : "Demo-only surface — disabled in this build."
            }
          >
            {!duplicatesAvailable ? (
              <DemoSurfaceUnavailable what="Duplicate-checkout queue" />
            ) : duplicates.length === 0 ? (
              <div className="py-6 text-center text-gray-400 font-mono">
                No duplicate alerts reported.
              </div>
            ) : (
              <div className="space-y-4 font-sans text-xs">
                {duplicates.map((dup) => {
                  const isUnresolved = dup.status === "UNRESOLVED";

                  return (
                    <div
                      key={dup.id}
                      className="border border-gray-100 dark:border-gray-800 p-4 rounded-xl space-y-3 relative overflow-hidden bg-white dark:bg-gray-950/40"
                    >
                      {/* Top headers */}
                      <div className="flex items-center justify-between">
                        <span className="text-[9px] font-black uppercase text-red-500 bg-red-50 dark:bg-red-950/20 px-2 py-0.5 rounded font-mono">
                          {dup.probability} Match
                        </span>

                        <span className="text-[10px] font-bold font-mono uppercase text-gray-400">
                          {dup.status}
                        </span>
                      </div>

                      {/* Info layout */}
                      <div className="space-y-2 text-xs border-y border-gray-50 dark:border-gray-800/40 py-2.5 font-sans">
                        <div className="flex justify-between items-center">
                          <span className="text-gray-400 font-medium">Customer:</span>
                          <span className="font-extrabold text-gray-900 dark:text-white">
                            {dup.customer.name}
                          </span>
                        </div>
                        <div className="flex justify-between items-center font-mono">
                          <span className="text-gray-400 font-sans font-medium">
                            Checkout Delta:
                          </span>
                          <span className="font-bold text-gray-800 dark:text-gray-200">
                            {dup.timeDiff}
                          </span>
                        </div>
                        <div className="flex justify-between items-center font-mono">
                          <span className="text-gray-400 font-sans font-medium">
                            Order Reference:
                          </span>
                          <span className="font-bold text-accent dark:text-accent-light">{dup.orderId}</span>
                        </div>
                        <div className="flex justify-between items-center font-mono">
                          <span className="text-gray-400 font-sans font-medium">Amount:</span>
                          <span className="font-black text-gray-900 dark:text-white">
                            ₹{(dup.amountPaise / 100).toFixed(2)}
                          </span>
                        </div>
                        <div className="flex justify-between items-center font-mono">
                          <span className="text-gray-400 font-sans font-medium">Gateway:</span>
                          <span className="text-gray-500 text-[10px] uppercase font-bold">
                            {dup.gateway}
                          </span>
                        </div>
                      </div>

                      {/* Interactive duplicate actions */}
                      {isUnresolved ? (
                        <div className="grid grid-cols-3 gap-1.5 pt-1.5">
                          <button
                            onClick={() => handleDuplicateAction(dup.orderId, "ignore")}
                            className="py-2 text-center text-gray-500 font-bold hover:text-gray-900 border border-gray-150 dark:border-gray-800 rounded-lg text-[9px] uppercase transition-all cursor-pointer bg-gray-50 dark:bg-transparent"
                          >
                            Ignore
                          </button>
                          <button
                            onClick={() => handleDuplicateAction(dup.orderId, "investigate")}
                            className="py-2 text-center text-amber-600 hover:text-amber-700 font-bold border border-amber-200/50 rounded-lg text-[9px] uppercase transition-all cursor-pointer bg-amber-50/15"
                          >
                            Investigate
                          </button>
                          <button
                            onClick={() => handleDuplicateAction(dup.orderId, "merge")}
                            className="py-2 text-center bg-primary text-white hover:bg-[#0B3A1D] font-bold rounded-lg text-[9px] uppercase transition-all cursor-pointer shadow-sm"
                          >
                            Merge Txns
                          </button>
                        </div>
                      ) : (
                        <div className="p-2 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-400 rounded-lg font-bold text-center tracking-wider text-[9px]">
                          Action applied: {dup.status}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </AdminCard>
        </div>
      </div>
    </div>
  );
};
export default AdminReconciliationPage;
