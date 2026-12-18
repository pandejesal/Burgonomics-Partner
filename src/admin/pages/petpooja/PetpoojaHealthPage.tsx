import React, { useState, useEffect } from "react";
import { AdminCard } from "@/admin/components/Cards";
import { AdminButton, DangerButton } from "@/admin/components/Buttons";
import { ConfirmDialog } from "@/admin/components/Utilities";
import {
  petpoojaGateway,
  type CircuitBreakerOverride,
  type GatewayHealthService,
} from "@/core/integrations/petpooja";
import {
  Database,
  RefreshCw,
  Cpu,
  Server,
  Network,
  CheckCircle,
  Flame,
  ShieldAlert,
  Clock,
} from "lucide-react";
import { toast } from "sonner";


export type HealthRefreshState = "loading" | "ready" | "unavailable";

/**
 * M15: the refresh must report the ACTUAL outcome. The old handler toasted
 * "Health check refresh complete" BEFORE the request ran, so a disabled
 * gateway or a failed request still announced success. The success notice now
 * fires only after `loadHealth` resolves; a rejection reports unavailability.
 */
export async function runHealthRefresh(
  loadHealth: () => Promise<void>,
  notify: { success: (message: string) => void; error: (message: string) => void },
): Promise<boolean> {
  try {
    await loadHealth();
    notify.success("Health check refreshed — gateway responded.");
    return true;
  } catch {
    notify.error("Health check unavailable — the gateway did not respond.");
    return false;
  }
}

