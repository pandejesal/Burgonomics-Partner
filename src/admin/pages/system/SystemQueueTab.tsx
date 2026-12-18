import React from "react";
import { Link } from "react-router-dom";
import { Boxes, AlertTriangle } from "lucide-react";

/**
 * Queue diagnostics — standby only.
 *
 * #30: this tab used to fetch `/api/v1/admin/ops/queues*` behind
 * `if (!accessToken) return;`. `useAdmin().accessToken` is permanently null
 * (useAdmin.tsx:64 — single sign-in migration) and no queue route exists on
 * the API, so every request was dead code that could never fire. The dead
 * fetch paths and the state that only fed them are removed; nothing runs on
 * mount. The copy below is honest: no server-side queue executor is wired,
 * so there is no depth to count and no local pause/retry that could claim to
 * have acted.
 */
export const SystemQueueTab: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="p-4 rounded-xl bg-amber-950/15 border border-amber-900/40 text-amber-400 font-mono text-xs flex items-start gap-3">
        <AlertTriangle size={18} className="shrink-0 mt-0.5" />
        <div>
          <span className="font-bold block uppercase tracking-wider text-[10px]">
            No Queue Telemetry — No Backend Endpoint
          </span>
          <p className="mt-1 leading-relaxed text-amber-200">
            No queue executor is deployed for this console and no queue endpoint
            exists on the API. Queue depth, failed-job inspection, and pause /
            retry / DLQ controls are unavailable — nothing here is measured or
            acted on.
          </p>
        </div>
      </div>

      <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-4">
        <div className="border-b border-gray-800 pb-4">
          <h3 className="text-sm font-black tracking-wider text-white font-mono uppercase">
            QUEUE EXECUTOR — NOT DEPLOYED
          </h3>
          <p className="text-[10px] text-gray-500 font-mono mt-0.5">
            No server-side executor exists to list — this registry stays empty until one is deployed
          </p>
        </div>

        <div className="py-16 text-center space-y-2">
          <Boxes size={24} className="text-gray-700 mx-auto" />
          <p className="text-xs text-gray-500 font-mono leading-relaxed">
            No queues to inspect — no server-side queue executor is connected to
            this console.
          </p>
        </div>
      </div>

      {/* W8-R3-F8: the genuine queue this client CAN measure is the Petpooja KOT
          push outbox, rendered on its own Petpooja and metrics surfaces. Linking
          to it keeps this tab distinct from Cron Jobs instead of both rendering
          the same no-queue panel. */}
      <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-3">
        <h3 className="text-xs font-black tracking-wider text-emerald-400 font-mono uppercase">
          Measured elsewhere: Petpooja KOT push outbox
        </h3>
        <p className="text-[11px] text-gray-400 font-mono leading-relaxed">
          The only queue this browser can observe is the gateway&apos;s own outbox of
          unacknowledged KOT pushes. Its depth, failures and per-store replay controls
          live on the Petpooja queues page; total depth is also measured on the
          Integration Queue panel in Metrics. It is not a server job queue.
        </p>
        <div className="flex flex-wrap gap-3 text-[10px] font-mono uppercase tracking-widest">
          <Link
            to="/admin/petpooja/queues"
            className="rounded-lg border border-gray-800 bg-black px-3 py-1.5 text-gray-300 hover:text-white"
          >
            Open Petpooja outbox
          </Link>
          <Link
            to="/admin/system/metrics"
            className="rounded-lg border border-gray-800 bg-black px-3 py-1.5 text-gray-300 hover:text-white"
          >
            Open metrics queue panel
          </Link>
        </div>
      </div>
    </div>
  );
};
