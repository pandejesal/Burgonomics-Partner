import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AdminButton } from "@/admin/components/Buttons";
import { AdminCard } from "@/admin/components/Cards";
import {
  partnerFunctionsApi,
  UNMATCHED_REVIEW_NOTE_MAX,
  type PetpoojaUnmatchedDecision,
  type PetpoojaUnmatchedStatusFilter,
  type UnmatchedPetpoojaRow,
} from "@/services/partnerFunctionsApi";
import {
  canReviewPetpoojaUnmatched,
  UNMATCHED_REVIEW_DENIED_COPY,
} from "@/services/petpoojaUnmatchedRoles";
import { useAuthStore } from "@/stores/authStore";
import {
  unmatchedPetpoojaRowView,
  type UnmatchedPetpoojaKind,
  type UnmatchedPetpoojaRowView,
} from "./unmatchedPetpoojaRows";
import { AlertTriangle, CheckCircle, Clock, Inbox } from "lucide-react";
import { toast } from "sonner";

/**
 * "Unmatched events" review surface for the Queue Dashboard.
 *
 * The server (`GET /petpooja/unmatched` + both `.../review` POSTs) is the only
 * source of truth: this panel loads the parked queues, renders the evidence
 * that IS on each row, and records an ACK-only decision. Nothing here replays a
 * parked callback onto an order, product or stock field — a decision is written
 * to the park document alone, exactly as the server's v1 contract states.
 *
 * States are explicit: loading, load failure (with Retry — never painted as an
 * empty queue), honest empty, and rendered rows. Reviewed/ignored rows are
 * read-only, so a decision can never be overwritten from the UI.
 */

type LoadPhase = "loading" | "ok" | "failed";

const VERDICT_LABEL: Record<UnmatchedPetpoojaRowView["verdict"], string> = {
  open: "OPEN",
  reviewed: "REVIEWED",
  ignored: "IGNORED",
};

const VERDICT_TONE: Record<UnmatchedPetpoojaRowView["verdict"], string> = {
  open: "bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/20",
  reviewed:
    "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/20",
  ignored: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300 border-gray-200 dark:border-gray-700",
};

function Evidence({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <span className="block text-[9px] font-bold uppercase tracking-wider text-gray-400">
        {label}
      </span>
      <span className="block text-[11px] font-mono font-semibold text-gray-700 dark:text-gray-300 break-all">
        {value}
      </span>
    </div>
  );
}

const DASH = "—";

