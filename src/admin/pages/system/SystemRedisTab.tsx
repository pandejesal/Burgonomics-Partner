import React from "react";
import { Database } from "lucide-react";

/**
 * W1-R3-F8 — no cache telemetry source exists.
 *
 * This tab used to render a full "Redis telemetry key explorer": a KEYS pattern
 * search box, four group filters and a key/value inspector, all over a
 * `useState<RedisKey[]>([])` that nothing ever fills. Every control was
 * permanently inert, and the inspector's "active memory dump" copy implied a
 * live Redis instance the partner backend does not run. With no data source
 * wired there is nothing to search, filter or inspect, so the controls are
 * gone rather than left looking live.
 */
export const SystemRedisTab: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="p-6 rounded-[20px] bg-[#0c130e] border border-gray-800 space-y-3">
        <div className="flex items-center gap-2">
          <Database size={20} className="text-gray-600" />
          <h3 className="text-sm font-black tracking-wider text-white font-mono uppercase">
            Cache telemetry — not wired
          </h3>
        </div>
        <p className="text-xs text-gray-400 font-mono leading-relaxed max-w-3xl">
          No cache layer (Redis or otherwise) is deployed for this backend, and no
          metrics feed exists for one. Key search, group filters and the value
          inspector are unavailable because there is no source to read — not
          because the cache is healthy or empty.
        </p>
        <p className="text-xs text-gray-500 font-mono leading-relaxed max-w-3xl">
          If a cache is introduced, wire a metrics endpoint first and build the
          explorer against it; nothing on this screen is simulated.
        </p>
      </div>
    </div>
  );
};
