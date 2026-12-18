import React from "react";
import { AlertTriangle, Clock } from "lucide-react";
import { SCHEDULED_PAYMENT_RECOVERY_JOBS } from "@/admin/pages/scheduledJobs";

/**
 * W8-R3-F8 — "Cron Jobs" and "Queue Manager" both rendered `SystemQueueTab`,
 * so two tabs described the same (absent) queue while this backend DOES run a
 * set of real Cloud Scheduler jobs. This tab is a static reference to the
 * schedulers that exist in `functions/src/index.ts`, with the schedule strings
 * copied from that source; it is explicitly not a live Cloud Scheduler read.
 */
const SCHEDULED_JOBS = [
  ...SCHEDULED_PAYMENT_RECOVERY_JOBS,
  {
    job: "retryPetpoojaOrders",
    cadence: "Every 5 minutes",
    purpose: "Re-posts KOTs the POS did not acknowledge, from the server-side outbox",
  },
  {
    job: "hourlyPetpoojaMenuSync",
    cadence: "Hourly",
    purpose: "Pulls each active outlet's menu from Petpooja",
  },
] as const;

export const SystemCronJobsTab: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="p-4 rounded-xl bg-[#0c130e] border border-gray-800 font-mono text-xs flex items-start gap-3">
        <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-400" />
        <div>
          <span className="font-bold block uppercase tracking-wider text-[10px] text-amber-400">
            Schedule reference — not a live scheduler read
          </span>
          <p className="mt-1 leading-relaxed text-gray-400">
            These jobs are deployed as Cloud Functions schedulers. This console cannot
            query Cloud Scheduler, so it shows the job names and cadences from the
            functions source, not last-run times, results or next-run timestamps.
          </p>
        </div>
      </div>

      <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-4">
        <div className="border-b border-gray-800 pb-4">
          <h3 className="text-sm font-black tracking-wider text-white font-mono uppercase">
            SCHEDULED FUNCTIONS
          </h3>
          <p className="text-[10px] text-gray-500 font-mono mt-0.5">
            Names and cadences read from functions/src/index.ts — all times Asia/Kolkata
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
              {SCHEDULED_JOBS.map((entry) => (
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