export function PetpoojaUnmatchedPanel() {
  const [filter, setFilter] = useState<PetpoojaUnmatchedStatusFilter>("open");
  const [phase, setPhase] = useState<LoadPhase>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orders, setOrders] = useState<UnmatchedPetpoojaRow[]>([]);
  const [stock, setStock] = useState<UnmatchedPetpoojaRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [busyDecision, setBusyDecision] = useState<PetpoojaUnmatchedDecision | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  // Guards a stale response from a superseded read (filter switch or Retry).
  const loadAttemptRef = useRef(0);

  const { user } = useAuthStore();
  const mayReview = canReviewPetpoojaUnmatched(user?.role);

  /**
   * `initial` swaps the whole panel into the loading state (first load and
   * filter switches, where old rows belong to a different filter). `refresh`
   * keeps the rendered rows while it re-reads (Retry after an action), so a
   * decision does not blank the queue.
   */
  const load = useCallback(
    async (status: PetpoojaUnmatchedStatusFilter, mode: "initial" | "refresh") => {
      const attempt = ++loadAttemptRef.current;
      setLoadError(null);
      if (mode === "initial") {
        setPhase("loading");
        setOrders([]);
        setStock([]);
      } else {
        setRefreshing(true);
      }
      try {
        const result = await partnerFunctionsApi.listUnmatchedPetpooja(status);
        if (attempt !== loadAttemptRef.current) return;
        // Arrays are optional on the wire; a missing queue is an empty queue.
        setOrders(Array.isArray(result?.orders) ? result.orders : []);
        setStock(Array.isArray(result?.stock) ? result.stock : []);
        setPhase("ok");
      } catch (error) {
        if (attempt !== loadAttemptRef.current) return;
        setLoadError(error instanceof Error ? error.message : String(error));
        setPhase("failed");
      } finally {
        if (attempt === loadAttemptRef.current) setRefreshing(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load(filter, "initial");
  }, [filter, load]);

  const recordDecision = async (
    view: UnmatchedPetpoojaRowView,
    decision: PetpoojaUnmatchedDecision,
  ) => {
    if (!mayReview) {
      toast.error(UNMATCHED_REVIEW_DENIED_COPY);
      return;
    }
    if (!view.id) {
      toast.error("This parked event has no review id — reload the queue and try again.");
      return;
    }
    const note = (notes[view.key] ?? "").trim();
    setBusyKey(view.key);
    setBusyDecision(decision);
    try {
      const payload = { status: decision, ...(note ? { note } : {}) };
      const result =
        view.kind === "order"
          ? await partnerFunctionsApi.reviewUnmatchedPetpoojaOrder(view.id, payload)
          : await partnerFunctionsApi.reviewUnmatchedPetpoojaStock(view.id, payload);
      if (result?.alreadyReviewed === true) {
        toast.info("Already reviewed — the earlier decision was kept.");
      } else {
        toast.success(
          decision === "reviewed"
            ? "Parked event marked reviewed."
            : "Parked event ignored.",
        );
      }
      setNotes((prev) => {
        if (!(view.key in prev)) return prev;
        const next = { ...prev };
        delete next[view.key];
        return next;
      });
      // Reload so the row leaves the `open` queue (or shows its stored verdict
      // under `all`) — the server is the source of truth, not local state.
      await load(filter, "refresh");
    } catch (error) {
      toast.error(
        `Could not record the decision: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      setBusyKey(null);
      setBusyDecision(null);
    }
  };

  const changeNote = (key: string, value: string) => {
    setNotes((prev) => ({ ...prev, [key]: value }));
  };

  const renderRow = (
    row: UnmatchedPetpoojaRow,
    kind: UnmatchedPetpoojaKind,
    index: number,
  ) => {
    const view = unmatchedPetpoojaRowView(row, kind, index);
    const anyBusy = busyKey !== null;
    const thisBusy = busyKey === view.key ? busyDecision : null;

    return (
      <div
        key={view.key}
        className="rounded-xl border border-gray-100 dark:border-gray-800 p-4 bg-gray-50/50 dark:bg-gray-900/20 font-sans"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-gray-100 dark:border-gray-800/50 pb-2.5 mb-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 font-mono text-[9px] font-black uppercase tracking-wider">
              {kind === "order" ? "Order callback" : "Stock toggle"}
            </span>
            <span className="font-mono text-[10px] text-gray-400 font-bold break-all">
              Park ID: {view.id ?? "Unknown"}
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className={`px-2 py-0.5 rounded border font-mono text-[9px] font-black uppercase tracking-wider ${VERDICT_TONE[view.verdict]}`}
            >
              {VERDICT_LABEL[view.verdict]}
            </span>
            {view.trusted !== null && (
              <span
                className={`px-2 py-0.5 rounded border font-mono text-[9px] font-bold uppercase tracking-wider ${
                  view.trusted
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-300 dark:border-emerald-900/60"
                    : "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/20 dark:text-red-300 dark:border-red-900/60"
                }`}
              >
                {view.trusted ? "Signature trusted" : "Signature untrusted"}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {kind === "order" ? (
            <>
              <Evidence
                label="Order ref"
                value={
                  view.orderId ? (
                    <Link
                      to={`/orders/${encodeURIComponent(view.orderId)}`}
                      className="text-primary dark:text-emerald-400 hover:underline"
                    >
                      {view.orderId}
                    </Link>
                  ) : (
                    DASH
                  )
                }
              />
              <Evidence label="POS order id" value={view.posOrderId ?? DASH} />
              <Evidence label="Callback ref" value={view.callbackOrderId ?? DASH} />
              <Evidence label="Raw status" value={view.rawStatus ?? DASH} />
              <Evidence label="Park status" value={view.parkStatus ?? DASH} />
              <Evidence label="Branch" value={view.branchId ?? DASH} />
              <Evidence label="Rest ID" value={view.restId ?? DASH} />
              <Evidence label="Received" value={view.receivedAtLabel} />
              <Evidence
                label="History"
                value={view.historyCount === 0 ? DASH : `${view.historyCount} event(s)`}
              />
            </>
          ) : (
            <>
              <Evidence label="Item id" value={view.itemId ?? DASH} />
              <Evidence
                label="Requested stock"
                value={
                  view.inStock === null
                    ? DASH
                    : view.inStock
                      ? "On (in stock)"
                      : "Off (out of stock)"
                }
              />
              <Evidence label="Branch" value={view.branchId ?? DASH} />
              <Evidence label="Rest ID" value={view.restId ?? DASH} />
              <Evidence label="Received" value={view.receivedAtLabel} />
              <Evidence label="Park status" value={view.parkStatus ?? DASH} />
            </>
          )}
        </div>

        <p className="mt-3 text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">
          <span className="text-[9px] font-bold uppercase tracking-wider text-gray-400 mr-2">
            Reason
          </span>
          {view.reason ?? "No reason recorded on the park document."}
        </p>

        {view.historyCount > 0 && (
          <p className="mt-1 text-[10px] font-mono font-semibold text-gray-500 dark:text-gray-400">
            History: {view.historyCount} event(s)
            {view.latestHistoryLabel ? ` · latest ${view.latestHistoryLabel}` : ""}
          </p>
        )}

        {view.verdict !== "open" ? (
          <div className="mt-3 rounded-lg border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/60 dark:bg-emerald-950/10 px-3 py-2 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
            {view.verdict === "reviewed" ? "Reviewed" : "Ignored"} by{" "}
            {view.reviewedBy ?? "an unknown reviewer"}
            {view.reviewedAtLabel ? ` · ${view.reviewedAtLabel}` : ""}
            {view.reviewNote ? ` · Note: ${view.reviewNote}` : ""}
          </div>
        ) : mayReview ? (
          <div className="mt-3 flex flex-col md:flex-row md:items-center gap-2">
            <input
              type="text"
              value={notes[view.key] ?? ""}
              onChange={(event) => changeNote(view.key, event.target.value)}
              maxLength={UNMATCHED_REVIEW_NOTE_MAX}
              placeholder={`Optional note (max ${UNMATCHED_REVIEW_NOTE_MAX} characters)`}
              aria-label={`Review note for parked ${kind} event ${view.id ?? view.key}`}
              disabled={anyBusy}
              className="flex-1 min-w-[200px] rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] px-3 py-2 text-xs font-sans text-gray-700 dark:text-gray-200 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
            />
            <div className="flex gap-2">
              <AdminButton
                variant="primary"
                size="sm"
                isLoading={thisBusy === "reviewed"}
                disabled={anyBusy}
                aria-label={`Mark parked ${kind} event ${view.id ?? view.key} reviewed`}
                onClick={() => void recordDecision(view, "reviewed")}
              >
                Mark reviewed
              </AdminButton>
              <AdminButton
                variant="outline"
                size="sm"
                isLoading={thisBusy === "ignored"}
                disabled={anyBusy}
                aria-label={`Ignore parked ${kind} event ${view.id ?? view.key}`}
                onClick={() => void recordDecision(view, "ignored")}
              >
                Ignore
              </AdminButton>
            </div>
          </div>
        ) : (
          <p className="mt-3 text-[11px] font-semibold text-gray-500 dark:text-gray-400">
            {UNMATCHED_REVIEW_DENIED_COPY}
          </p>
        )}
      </div>
    );
  };

  const emptyCopy = (kind: UnmatchedPetpoojaKind) =>
    filter === "open"
      ? `No open parked ${kind === "order" ? "order" : "stock"} events — nothing is waiting for review.`
      : `No parked ${kind === "order" ? "order" : "stock"} events recorded.`;

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800 rounded-[20px] p-4 shadow-sm flex flex-wrap gap-3 items-center justify-between font-sans">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Inbox size={14} className="text-primary dark:text-emerald-400" />
            <span className="text-xs font-black uppercase tracking-wider text-gray-800 dark:text-gray-200">
              Unmatched events
            </span>
          </div>
          <p className="mt-1 text-[10px] font-semibold text-gray-400 max-w-xl leading-relaxed">
            Inbound Petpooja callbacks the server could not match to a local order
            or product. A decision is recorded on the park document only — this
            queue never re-applies a parked callback to an order, product or stock
            field.
            {phase === "ok"
              ? ` Showing ${orders.length} order event(s) and ${stock.length} stock event(s).`
              : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Review queue filter"
            className="flex rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden"
          >
            {(
              [
                ["open", "Open"],
                ["all", "All"],
              ] as Array<[PetpoojaUnmatchedStatusFilter, string]>
            ).map(([value, label]) => {
              const active = filter === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(value)}
                  className={`px-3 py-2 text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer ${
                    active
                      ? "bg-primary text-white dark:bg-accent"
                      : "bg-white dark:bg-[#1A1A1A] text-gray-500 hover:text-gray-800 dark:hover:text-gray-200"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <AdminButton
            variant="outline"
            size="sm"
            isLoading={refreshing}
            onClick={() => void load(filter, "refresh")}
          >
            Refresh
          </AdminButton>
        </div>
      </div>

      {phase === "failed" && (
        <div
          role="alert"
          className="rounded-[20px] border border-red-200 dark:border-red-900/50 bg-red-50/75 dark:bg-red-950/15 p-5 flex flex-wrap items-center gap-4 font-sans"
        >
          <AlertTriangle size={20} className="text-red-500 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold text-gray-800 dark:text-gray-200">
              Could not load the Petpooja review queue
              {loadError ? `: ${loadError}` : "."}
            </p>
            <p className="text-[11px] font-semibold text-gray-500 dark:text-gray-400 mt-1">
              Nothing from this queue is shown — this is not an empty queue.
            </p>
          </div>
          <AdminButton variant="outline" size="sm" onClick={() => void load(filter, "initial")}>
            Retry
          </AdminButton>
        </div>
      )}

      {phase === "loading" && (
        <div
          role="status"
          className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-10 text-center font-sans"
        >
          <Clock
            size={24}
            className="mx-auto mb-2 text-gray-300 dark:text-gray-600 animate-spin"
          />
          <p className="text-xs font-semibold text-gray-500 dark:text-gray-400">
            Loading the Petpooja review queue…
          </p>
        </div>
      )}

      {phase === "ok" && (
        <>
          <AdminCard
            title="Parked order events"
            subtitle="Order-status callbacks parked in unmatched_petpooja_orders"
          >
            {orders.length === 0 ? (
              <div className="text-center py-10 text-gray-400 font-sans">
                <CheckCircle size={24} className="mx-auto mb-2 text-gray-300 dark:text-gray-600" />
                <p className="text-xs font-semibold">{emptyCopy("order")}</p>
              </div>
            ) : (
              <div className="space-y-4">{orders.map((row, index) => renderRow(row, "order", index))}</div>
            )}
          </AdminCard>

          <AdminCard
            title="Parked stock events"
            subtitle="Item On/Off toggles parked in unmatched_petpooja_stock"
          >
            {stock.length === 0 ? (
              <div className="text-center py-10 text-gray-400 font-sans">
                <CheckCircle size={24} className="mx-auto mb-2 text-gray-300 dark:text-gray-600" />
                <p className="text-xs font-semibold">{emptyCopy("stock")}</p>
              </div>
            ) : (
              <div className="space-y-4">{stock.map((row, index) => renderRow(row, "stock", index))}</div>
            )}
          </AdminCard>
        </>
      )}
    </div>
  );
}
