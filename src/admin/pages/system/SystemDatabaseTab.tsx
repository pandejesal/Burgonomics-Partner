import React from "react";
import { Database, Server } from "lucide-react";

/**
 * W1-R3-F8 — no collection-metadata source exists.
 *
 * The old tab rendered a "Database Tables Manifest" table and a "Table
 * Metadata" inspector (SQL Identifier / foreign-key constraints) over a
 * `useState<DBTable[]>([])` that nothing fills. The backend is Firestore, which
 * has collections and documents — not SQL tables — and a client cannot read
 * row counts, index counts or disk sizes. With no metadata feed wired, the
 * inspector and its SQL wording are removed rather than shown as a working
 * explorer over always-empty data.
 */
export const SystemDatabaseTab: React.FC = () => {
  return (
    <div className="space-y-6">
      {/* Upper overview status */}
      <div className="flex flex-col md:flex-row md:items-center justify-between border-b border-gray-800 pb-4 shrink-0 gap-4">
        <div>
          <h3 className="text-sm font-black tracking-wider text-white font-mono uppercase">
            FIRESTORE COLLECTION METADATA
          </h3>
          <p className="text-[10px] text-gray-400 font-mono mt-0.5">
            Read-only metadata explorer • No write path exists on this screen
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono">
          <div className="flex items-center gap-2 bg-[#0c130e] border border-gray-800 rounded-xl px-3.5 py-1.5">
            <span className="relative flex h-2 w-2">
              <span className="relative inline-flex rounded-full h-2 w-2 bg-gray-600"></span>
            </span>
            <span className="text-gray-300 font-bold">No live connection telemetry</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Collection manifest */}
        <div className="lg:col-span-2 p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 space-y-4 shadow-xl">
          <span className="block text-xs font-black text-emerald-400 font-mono uppercase tracking-widest">
            Collection Manifest
          </span>

          <div className="py-16 text-center space-y-2">
            <Database size={24} className="text-gray-700 mx-auto animate-pulse" />
            <p className="text-xs text-gray-500 font-mono max-w-xl mx-auto leading-relaxed">
              No collection metadata yet — no collection/table inspector is wired to
              a live data source. Firestore does not expose row counts, index counts
              or disk size to a client, so this view stays empty until an
              operational metadata feed exists.
            </p>
          </div>
        </div>

        {/* Inspector standby — hidden controls, not a fake explorer */}
        <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl flex flex-col justify-between">
          <div className="space-y-4">
            <div className="border-b border-gray-800 pb-3 flex items-center justify-between">
              <span className="font-mono text-xs font-black text-emerald-400 uppercase tracking-widest">
                Collection Inspector
              </span>
            </div>
            <div className="py-12 text-center space-y-2">
              <Server size={24} className="text-gray-700 mx-auto" />
              <p className="text-xs text-gray-500 font-mono leading-relaxed">
                Unavailable — there is no metadata source to inspect. No path
                lookup, index list or relationship map is offered here.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
