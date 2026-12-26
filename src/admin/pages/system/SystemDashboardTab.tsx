import React, { useState, useEffect, useCallback } from "react";
import {
  Cpu,
  Activity,
  HardDrive,
  Users,
  RefreshCw,
} from "lucide-react";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import { SystemHealth } from "@/admin/dashboard/components/widgets/SystemHealth";

interface StatCardProps {
  title: string;
  value: string | number;
  icon: React.ComponentType<{ className?: string; size?: number }>;
  status: "healthy" | "warning" | "critical" | "offline";
  subtext: string;
}

const MiniStatCard: React.FC<StatCardProps> = ({ title, value, icon: Icon, status, subtext }) => {
  const statusColor = {
    healthy: "text-emerald-400 bg-emerald-500/10 border-emerald-950",
    warning: "text-amber-400 bg-amber-500/10 border-amber-950",
    critical: "text-red-400 bg-red-500/10 border-red-950",
    offline: "text-gray-400 bg-gray-500/10 border-gray-950",
  }[status];

  return (
    <div
      className={`p-5 rounded-[20px] bg-[#0c130e] border ${statusColor} shadow-lg transition-all hover:scale-[1.02]`}
    >
      <div className="flex items-center justify-between gap-4">
        <span className="text-[10px] font-black uppercase tracking-widest text-gray-400 font-mono">
          {title}
        </span>
        <div className="p-1.5 rounded-lg bg-black/40">
          <Icon size={16} />
        </div>
      </div>
      <div className="mt-3">
        <span className="text-xl font-bold font-mono tracking-tight text-white">{value}</span>
        <span className="block text-[10px] text-gray-500 mt-1 uppercase font-bold tracking-wider">
          {subtext}
        </span>
      </div>
    </div>
  );
};

/**
 * W9-R3-F4 — a missing latency reading is NOT a healthy one. The old card
 * mapped `respTime === null` to "healthy", so a probe that never answered (or
 * one that failed before reading a latency) painted green.
 */
export function apiLatencyStatus(
  respTime: number | null,
): "healthy" | "warning" | "offline" {
  if (respTime === null) return "offline";
  return respTime > 300 ? "warning" : "healthy";
}

/**
 * W10-R3-F8 — a FAILED probe must not leave the previous latency on screen.
 *
 * The old effect assigned `respTime` only when `res.ok`, so a probe that started
 * failing kept the last successful latency painted next to "critical": a stale
 * number presented as the current measurement. A failed probe now clears it, and
 * "no reading" renders as offline (see apiLatencyStatus).
 */
export function nextProbeLatency(result: { ok: boolean; latencyMs?: number } | null): number | null {
  if (!result?.ok) return null;
  const latency = result.latencyMs;
  if (typeof latency !== "number" || !Number.isFinite(latency)) return null;
  return Math.round(latency);
}

