import React, { useState, useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { Link } from "react-router-dom";
import {
  RefreshCw,
  Activity,
  Server,
  ShieldCheck,
  Timer,
  Wifi,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { useAdmin } from "../hooks/useAdmin";
import { toast } from "sonner";
import { adminPaymentsService, DISCREPANCY_PAGE_LIMIT } from "../services/adminPaymentsService";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

/**
 * Unresolved discrepancy count from RAW `payment_discrepancies` documents.
 *
 * The page used to test `d.status === "UNRESOLVED"`, a display token that only
 * `mapServerDiscrepancy` (AdminReconciliationPage) produces. Every server writer
 * stores `status: "needs_review"` and the resolver stores `"resolved"`, so the
 * retry-queue KPI was permanently 0 - including during a double-capture storm -
 * and "clear queue" answered "already empty" with rows waiting.
 *
 * A row with NO status is counted as unresolved: an unreadable row must stay
 * visible to an operator, never silently vanish from the health signal.
 * `"UNRESOLVED"` is still accepted so a future mapper-produced row cannot
 * double-regress.
 */
export function countUnresolvedDiscrepancies(rows: ReadonlyArray<{ status?: unknown }>): number {
  return rows.filter((row) => {
    const status = typeof row?.status === "string" ? row.status.trim().toUpperCase() : "";
    if (!status) return true;
    return status === "NEEDS_REVIEW" || status === "UNRESOLVED";
  }).length;
}

/**
 * What the queue re-check may claim right now. A snapshot that has not arrived
 * (loading) or whose listener failed (error) measured nothing, so it must never
 * answer "already empty".
 */
export type RetryQueueAction = "denied" | "not-measured" | "empty" | "remaining";

export function resolveRetryQueueAction(input: {
  canModify: boolean;
  state: "loading" | "ready" | "error";
  count: number;
}): RetryQueueAction {
  if (!input.canModify) return "denied";
  if (input.state !== "ready") return "not-measured";
  return input.count === 0 ? "empty" : "remaining";
}

/**
 * W5-R3-F1: the page used to describe a platform that does not exist — a Redis
 * broker, BullMQ workers, a five-thread concurrency pool, exponential backoff
 * retries, a malformed `* /60 * * * *` cron and a Postgres ledger the
 * reconciliation compared against. None of that is deployed. The KPI that the
 * "BULLMQ RETRY QUEUE" card rendered was always this Firestore query:
 * `payment_discrepancies` documents whose status is unresolved.
 */
export const DISCREPANCY_SOURCE = "payment_discrepancies";

/** No cache/queue layer exists — the same truth SystemCacheTab states. */
export const NO_CACHE_LAYER_COPY =
  "No cache layer (Redis or otherwise) is deployed for this backend.";

/**
 * The payment-recovery schedulers that DO exist in this backend
 * (`functions/src/index.ts`, all on Asia/Kolkata). The shared module also feeds
 * the system cron-jobs tab. There is no hourly Razorpay-vs-ledger comparison
 * job, which is what the old card claimed.
 */
import { SCHEDULED_PAYMENT_RECOVERY_JOBS } from "./scheduledJobs";

export { SCHEDULED_PAYMENT_RECOVERY_JOBS };

export const AdminPaymentHealthPage: React.FC = () => {
  const { role } = useAdmin();

  // Health parameters state
  const [circuitBreakerState] = useState<
    "CLOSED" | "OPEN" | "HALF_OPEN" | "UNKNOWN"
  >("UNKNOWN");
  const [retryQueueCount, setRetryQueueCount] = useState(0);
  // W6-R3-F3: the listener reads a bounded page; `capped` says the page was
  // full, so the count is a lower bound ("100+"), never a total.
  const [discrepancyCoverage, setDiscrepancyCoverage] = useState<{
    limit: number;
    capped: boolean;
  }>({ limit: DISCREPANCY_PAGE_LIMIT, capped: false });
  // The queue starts unmeasured: 0 items is only a fact after a snapshot.
  const [discrepancyState, setDiscrepancyState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [apiPing, setApiPing] = useState<number | null>(null);
  // W11-R3-F2: what the LAST probe measured. `idle` = never run; a failed or
  // unhealthy probe leaves NO current reading (the previous latency belongs to
  // an earlier moment and must not render as "now").
  const [probeState, setProbeState] = useState<"idle" | "measured" | "unhealthy" | "error">(
    "idle",
  );
  const [discrepancies, setDiscrepancies] = useState<any[]>([]);
  // Real probe history — appended on each successful Run Probe Check.
  const [latencyHistory, setLatencyHistory] = useState<{ time: string; apiPingMs: number }[]>([]);

  // RBAC checks
  const canModifyInfrastructure = role === "brand_owner" || role === "developer";

  useEffect(() => {
    const unsubscribe = adminPaymentsService.listenLiveDiscrepancies(
      (data) => {
        setDiscrepancies(data);
        setRetryQueueCount(countUnresolvedDiscrepancies(data));
        setDiscrepancyState("ready");
      },
      (err) => {
        console.error("Discrepancy listener error", err);
        // The count below is now unmeasured, not zero.
        setDiscrepancyState("error");
      },
      DISCREPANCY_PAGE_LIMIT,
      (coverage) => setDiscrepancyCoverage(coverage),
    );
    return () => {
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }, []);

  // Actions
  // Loop 24/120: measures the REAL API liveness endpoint. The old version
  // fabricated latency (210 + random*40) after a timer — a health page that
  // cries healthy during an outage is worse than none.
  const handleRunProbes = async () => {
    setIsRefreshing(true);
    toast.loading("Probing the Burgonomics API...");
    try {
      const res = await partnerFunctionsApi.checkApiHealth();
      const latency = Math.round(res.latencyMs);
      if (res.ok) {
        setApiPing(latency);
        setProbeState("measured");
        // Only a successful probe is a point on the latency history.
        setLatencyHistory((prev) => [
          ...prev.slice(-23),
          {
            time: new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
            apiPingMs: latency,
          },
        ]);
        toast.dismiss();
        toast.success("API responding normally.", {
          description: `Measured latency: ${Math.round(res.latencyMs)}ms${res.service ? ` · ${res.service}` : ""}`,
        });
      } else {
        // The API answered but reported unhealthy: there is no current
        // latency reading, and the old one must not survive as if it were.
        setApiPing(null);
        setProbeState("unhealthy");
        toast.dismiss();
        toast.error("API answered but reported unhealthy — investigate before lunch rush.");
      }
    } catch (err) {
      // An unreachable API measured nothing: clear the stale ping and add no
      // history point.
      setApiPing(null);
      setProbeState("error");
      toast.dismiss();
      toast.error("API unreachable — no health signal.", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  // Loop 24/120 honesty: there is no resolve-all endpoint — the old version
  // zeroed the counter and declared victory while live rows stayed UNRESOLVED
  // (the listener would even restore the count on next snapshot). This now
  // re-reports the live count with resolution directions.
  const handleClearRetryQueue = () => {
    const action = resolveRetryQueueAction({
      canModify: canModifyInfrastructure,
      state: discrepancyState,
      count: retryQueueCount,
    });

    if (action === "denied") {
      toast.error("Access Denied: Your administrative role is unauthorized to re-check this queue.");
      return;
    }

    if (action === "not-measured") {
      toast.error("Discrepancy queue not measured — nothing to claim.", {
        description:
          discrepancyState === "error"
            ? "The live discrepancy listener failed, so the count is unknown, not zero."
            : "Waiting for the first live discrepancy snapshot.",
      });
      return;
    }

    if (action === "empty") {
      toast.success("Discrepancy queue already empty — nothing to resolve.");
      return;
    }
    toast.warning(`Re-checked: ${retryQueueCount} unresolved discrepanc${retryQueueCount === 1 ? "y" : "ies"} remain.`, {
      description: "Resolve each via Refunds (payout) or support Tickets — there is no bulk-resolve yet.",
    });
  };

  return (
    <div className="space-y-6 font-sans text-xs">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <PageHeader
          title="Gateway Health & Telemetry Center"
          description="Operator console for measured API probe latency and the live unresolved payment-discrepancy count. Anything this console cannot measure (webhook dispatch time, circuit-breaker state) is labelled not measured rather than shown as healthy."
          breadcrumbs={[{ label: "Payment Health Core" }]}
        />

        <div className="flex gap-2 self-start md:self-center">
          {canModifyInfrastructure && !Capacitor.isNativePlatform() && (
            <Link to="/admin/settlement-issues" className="inline-flex min-h-9 items-center rounded border border-current px-3 font-medium underline underline-offset-2">
              Capture recovery
            </Link>
          )}
          <AdminButton
            variant="outline"
            size="sm"
            onClick={handleRunProbes}
            isLoading={isRefreshing}
          >
            <RefreshCw size={13} className={`mr-1.5 ${isRefreshing ? "animate-spin" : ""}`} />
            <span>Run Probe Check</span>
          </AdminButton>
        </div>
      </div>

      {/* 4 Health KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        {/* Circuit Breaker */}
        <AdminCard className="relative overflow-hidden">
          <span className="block text-[9px] font-black text-gray-400 uppercase tracking-widest font-mono">
            GATEWAY INTEGRATION CIRCUIT
          </span>
          <div className="flex items-center gap-2 mt-2">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                circuitBreakerState === "CLOSED"
                  ? "bg-emerald-500 animate-pulse"
                  : circuitBreakerState === "HALF_OPEN"
                    ? "bg-amber-500"
                    : circuitBreakerState === "OPEN"
                      ? "bg-red-500 animate-ping"
                      : "bg-gray-400"
              }`}
            />
            <span className="text-xl font-black font-mono tracking-tight text-gray-900 dark:text-white uppercase">
              {circuitBreakerState}
            </span>
          </div>
          <span className="block text-[10px] text-gray-400 font-mono mt-2">
            No live circuit-breaker telemetry yet
          </span>
        </AdminCard>

        {/* Latency */}
        <AdminCard className="relative overflow-hidden">
          <span className="block text-[9px] font-black text-gray-400 uppercase tracking-widest font-mono">
            API PING ROUND-TRIP
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 dark:text-white mt-1">
            {apiPing === null ? "—" : `${apiPing}ms`}
          </span>
          <div className="flex items-center gap-1 text-[10px] text-gray-500 font-bold mt-1">
            <Wifi size={10} />
            <span>
              {apiPing !== null
                ? `Last measured: ${apiPing}ms`
                : probeState === "idle"
                  ? "No probe run yet"
                  : probeState === "unhealthy"
                    ? "Unavailable — API answered unhealthy"
                    : "Unavailable — API unreachable"}
            </span>
          </div>
        </AdminCard>

        {/* Webhook latency */}
        <AdminCard className="relative overflow-hidden">
          <span className="block text-[9px] font-black text-gray-400 uppercase tracking-widest font-mono">
            WEBHOOK DISPATCH TIME
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 dark:text-white mt-1">
            —
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            No webhook telemetry yet
          </span>
        </AdminCard>

        {/* Unresolved payment discrepancies (Firestore), not a worker queue */}
        <AdminCard className="relative overflow-hidden">
          <span className="block text-[9px] font-black text-gray-400 uppercase tracking-widest font-mono">
            UNRESOLVED PAYMENT DISCREPANCIES
          </span>
          <span className="block text-2xl font-black font-mono tracking-tight text-gray-900 dark:text-white mt-1">
            {discrepancyState === "ready"
              ? discrepancyCoverage.capped
                ? `${retryQueueCount}+ items (capped page of ${discrepancyCoverage.limit})`
                : `${retryQueueCount} items`
              : discrepancyState === "error"
                ? "Unavailable"
                : "…"}
          </span>
          <span className="block text-[10px] text-gray-400 font-mono mt-1">
            {discrepancyState === "error"
              ? "Live discrepancy listener failed — count unknown, not zero"
              : discrepancyState === "loading"
                ? "Waiting for the first live discrepancy snapshot"
                : discrepancyCoverage.capped
                  ? `Newest ${discrepancyCoverage.limit} ${DISCREPANCY_SOURCE} documents were read — older unresolved rows may exist`
                  : `Read live from the ${DISCREPANCY_SOURCE} collection`}
          </span>
        </AdminCard>
      </div>

      {/* Telemetry Charts & Infrastructure Diagnosis Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Latency Chart (occupies 2/3) */}
        <div className="lg:col-span-2 space-y-6">
          <AdminCard
            title="Gateway API Latency Diagnostics"
            subtitle="Real round-trip latency measured by probe checks"
          >
            {latencyHistory.length === 0 ? (
              <div className="h-64 flex items-center justify-center text-gray-400 font-sans text-xs">
                No latency history yet — run a probe check to start building the trend.
              </div>
            ) : (
            <div className="h-64 font-mono text-[10px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={latencyHistory}
                  margin={{ top: 10, right: 10, left: -25, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="colorLatency" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0E4825" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#0E4825" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.1} />
                  <XAxis dataKey="time" stroke="#999" fontSize={8} />
                  <YAxis stroke="#999" fontSize={8} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#1A1A1A",
                      border: "none",
                      borderRadius: "12px",
                      color: "#fff",
                      fontSize: "10px",
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="apiPingMs"
                    stroke="#0E4825"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#colorLatency)"
                    name="API ping (ms)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            )}
          </AdminCard>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <AdminCard title="Discrepancy Source & Resolution Path" icon={Server}>
              <div className="space-y-3 font-sans text-xs">
                <div className="flex items-center justify-between gap-3 border-b border-gray-50 dark:border-gray-800/40 pb-2">
                  <span className="font-bold text-gray-500">Source</span>
                  <span className="text-gray-800 dark:text-gray-200 font-mono font-bold text-[10px] text-right">
                    {DISCREPANCY_SOURCE} (live listener)
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 border-b border-gray-50 dark:border-gray-800/40 pb-2">
                  <span className="font-bold text-gray-500">Resolution</span>
                  <span className="text-gray-800 dark:text-gray-200 text-[10px] text-right">
                    Manual per row via Refunds or Tickets — no bulk-resolve endpoint
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 border-b border-gray-50 dark:border-gray-800/40 pb-2">
                  <span className="font-bold text-gray-500">Queue / worker runtime</span>
                  <span className="text-gray-500 text-[10px] text-right">
                    Not deployed — no retry queue or worker pool runs for this table
                  </span>
                </div>
                <p className="text-[10px] text-gray-400 leading-relaxed">
                  {NO_CACHE_LAYER_COPY} Discrepancies are written by the payment webhook and
                  capture paths; this console only counts and lists them.
                </p>

                {retryQueueCount > 0 && (
                  <div className="pt-2">
                    <button
                      onClick={handleClearRetryQueue}
                      className="w-full text-center py-2 bg-red-50 hover:bg-red-100 text-red-600 dark:bg-red-950/15 dark:text-red-400 font-black uppercase tracking-wider text-[9px] rounded-lg transition-all cursor-pointer"
                    >
                      Re-check unresolved queue
                    </button>
                  </div>
                )}
              </div>
            </AdminCard>

            <AdminCard title="Error Rates Diagnostic" icon={Activity}>
              <div className="h-40 flex items-center justify-center text-gray-400 font-sans text-xs">
                Error rate is not measured — no error-rate source exists in this stack.
              </div>
            </AdminCard>
          </div>
        </div>

        {/* Security SSL & Webhook Secrets (occupies 1/3) */}
        <div className="space-y-6">
          <AdminCard title="Security & Integrity Audits" icon={ShieldCheck}>
            <div className="space-y-4 font-sans text-xs leading-normal text-gray-500">
              <div>
                <span className="block text-[9px] font-black text-gray-400 uppercase tracking-wider font-mono">
                  Webhook Signature Verification
                </span>
                <div className="flex items-center gap-1.5 mt-1 text-gray-600 font-bold">
                  <ShieldCheck size={14} />
                  <span>Not probed from this console</span>
                </div>
                <p className="text-[10px] text-gray-400 mt-1 leading-normal">
                  Razorpay webhook signatures are verified server-side in the Cloud
                  Functions handler. This console sends no signed probe, so it cannot
                  report a live verification status.
                </p>
              </div>

              <div>
                <span className="block text-[9px] font-black text-gray-400 uppercase tracking-wider font-mono">
                  SSL / TLS Configuration
                </span>
                <div className="flex items-center gap-1.5 mt-1 text-gray-600 font-bold">
                  <ShieldCheck size={14} />
                  <span>Not probed from this console</span>
                </div>
                <p className="text-[10px] text-gray-400 mt-1 leading-normal">
                  HTTPS and TLS negotiation are terminated by the hosting platform.
                  This console opens no handshake of its own and does not measure the
                  negotiated version.
                </p>
              </div>

              <div className="p-3 bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-xl space-y-1 text-[10px]">
                <span className="font-extrabold text-gray-800 dark:text-gray-200 block">
                  Security Telemetry Snapshot
                </span>
                <div className="font-mono text-gray-400 text-[9px] space-y-0.5 mt-1">
                  <div>SSL Expiry: not monitored from this console</div>
                  <div>IP Access list: managed by platform firewall</div>
                  <div>Auth Protocol: Firebase Identity Token (RSA-256)</div>
                </div>
              </div>
            </div>
          </AdminCard>

          <AdminCard title="Payment Recovery Automation" icon={Timer}>
            <div className="space-y-3 font-sans text-xs text-gray-500 leading-normal">
              <div>
                <span className="block text-[9px] font-black text-gray-400 uppercase tracking-wider font-mono">
                  SCHEDULED RECOVERY JOBS
                </span>
                <ul className="mt-1.5 space-y-1.5">
                  {SCHEDULED_PAYMENT_RECOVERY_JOBS.map((entry) => (
                    <li key={entry.job}>
                      <span className="font-extrabold text-gray-800 dark:text-gray-200 block">
                        {entry.cadence} — {entry.job}
                      </span>
                      <span className="text-[10px] text-gray-400 block">{entry.purpose}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <p className="text-[10px] leading-relaxed">
                These scheduled Cloud Functions jobs (Asia/Kolkata) finish or release stuck
                captures. No hourly Razorpay-versus-ledger comparison job is deployed, and this
                backend has no separate ledger database: discrepancies are listed on this page from
                the {DISCREPANCY_SOURCE} collection and resolved one at a time.
              </p>
              <div className="flex justify-between gap-3 font-mono text-[9px] text-gray-400 border-t border-gray-50 dark:border-gray-800/40 pt-2.5">
                <span>Last run: not read by this console</span>
                <span className="text-gray-400 font-sans text-right">
                  Run history lives in Cloud Functions logs
                </span>
              </div>
            </div>
          </AdminCard>
        </div>
      </div>
    </div>
  );
};
export default AdminPaymentHealthPage;
