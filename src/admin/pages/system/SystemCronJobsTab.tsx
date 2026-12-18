import React from "react";
import { AlertTriangle, Clock } from "lucide-react";
import { DEPLOYED_SCHEDULED_JOBS } from "@/admin/pages/scheduledJobs";

/**
 * W8-R3-F8 — "Cron Jobs" and "Queue Manager" both rendered `SystemQueueTab`,
 * so two tabs described the same (absent) queue while this backend DOES run a
 * set of real Cloud Scheduler jobs.
 *
 * W9-R3-F5 — this tab listed 5 of the 25 deployed schedulers as if that were
 * the estate. It now renders the full manifest from
 * `@/admin/pages/scheduledJobs` (every `onSchedule` export in
 * `functions/src/index.ts`, same file the payment-health page reads) and
 * states the count, so the table can never claim to be complete while listing
 * a subset. It is still explicitly not a live Cloud Scheduler read.
 */
export const SystemCronJobsTab: React.FC = () => {
  const jobs = DEPLOYED_SCHEDULED_JOBS;

  return (
    <div className="space-y-6">
      <div className="p-4 rounded-xl bg-[#0c130e] border border-gray-800 font-mono text-xs flex items-start gap-3">
        <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-400" />
        <div>
          <span className="font-bold block uppercase tracking-wider text-[10px] text-amber-400">
            Schedule reference — not a live scheduler read
          </span>
          <p className="mt-1 leading-relaxed text-gray-400">
            All {jobs.length} deployed schedulers are listed below. This console
            cannot query Cloud Scheduler, so it shows the job names and cadences
            from the functions source, not last-run times, results or next-run
            timestamps.
          </p>
        </div>
      </div>

      <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-4">
        <div className="border-b border-gray-800 pb-4">
          <h3 className="text-sm font-black tracking-wider text-white font-mono uppercase">
            SCHEDULED FUNCTIONS
          </h3>
          <p className="text-[10px] text-gray-500 font-mono mt-0.5">
            {jobs.length} of {jobs.length} onSchedule jobs in functions/src/index.ts — all times
            Asia/Kolkata
          </p>
        </div>

        <div className="overflow-x-auto no-scrollbar rounded-xl border border-gray-800">
          <table className="w-full text-left border-collapse font-mono text-xs">
            <thead>
              <tr className="border-b border-gray-800 bg-black/40 text-[10px] font-black uppercase tracking-wider text-gray-400">
                <th scope="col" className="py-3 px-4">
                  Job
                </th>
                <th scope="col" className="py-3 px-4">
                  Cadence
                </th>
                <th scope="col" className="py-3 px-4">
                  Purpose
                </th>
                <th scope="col" className="py-3 px-4 text-right">
                  Last run
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800/60">
              {jobs.map((entry) => (
                <tr key={entry.job}>
                  <td className="py-3 px-4 font-bold text-gray-200 break-all">{entry.job}</td>
                  <td className="py-3 px-4 text-gray-400">{entry.cadence}</td>
                  <td className="py-3 px-4 text-gray-400">{entry.purpose}</td>
                  <td className="py-3 px-4 text-right text-gray-600 uppercase tracking-widest text-[10px]">
                    Not measured
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-gray-600">
          <Clock size={12} />
          <span>No run history is available to this client</span>
        </div>
      </div>
    </div>
  );
};
