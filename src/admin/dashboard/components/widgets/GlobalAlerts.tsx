import React, { useState, useEffect, useRef } from "react";
import {
  WifiOff,
  X,
} from "lucide-react";
import { useSystemHealth } from "../../hooks/useDashboardData";

interface Alert {
  id: string;
  title: string;
  description: string;
  severity: "critical" | "warning" | "info";
  icon: React.ComponentType<any>;
}

export const GlobalAlerts: React.FC = () => {
  const { data: healthData } = useSystemHealth();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  // Dismissals must survive the 60s health refetch (a new payload identity used
  // to rebuild the list and resurrect the alert the operator just closed).
  const dismissedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const activeAlerts: Alert[] = [];

    // Analyze System Health
    //
    // W8-R3-F1: `useSystemHealth` reports the measured API probe under `info`
    // (details is only populated by backends that send a Nest-style details
    // block). Reading `details` alone meant the API-down alert never rendered.
    // Both maps are iterated; `info` wins for a duplicated key because it is
    // the measured probe in this stack.
    if (healthData && healthData.status !== "ok") {
      const reported = {
        ...(healthData.details ?? {}),
        ...(healthData.info ?? {}),
      };
      Object.entries(reported).forEach(([key, value]) => {
        if (value?.status === "down") {
          activeAlerts.push({
            id: `health-${key}`,
            title: `Downstream System Offline: ${key.toUpperCase()}`,
            description:
              value.message || `Connection to the ${key} downstream gateway is completely broken.`,
            severity: "critical",
            icon: WifiOff,
          });
        }
      });
    }

    // W7-R3-F7: the queue-failure branch is gone. It fired on
    // `useQueueStats()`, a stub that returns `[]` every time, and named a
    // job-queue product this backend does not run — a dead branch that could
    // never alert and read like a live dead-letter monitor in the source.

    // A dismissal lives only as long as its alert: once the condition clears,
    // forget it so a NEW incident with the same id alerts again.
    const presentIds = new Set(activeAlerts.map((alert) => alert.id));
    for (const id of dismissedRef.current) {
      if (!presentIds.has(id)) dismissedRef.current.delete(id);
    }
    setAlerts(activeAlerts.filter((alert) => !dismissedRef.current.has(alert.id)));
  }, [healthData]);

  const dismissAlert = (id: string) => {
    dismissedRef.current.add(id);
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  };

  if (alerts.length === 0) return null;

  return (
    <div className="space-y-3">
      {alerts.map((alert) => {
        const Icon = alert.icon;
        const colorClasses =
          alert.severity === "critical"
            ? "bg-red-50 text-[#DC2626] border-red-200/50 dark:bg-red-950/20 dark:text-red-400 dark:border-red-950/30"
            : alert.severity === "warning"
              ? "bg-orange-50 text-accent dark:text-accent-light border-orange-200/40 dark:bg-orange-950/20 dark:text-orange-400 dark:border-orange-950/20"
              : "bg-emerald-50 text-primary border-emerald-200/50 dark:bg-emerald-950/20 dark:text-emerald-400 dark:border-emerald-950/30";

        return (
          <div
            key={alert.id}
            className={`flex items-start gap-3.5 p-4 rounded-[20px] border ${colorClasses} shadow-sm relative transition-all duration-300 animate-in fade-in slide-in-from-top-2`}
          >
            <div className="p-1 rounded-xl bg-white/20 dark:bg-black/10 shrink-0">
              <Icon size={18} />
            </div>
            <div className="flex-1 pr-12">
              <span className="block font-bold text-xs tracking-tight uppercase">
                {alert.title}
              </span>
              <p className="text-xs font-medium opacity-90 mt-1">{alert.description}</p>
            </div>
            <button
              onClick={() => dismissAlert(alert.id)}
              className="absolute top-2 right-2 flex min-h-[44px] min-w-[44px] items-center justify-center text-current opacity-60 hover:opacity-100 rounded-xl hover:bg-black/5 cursor-pointer"
              aria-label={`Dismiss alert: ${alert.title}`}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
