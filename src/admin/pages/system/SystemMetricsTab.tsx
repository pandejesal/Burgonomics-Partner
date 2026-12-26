import React, { useCallback, useEffect, useState } from "react";
import { Activity, Boxes, Clock, RefreshCw, ServerCog } from "lucide-react";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import { petpoojaGateway, type QueueOverview } from "@/core/integrations/petpooja";

/**
 * W7-R3-F1 — this tab used to render six chart frames and three profiler
 * panels whose captions named a metrics collector, a SQL query-statistics
 * view, a cache hit-ratio gauge, host CPU counters and a "monitoring
 * pipeline", none of which exist in this stack. Every frame was permanently
 * empty, so the screen implied an observability estate the partner app does
 * not run.
 *
 * What remains is measured or explicitly not measured:
 *   • API health — one real liveness round-trip (GET /health) from the browser;
 *   • Integration queue — the gateway's own KOT outbox read (getQueues);
 *   • Infrastructure — stated as unmeasured, with the reason, and no chart.
 */

type MetricView = "api" | "queue" | "infrastructure";

/** A measured API liveness result — every field comes from the probe. */
type ApiProbe =
  | { state: "not-measured" }
  | { state: "probing" }
  | { state: "ok"; latencyMs: number | null; service: string | null; at: string }
  | { state: "unhealthy"; latencyMs: number | null; at: string }
  | { state: "unreachable"; error: string; at: string };

type QueueRead =
  | { state: "not-read" }
  | { state: "reading" }
  | { state: "ok"; overview: QueueOverview; at: string }
  | { state: "failed"; error: string; at: string };

const CARD = "p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-4";
const HEADING = "block text-xs font-black text-emerald-400 font-mono uppercase tracking-widest";
const CAPTION = "block text-[10px] text-gray-500 font-mono uppercase mt-0.5";

const formatClock = (iso: string): string => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleTimeString("en-IN", { hour12: false });
};

const MetricButton: React.FC<{
  onClick: () => void;
  busy: boolean;
  label: string;
}> = ({ onClick, busy, label }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex items-center gap-1.5 rounded-lg border border-gray-800 bg-black px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-300 transition-colors hover:text-white cursor-pointer"
  >
    <RefreshCw size={11} className={busy ? "animate-spin" : ""} />
    <span>{label}</span>
  </button>
);

const NotMeasured: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="rounded-xl border border-dashed border-gray-800 bg-black/30 p-4 text-[11px] font-mono leading-relaxed text-gray-400">
    {children}
  </div>
);