export const SystemDashboardTab: React.FC = () => {
  const [respTime, setRespTime] = useState<number | null>(null);
  const [apiReachable, setApiReachable] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  // Terminus dynamic health status states — Loop 30/120: no live per-service
  // probes exist (the old fetch hit a nonexistent endpoint and left everything
  // stuck "healthy"). Unmonitored until real probes land; never claim knowledge.
  type ServiceStatus = "healthy" | "critical" | "warning" | "unmonitored";
  const dbStatus: ServiceStatus = "unmonitored";
  const cacheStatus: ServiceStatus = "unmonitored";
  const petpoojaStatus: ServiceStatus = "unmonitored";
  const razorpayStatus: ServiceStatus = "unmonitored";
  // Functions API row derives strictly from GET /health (it checks HTTP
  // liveness only — not Auth, Firestore, or FCM).

  const fetchHealthCheck = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await partnerFunctionsApi.checkApiHealth();
      setApiReachable(res.ok);
      // Clear on failure: a stale latency is not a current measurement.
      setRespTime(nextProbeLatency(res));
    } catch (err) {
      setApiReachable(false);
      setRespTime(null);
      console.error("API liveness probe failed", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchHealthCheck();
    const interval = setInterval(fetchHealthCheck, 30000); // refresh system health every 30s
    return () => clearInterval(interval);
  }, [fetchHealthCheck]);

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "healthy":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-mono">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
            <span>Healthy</span>
          </span>
        );
      case "warning":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/10 text-amber-400 border border-amber-500/20 font-mono">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            <span>Warning</span>
          </span>
        );
      case "critical":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-red-500/10 text-red-400 border border-red-500/20 font-mono">
            <span className="h-1.5 w-1.5 rounded-full bg-red-400 animate-ping" />
            <span>Critical</span>
          </span>
        );
      case "unmonitored":
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-gray-500/10 text-gray-400 border border-gray-500/20 font-mono">
            <span className="h-1.5 w-1.5 rounded-full bg-gray-400" />
            <span>Unmonitored</span>
          </span>
        );
    }
  };

  // Loop 30/120: per-service numbers below were fiction ("Latency: 2.1ms",
  // "Hit Ratio: 98.2%") on an endpoint that never existed. Unmonitored rows
  // say so until real probes land.
  const healthChecks = [
    {
      name: "Database Cluster",
      status: dbStatus,
      value: "Firestore (no probe wired)",
      details:
        "Database health telemetry is not available. No dedicated Firestore probe is wired on this tab.",
    },
    {
      name: "Cache Layer",
      status: cacheStatus,
      value: "No cache service deployed",
      details: "No cache service runs in this stack — nothing to monitor.",
    },
    {
      name: "Petpooja POS Bridge",
      status: petpoojaStatus,
      value: "POS Sync Gateway Node",
      details:
        "No live probe wired — see Petpooja sync logs for sync truth.",
    },
    {
      name: "Razorpay Checkout Gateway",
      status: razorpayStatus,
      value: "Automated Checkout Ledger",
      details:
        "No live probe wired — see payment webhooks + audits for truth.",
    },
    {
      name: "Functions API Liveness",
      status: apiReachable === null ? "unmonitored" : apiReachable ? "healthy" : "critical",
      value: "GET /health only",
      details:
        apiReachable === null
          ? "API liveness probe has not run yet."
          : apiReachable
            ? "GET /health answered healthy. Auth, Firestore, and FCM are not probed by this check."
            : "GET /health failed — check connectivity and Functions deployment.",
    },
  ];

  const probeIndicator =
    apiReachable === null
      ? {
          color: "text-gray-400",
          dot: "bg-gray-500",
          label: isLoading ? "Checking API" : "API probe not run",
        }
      : apiReachable
        ? {
            color: "text-emerald-400",
            dot: "bg-emerald-500",
            label: "API reachable",
          }
        : {
            color: "text-red-400",
            dot: "bg-red-500",
            label: "API unreachable",
          };

  return (
    <div className="space-y-6">
      {/* KPI Stat Block */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <MiniStatCard
          title="CPU Core Load"
          value="—"
          icon={Cpu}
          status="offline"
          subtext="Not available — no host CPU telemetry"
        />
        <MiniStatCard
          title="Server RAM Buffer"
          value="—"
          icon={HardDrive}
          status="offline"
          subtext="Not available — no host memory telemetry"
        />
        <MiniStatCard
          title="Active Sessions"
          value="—"
          icon={Users}
          status="offline"
          subtext="Not available — no session telemetry"
        />
        <MiniStatCard
          title="Last API Response Time"
          value={respTime === null ? "—" : `${respTime}ms`}
          icon={Activity}
          // No reading is not a healthy reading: an unmeasured latency is
          // offline, never green.
          status={apiLatencyStatus(respTime)}
          subtext={respTime === null ? "No successful probe yet" : "Measured API probe"}
        />
      </div>

      {/* Live System Health Dashboard */}
      <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-4">
        <div className="flex items-center justify-between border-b border-gray-800 pb-4">
          <div>
            <h3 className="text-base font-black tracking-tight text-white font-mono">
              SYSTEM HEALTH REGISTRIES
            </h3>
            <p className="text-xs text-gray-400 uppercase tracking-widest mt-1 font-bold">
              Probes run every 30 seconds. Per-service probes are pending.
            </p>
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={fetchHealthCheck}
              disabled={isLoading}
              className="p-1.5 rounded bg-black border border-gray-800 text-gray-400 hover:text-white flex items-center gap-1.5 text-xs font-mono disabled:opacity-60"
            >
              <RefreshCw size={12} className={isLoading ? "animate-spin" : ""} />
              <span>Force Poll</span>
            </button>
            <span
              className={`flex items-center gap-1 text-[10px] font-black uppercase tracking-widest font-mono ${probeIndicator.color}`}
            >
              <span className={`inline-block h-2 w-2 rounded-full ${probeIndicator.dot}`} />
              <span>{probeIndicator.label}</span>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {healthChecks.map((item) => (
            <div
              key={item.name}
              className="p-4 rounded-xl bg-black/40 border border-gray-900/60 flex flex-col justify-between space-y-3 hover:border-gray-800 transition-all"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="block text-xs font-bold text-white tracking-tight leading-none">
                    {item.name}
                  </span>
                  <span className="block text-[10px] text-gray-500 mt-1 font-mono">
                    {item.value}
                  </span>
                </div>
                {getStatusBadge(item.status)}
              </div>
              <p className="text-[10px] text-gray-400 font-mono leading-relaxed bg-[#050906] p-2 rounded-lg border border-emerald-950/20">
                {item.details}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* W10-R3-F4: the measured API-probe health registry had no mount point.
          It reports only what the liveness probe proves and an explicit STANDBY
          state otherwise, so it is safe to mount beside the (unmonitored)
          per-service rows above. */}
      <SystemHealth />
    </div>
  );
};