export function PetpoojaHealthPage() {
  const [circuitBreakers, setCircuitBreakers] = useState<CircuitBreakerOverride[]>([]);
  const [services, setServices] = useState<GatewayHealthService[]>([]);
  // M15: nothing is healthy/idle until a real read returns.
  const [healthState, setHealthState] = useState<HealthRefreshState>("loading");
  const [cacheMetrics, setCacheMetrics] = useState({
    keys: 0,
    status: "Idle",
  });

  const [confirmFlush, setConfirmFlush] = useState(false);
  const [confirmBreaker, setConfirmBreaker] = useState<{
    /** The gateway's real breaker key — passed back verbatim, never re-prefixed. */
    key: string;
    scopeLabel: string;
    targetState: "closed" | "open";
  } | null>(null);

  const loadHealth = async (): Promise<void> => {
    // P0-2: defer the Proxy access — called from the mount effect below, so a
    // synchronous throw would escape React and kill the router. On failure the
    // state becomes "unavailable"; nothing is fabricated.
    setHealthState("loading");
    try {
      const h = await Promise.resolve().then(() => petpoojaGateway.getHealth());
      setCircuitBreakers(h.circuitBreakers);
      setServices(h.services);
      setCacheMetrics({
        keys: h.cacheMetrics.keyCount,
        status: h.cacheMetrics.status,
      });
      setHealthState("ready");
    } catch (err) {
      setHealthState("unavailable");
      throw err;
    }
  };

  useEffect(() => {
    void loadHealth().catch(() => undefined);
  }, []);

  const handleManualTripToggle = (
    breaker: CircuitBreakerOverride,
  ) => {
    const targetState = breaker.state === "closed" ? "open" : "closed";
    setConfirmBreaker({
      // W6-R3-F1: the row's ACTUAL key. Handing the display id back made the
      // gateway re-prefix it (menu:menu:…) and trip a breaker nothing uses.
      key: breaker.key,
      scopeLabel: breaker.storeName,
      targetState,
    });
  };

  const executeBreakerToggle = async () => {
    if (!confirmBreaker) return;
    const { key, scopeLabel, targetState } = confirmBreaker;

    if (targetState === "open") {
      await petpoojaGateway.tripBreaker(key);
    } else {
      await petpoojaGateway.resetBreaker(key);
    }

    // W8-R3-F3: re-read the gateway instead of writing an optimistic row.
    // The old handler set `failureCount: maxFailures` on a trip, so an operator
    // action with zero observed failures rendered "5 / 5 timeouts". A manual
    // trip changes the STATE only; the measured failure count is whatever the
    // gateway reports after the action.
    const health = await petpoojaGateway.getHealth();
    setCircuitBreakers(health.circuitBreakers);
    setServices(health.services);
    setCacheMetrics({
      keys: health.cacheMetrics.keyCount,
      status: health.cacheMetrics.status,
    });
    setHealthState("ready");

    const readback = health.circuitBreakers.find((cb) => cb.key === key);
    if (!readback) {
      // The row vanished between the action and the read: say so rather than
      // announcing a state transition nobody measured.
      toast.error(
        `Breaker state unverified — ${scopeLabel} was targeted, but the gateway no longer reports that breaker.`,
      );
      return;
    }
    toast.success(
      `Circuit breaker updated. ${scopeLabel} is now ${readback.state.toUpperCase()} — ` +
        `measured ${readback.failureCount} of ${readback.maxFailures} timeouts.`,
    );
    // The dialog closes itself only after this resolves (see ConfirmDialog);
    // on failure it stays open and shows the error instead of a false success.
  };

  const handleFlushCache = async () => {
    toast.info("Flushing Petpooja local cache...");
    const res = await petpoojaGateway.flushCache();
    setCacheMetrics((prev) => ({
      ...prev,
      keys: 0,
    }));
    toast.success(res.message);
  };

  const handleTestHandshake = async () => {
    toast.info("Testing gateway health endpoints...");
    await runHealthRefresh(loadHealth, toast);
  };

  return (
    <div className="space-y-6">
      {/* Top Health Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
        {/* Connection status panels */}
        <AdminCard
          title="Gateway & Outbox Status"
          subtitle="Petpooja bridge reachability and order-push outbox depth — the only two probes the gateway reports"
          extra={
            <AdminButton variant="outline" size="sm" onClick={handleTestHandshake}>
              <RefreshCw size={12} className="mr-1" />
              <span>Ping All</span>
            </AdminButton>
          }
        >
          <div className="space-y-4">
            {healthState !== "ready" && (
              <div
                role="status"
                className={`p-3 rounded-xl text-[10px] font-bold ${
                  healthState === "loading"
                    ? "bg-amber-50 text-amber-700 dark:bg-amber-950/20 dark:text-amber-400"
                    : "bg-red-50 text-red-600 dark:bg-red-950/20 dark:text-red-400"
                }`}
              >
                {healthState === "loading"
                  ? "Gateway health not yet measured — loading."
                  : "Gateway health unavailable — no handshakes were measured. Nothing below is a live measurement."}
              </div>
            )}
            {services.map((h, idx) => (
              <div
                key={idx}
                className="p-4 rounded-xl border border-gray-100 dark:border-gray-800/80 bg-gray-50/50 dark:bg-gray-900/10 flex items-center justify-between gap-4 font-sans"
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`h-9 w-9 rounded-xl flex items-center justify-center ${
                      h.status === "healthy"
                        ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/20 dark:text-emerald-400"
                        : h.status === "standby"
                          ? "bg-amber-50 text-amber-700 dark:bg-amber-950/20 dark:text-amber-400"
                          : "bg-red-50 text-red-600"
                    }`}
                  >
                    {h.service.includes("Database") && <Database size={16} />}
                    {h.service.includes("Redis") && <Cpu size={16} />}
                    {h.service.includes("API") && <Server size={16} />}
                    {h.service.includes("Webhook") && <Network size={16} />}
                    {h.service.includes("Sync") && <Clock size={16} />}
                    {h.service.includes("Outbox") && <Clock size={16} />}
                  </div>

                  <div>
                    <h5 className="text-xs font-black text-gray-900 dark:text-white">
                      {h.service}
                    </h5>
                    <p className="text-[10px] text-gray-400 font-semibold mt-0.5">{h.details}</p>
                  </div>
                </div>

                <div className="text-right font-mono">
                  <span
                    className={`text-[9px] font-extrabold uppercase tracking-wider block ${
                      h.status === "healthy"
                        ? "text-emerald-600"
                        : h.status === "standby"
                          ? "text-amber-600"
                          : "text-red-600"
                    }`}
                  >
                    {h.status.toUpperCase()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </AdminCard>

        {/* Local gateway cache metrics — no Redis layer exists (W5-R3-F8) */}
        <AdminCard
          title="Cache & Invalidation Center"
          subtitle="In-process gateway cache — key count is measured, no Redis layer is deployed"
        >
          <div className="space-y-5 font-sans">
            <div className="grid grid-cols-2 gap-4">
              <div className="p-4 bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800/80 rounded-2xl">
                <span className="text-[10px] font-bold text-gray-400 block uppercase">
                  Cached keys
                </span>
                <span className="text-lg font-black font-mono text-gray-900 dark:text-white mt-1 block">
                  {healthState === "ready" ? cacheMetrics.keys : "—"}
                </span>
                <span className="text-[9px] text-gray-400 font-mono block mt-1">
                  Local memory entries
                </span>
              </div>

              <div className="p-4 bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800/80 rounded-2xl">
                <span className="text-[10px] font-bold text-gray-400 block uppercase">
                  Cache size (bytes)
                </span>
                <span className="text-lg font-black font-mono text-gray-900 dark:text-white mt-1 block">
                  Not measured
                </span>
                <span className="text-[9px] text-gray-400 font-mono block mt-1">
                  The gateway reports a key count, not bytes
                </span>
              </div>
            </div>

            <div className="p-4 rounded-xl border border-gray-100 dark:border-gray-800/80 space-y-3">
              <span className="block text-[10px] font-black text-gray-400 uppercase tracking-wider">
                Cache Status
              </span>

              <div className="flex justify-between items-center text-xs font-bold text-gray-700 dark:text-gray-300">
                <span>Cache state</span>
                <span className="font-mono text-amber-600 dark:text-amber-400">
                  {healthState === "ready" ? cacheMetrics.status : "Not measured"}
                </span>
              </div>

              <div className="flex justify-between items-center text-xs font-bold text-gray-700 dark:text-gray-300">
                <span>Hit rate</span>
                <span className="font-mono text-gray-400">Not measured</span>
              </div>

              {/* No utilisation bar: the gateway exposes neither a capacity nor a
                  hit/miss series, so any filled width here would be invented —
                  the old bar was a hardcoded 100%. */}
              <p className="text-[10px] font-semibold text-gray-400 leading-relaxed">
                No cache layer (Redis or otherwise) is deployed for this backend.
                The gateway measures a local key count only, so no utilisation or
                hit-rate figure is shown.
              </p>
            </div>

            <div className="pt-2 border-t border-gray-50 dark:border-gray-800/50 flex justify-between items-center">
              <p className="text-[10px] font-semibold text-gray-400 leading-relaxed max-w-xs">
                Sweeping the cache purges local memory indices and cached catalog structures.
              </p>
              <DangerButton size="sm" onClick={() => setConfirmFlush(true)}>
                <Flame size={12} className="mr-1" />
                <span>Flush Cache</span>
              </DangerButton>
            </div>
          </div>
        </AdminCard>
      </div>

      {/* Circuit Breaker override states */}
      <AdminCard
        title="Circuit Breakers Override Matrix"
        subtitle="Manage and trip POS connection circuit breakers manually"
      >
        <div className="overflow-x-auto no-scrollbar rounded-xl border border-gray-100 dark:border-gray-800">
          <table className="w-full text-left border-collapse font-sans text-xs">
            <thead>
              <tr className="border-b border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/40 text-[10px] font-black uppercase tracking-wider text-gray-400 font-mono">
                <th scope="col" className="py-3 px-4">Breaker Scope</th>
                <th scope="col" className="py-3 px-4">Outlet / Terminal Identity</th>
                <th scope="col" className="py-3 px-4">State</th>
                <th scope="col" className="py-3 px-4 text-center">Failure Registry</th>
                <th scope="col" className="py-3 px-4 text-right">Emergency Overrides</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800/40 font-medium">
              {circuitBreakers.length === 0 && (
                <tr>
                  <td
                    colSpan={5}
                    className="py-8 px-4 text-center text-[10px] font-bold uppercase tracking-wider text-gray-400"
                  >
                    No circuit breakers have been created yet — none are open, and no
                    menu-sync or order-push call has failed in this session.
                  </td>
                </tr>
              )}
              {circuitBreakers.map((cb) => (
                <tr key={cb.key} className="hover:bg-gray-50/20 transition-colors">
                  <td className="py-4 px-4 font-black text-gray-900 dark:text-white">
                    {cb.storeName}
                  </td>
                  <td className="py-4 px-4 font-mono font-bold text-gray-400">
                    {cb.restId === "—" ? "—" : cb.restId}
                  </td>
                  <td className="py-4 px-4">
                    {cb.state === "closed" && (
                      <span className="px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-50 text-emerald-700 font-mono flex items-center gap-1 w-max">
                        <CheckCircle size={10} />
                        <span>CLOSED (Healthy)</span>
                      </span>
                    )}
                    {cb.state === "open" && (
                      <span className="px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-wider bg-red-50 text-red-600 font-mono flex items-center gap-1 w-max">
                        <ShieldAlert size={10} />
                        <span>TRIPPED (Open)</span>
                      </span>
                    )}
                  </td>
                  <td className="py-4 px-4 font-mono text-center font-bold">
                    <span
                      className={
                        cb.failureCount > 0 ? "text-red-500 font-extrabold" : "text-gray-400"
                      }
                    >
                      {cb.failureCount}
                    </span>{" "}
                    / {cb.maxFailures} timeouts
                  </td>
                  <td className="py-4 px-4 text-right">
                    <AdminButton
                      variant={cb.state === "closed" ? "outline" : "primary"}
                      size="sm"
                      onClick={() => handleManualTripToggle(cb)}
                      className={
                        cb.state === "closed"
                          ? "border-red-200 text-red-500 hover:bg-red-50"
                          : "bg-emerald-700 text-white hover:bg-emerald-800"
                      }
                    >
                      {cb.state === "closed" ? "Emergency Trip" : "Force Reset"}
                    </AdminButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </AdminCard>

      {/* Flush Cache Modal */}
      {confirmFlush && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setConfirmFlush(false)}
          onConfirm={handleFlushCache}
          title="Flush Gateway Cache Store?"
          description="Force purging local cache removes cached catalog structures and temporary memory records."
          confirmLabel="Flush Cache"
        />
      )}

      {/* Circuit breaker override Modal */}
      {confirmBreaker && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setConfirmBreaker(null)}
          onConfirm={executeBreakerToggle}
          title={
            confirmBreaker.targetState === "open"
              ? "Emergency Trip Circuit Breaker?"
              : "Force Reset Circuit Breaker?"
          }
          description={
            confirmBreaker.targetState === "open"
              ? `Manually opening ${confirmBreaker.scopeLabel} forces that circuit into an open (tripped) state — calls on this path fail fast.`
              : `This resets ${confirmBreaker.scopeLabel} back to closed (healthy) status.`
          }
          confirmLabel="Execute State Transition"
        />
      )}
    </div>
  );
}