export const SystemMetricsTab: React.FC = () => {
  const [metricView, setMetricView] = useState<MetricView>("api");
  const [probe, setProbe] = useState<ApiProbe>({ state: "not-measured" });
  const [queueRead, setQueueRead] = useState<QueueRead>({ state: "not-read" });

  const runProbe = useCallback(async () => {
    setProbe({ state: "probing" });
    const at = new Date().toISOString();
    try {
      const res = await partnerFunctionsApi.checkApiHealth();
      const latencyMs =
        typeof res?.latencyMs === "number" && Number.isFinite(res.latencyMs)
          ? Math.round(res.latencyMs)
          : null;
      setProbe(
        res?.ok
          ? { state: "ok", latencyMs, service: res.service ?? null, at }
          : { state: "unhealthy", latencyMs, at },
      );
    } catch (err) {
      setProbe({
        state: "unreachable",
        error: err instanceof Error ? err.message : String(err),
        at,
      });
    }
  }, []);

  const runQueueRead = useCallback(async () => {
    setQueueRead({ state: "reading" });
    const at = new Date().toISOString();
    try {
      // The gateway Proxy throws when VITE_PETPOOJA_ENABLED is off — defer the
      // property access so the throw lands in this catch, not the render tree.
      const overview = await Promise.resolve().then(() => petpoojaGateway.getQueues());
      setQueueRead({ state: "ok", overview, at });
    } catch (err) {
      setQueueRead({
        state: "failed",
        error: err instanceof Error ? err.message : String(err),
        at,
      });
    }
  }, []);

  // Probe once when the tab mounts: the panel is measured, not a placeholder.
  useEffect(() => {
    void runProbe();
  }, [runProbe]);

  useEffect(() => {
    if (metricView === "queue" && queueRead.state === "not-read") void runQueueRead();
  }, [metricView, queueRead.state, runQueueRead]);

  const tabs: Array<[MetricView, string]> = [
    ["api", "API Health"],
    ["queue", "Integration Queue"],
    ["infrastructure", "Infrastructure"],
  ];

  return (
    <div className="space-y-6">
      {/* Category Toggles */}
      <div className="flex items-center gap-2 bg-[#0c130e] border border-gray-800 p-1.5 rounded-xl self-start w-fit">
        {tabs.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={metricView === value}
            onClick={() => setMetricView(value)}
            className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              metricView === value
                ? "bg-primary text-white shadow"
                : "text-gray-400 hover:text-white"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {metricView === "api" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className={CARD}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <span className={HEADING}>API Liveness</span>
                <span className={CAPTION}>Measured — one GET /health round-trip</span>
              </div>
              <MetricButton
                onClick={() => void runProbe()}
                busy={probe.state === "probing"}
                label="Probe API"
              />
            </div>

            {probe.state === "not-measured" || probe.state === "probing" ? (
              <NotMeasured>
                {probe.state === "probing"
                  ? "Probing the Functions API…"
                  : "Not measured yet — run the probe to measure this."}
              </NotMeasured>
            ) : probe.state === "ok" ? (
              <div className="rounded-xl border border-emerald-950 bg-black/40 p-4 space-y-1">
                <span className="block text-2xl font-black font-mono text-emerald-400">
                  {probe.latencyMs === null ? "Reachable" : `Reachable — ${probe.latencyMs}ms`}
                </span>
                <span className="block text-[10px] font-mono text-gray-400">
                  Measured at {formatClock(probe.at)}
                  {probe.service ? ` · ${probe.service}` : ""}
                </span>
              </div>
            ) : probe.state === "unhealthy" ? (
              <div className="rounded-xl border border-amber-950 bg-black/40 p-4 space-y-1">
                <span className="block text-sm font-black font-mono text-amber-400">
                  API answered but reported itself unhealthy
                </span>
                <span className="block text-[10px] font-mono text-gray-400">
                  Measured at {formatClock(probe.at)}
                  {probe.latencyMs === null ? "" : ` · ${probe.latencyMs}ms`}
                </span>
              </div>
            ) : (
              <div className="rounded-xl border border-red-950 bg-black/40 p-4 space-y-1">
                <span className="block text-sm font-black font-mono text-red-400">
                  API unreachable — no health signal
                </span>
                <span className="block text-[10px] font-mono text-gray-400 break-words">
                  {probe.error}
                </span>
              </div>
            )}

            <p className="text-[10px] text-gray-500 font-mono leading-relaxed">
              This single round-trip is the only live API metric collected. Request volume,
              latency percentiles, per-route timings and error rates are not recorded anywhere
              in this stack, so no chart is drawn for them.
            </p>
          </div>

          <div className={CARD}>
            <div>
              <span className={HEADING}>Request Profiling</span>
              <span className={CAPTION}>Not collected — no request profiler</span>
            </div>
            <NotMeasured>
              The app makes direct Cloud Functions calls and keeps no timing history in the
              browser. There is no request profiler and no metrics store to query, so the
              slowest endpoints and largest payloads cannot be listed.
            </NotMeasured>
            <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-gray-600">
              <Clock size={12} />
              <span>Nothing on this panel is measured</span>
            </div>
          </div>
        </div>
      )}

      {metricView === "queue" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className={CARD}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <span className={HEADING}>KOT Push Outbox</span>
                <span className={CAPTION}>
                  Measured — browser-local outbox (not a server queue)
                </span>
              </div>
              <MetricButton
                onClick={() => void runQueueRead()}
                busy={queueRead.state === "reading"}
                label="Read Queue"
              />
            </div>

            {queueRead.state === "not-read" || queueRead.state === "reading" ? (
              <NotMeasured>
                {queueRead.state === "reading"
                  ? "Reading the gateway outbox…"
                  : "Not read yet — run the queue read to measure this."}
              </NotMeasured>
            ) : queueRead.state === "failed" ? (
              <div className="rounded-xl border border-red-950 bg-black/40 p-4 space-y-1">
                <span className="block text-sm font-black font-mono text-red-400">
                  Outbox read failed — nothing here is measured
                </span>
                <span className="block text-[10px] font-mono text-gray-400 break-words">
                  {queueRead.error}
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl border border-gray-800 bg-black/40 p-3">
                  <span className="block text-[9px] font-black uppercase tracking-widest text-gray-500">
                    Waiting
                  </span>
                  <span className="block text-xl font-black font-mono text-white">
                    {queueRead.overview.waitingJobsCount}
                  </span>
                </div>
                <div className="rounded-xl border border-gray-800 bg-black/40 p-3">
                  <span className="block text-[9px] font-black uppercase tracking-widest text-gray-500">
                    Failed
                  </span>
                  <span className="block text-xl font-black font-mono text-red-400">
                    {queueRead.overview.failedJobsCount}
                  </span>
                </div>
                <div className="rounded-xl border border-gray-800 bg-black/40 p-3">
                  <span className="block text-[9px] font-black uppercase tracking-widest text-gray-500">
                    In flight
                  </span>
                  {/* W10-R3-F11: the gateway has no executor, so nothing can ever
                      be in flight; the old tile printed the gateway constant 0 as
                      if it were a measurement. */}
                  <span
                    className="block text-xl font-black font-mono text-gray-400"
                    title="No client-side executor runs queued jobs, so an in-flight count is not measurable"
                  >
                    —
                  </span>
                  <span className="block text-[8px] font-bold uppercase tracking-widest text-gray-600">
                    Not measurable
                  </span>
                </div>
                <span className="col-span-3 block text-[10px] font-mono text-gray-500">
                  Read at {formatClock(queueRead.at)} · gateway status{" "}
                  {queueRead.overview.status.toUpperCase()}
                </span>
              </div>
            )}
          </div>

          <div className={CARD}>
            <div>
              <span className={HEADING}>Queue Throughput</span>
              <span className={CAPTION}>Not measured — no server-side executor</span>
            </div>
            <NotMeasured>
              The only queue this client can observe is its own KOT outbox. No server-side queue
              executor, worker pool or dead-letter store is deployed, so processed-job volume,
              processing time and completion counts do not exist to chart.
            </NotMeasured>
            <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-gray-600">
              <Boxes size={12} />
              <span>Outbox depth above is the only queue fact</span>
            </div>
          </div>
        </div>
      )}

      {metricView === "infrastructure" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className={CARD}>
            <div>
              <span className={HEADING}>Host Telemetry</span>
              <span className={CAPTION}>Not measured — no source</span>
            </div>
            <NotMeasured>
              Nothing on this panel is measured. This build ships no metrics collector and no
              scraping endpoint, and the browser cannot see the host, so CPU, memory, disk and
              network counters are unavailable rather than zero.
            </NotMeasured>
            <div className="space-y-1.5 text-[11px] font-mono text-gray-500">
              {["Host CPU", "Host memory", "Disk", "Network"].map((label) => (
                <div key={label} className="flex items-center justify-between">
                  <span>{label}</span>
                  <span className="uppercase tracking-widest text-gray-600">Not measured</span>
                </div>
              ))}
            </div>
          </div>

          <div className={CARD}>
            <div>
              <span className={HEADING}>Datastore &amp; Cache</span>
              <span className={CAPTION}>What exists, and what cannot be charted</span>
            </div>
            <div className="space-y-2 text-[11px] font-mono leading-relaxed text-gray-400">
              <p>
                Firestore is the only datastore. It does not expose query-statistics counters to
                this client, so a slow-query list cannot be produced.
              </p>
              <p>
                No cache service is deployed for this backend, so there is no cache hit ratio or
                key-storage figure — not a healthy one, an absent one.
              </p>
            </div>
            <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-gray-600">
              <ServerCog size={12} />
              <span>No infrastructure panel is fabricated here</span>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-gray-600">
        <Activity size={12} />
        <span>Measured panels only — everything else says so</span>
      </div>
    </div>
  );
};
