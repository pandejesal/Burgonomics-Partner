import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { motion } from "motion/react";
import { AdminCard } from "@/admin/components/Cards";
import { AdminButton } from "@/admin/components/Buttons";
import {
  petpoojaGateway,
  PETPOOJA_OUTBOX_QUEUE,
  type QueueJob,
  type QueueOverview,
} from "@/core/integrations/petpooja";
import {
  Boxes,
  AlertTriangle,
  CheckCircle,
  Clock,
  ListRestart,
  Sliders,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { PetpoojaUnmatchedPanel } from "./PetpoojaUnmatchedPanel";

/**
 * Queue Dashboard.
 *
 * There is exactly ONE queue the live gateway can report: the KOT push outbox
 * (`petpooja-outbox`, see HttpPetpoojaGateway.getQueues). The previous page
 * invented `petpooja-menu-sync`, `petpooja-webhook-handler` and
 * `petpooja-stock-reconciler` cards and filtered every job by those names, so
 * the real outbox never matched and every card read STANDBY. Its Pause/Drain/
 * Clean buttons had no backend: they always toasted "idle" whatever the state.
 *
 * This page now derives its cards from getQueues().jobs (always keeping the
 * real outbox queue visible, even when empty), shows the gateway's own overview
 * counters, and wires Retry to the only real retry path — replayWebhook(), which
 * replays the outbox through POST /petpooja/pushOrder. No other control is
 * offered because no other control exists.
 */

const EMPTY_OVERVIEW: QueueOverview = {
  status: "standby",
  activeJobsCount: 0,
  waitingJobsCount: 0,
  failedJobsCount: 0,
  delayedJobsCount: 0,
  completedJobsCount: 0,
  jobs: [],
};

const OVERVIEW_STATUS_LABEL: Record<QueueOverview["status"], string> = {
  standby: "STANDBY",
  active: "ACTIVE",
  paused: "PAUSED",
};

function queueDescription(name: string): string {
  return name === PETPOOJA_OUTBOX_QUEUE
    ? "KOT push outbox. Failed or unacknowledged pushes stay here until a replay is acknowledged."
    : `Reported by the gateway as '${name}'. This client has no replay control for it.`;
}

export function PetpoojaQueuesPage() {
  const [selectedQueue, setSelectedQueue] = useState(PETPOOJA_OUTBOX_QUEUE);
  const [activeTab, setActiveTab] = useState<QueueJob["state"]>("waiting");
  const [queueOverview, setQueueOverview] = useState<QueueOverview>(EMPTY_OVERVIEW);
  // Two surfaces on one page: the gateway's outbox dashboard and the
  // server-backed parked-event review queue. Keeping them on this page avoids
  // a new nav tab for a surface ops reach only when something is parked.
  const [activeView, setActiveView] = useState<"queues" | "unmatched">("queues");

  // Load phase is kept distinct from the (zeroed) standby defaults above:
  // a failed getQueues() must never render as "Queue is idle".
  const [loadPhase, setLoadPhase] = useState<"loading" | "ok" | "failed">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isReplaying, setIsReplaying] = useState(false);
  const loadAttemptRef = useRef(0);

  const loadQueues = useCallback(async () => {
    const attempt = ++loadAttemptRef.current;
    setLoadPhase("loading");
    setLoadError(null);
    try {
      // P0-2: defer the Proxy access into the promise chain.
      const overview = await Promise.resolve().then(() => petpoojaGateway.getQueues());
      if (attempt !== loadAttemptRef.current) return; // superseded by a retry
      setQueueOverview(overview);
      setLoadPhase("ok");
    } catch (error) {
      if (attempt !== loadAttemptRef.current) return;
      setLoadError(error instanceof Error ? error.message : "Unknown error loading queues");
      setLoadPhase("failed");
    }
  }, []);

  useEffect(() => {
    void loadQueues();
  }, [loadQueues]);

  const jobs = queueOverview.jobs;

  // Real queue names, plus the outbox even while it holds zero jobs: it is the
  // one queue this gateway owns, so hiding it on an empty day would hide the
  // surface that matters. Unknown names are only shown when jobs actually name
  // them — never fabricated.
  const queueNames = useMemo(() => {
    const names = Array.from(new Set(jobs.map((j) => j.queue).filter(Boolean)));
    if (!names.includes(PETPOOJA_OUTBOX_QUEUE)) names.unshift(PETPOOJA_OUTBOX_QUEUE);
    return names;
  }, [jobs]);

  useEffect(() => {
    if (!queueNames.includes(selectedQueue)) setSelectedQueue(PETPOOJA_OUTBOX_QUEUE);
  }, [queueNames, selectedQueue]);

  const overviewStatus =
    loadPhase === "failed"
      ? "UNAVAILABLE"
      : loadPhase === "loading"
        ? "LOADING"
        : OVERVIEW_STATUS_LABEL[queueOverview.status];

  const queueCards = queueNames.map((name) => {
    const queueJobs = jobs.filter((j) => j.queue === name);
    return {
      name,
      description: queueDescription(name),
      active: queueJobs.filter((j) => j.state === "active").length,
      waiting: queueJobs.filter((j) => j.state === "waiting").length,
      failed: queueJobs.filter((j) => j.state === "failed").length,
      status: overviewStatus,
    };
  });

  const selectedQueueJobs = jobs.filter((j) => j.queue === selectedQueue);
  const filteredJobs = selectedQueueJobs.filter((j) => j.state === activeTab);

  const getJobCount = (state: QueueJob["state"]) =>
    selectedQueueJobs.filter((j) => j.state === state).length;

  /**
   * Retry = replayWebhook(). There is no server-side "retry one job" route: the
   * gateway replays the whole outbox and re-queues any push the POS did not
   * explicitly acknowledge. Only the outbox is replayable from this client.
   */
  const handleRetryPushes = async () => {
    const pending = selectedQueueJobs.filter(
      (j) => j.state === "waiting" || j.state === "failed" || j.state === "delayed",
    ).length;
    if (loadPhase !== "ok") {
      toast.info("Queue status is not loaded — reload the queue before retrying.");
      return;
    }
    if (pending === 0) {
      toast.info("No queued pushes to retry — this outbox is empty.");
      return;
    }
    setIsReplaying(true);
    try {
      const result = await petpoojaGateway.replayWebhook(selectedQueue);
      // Refresh before reporting depth: acknowledged tells the caller whether
      // ANY entry remains, not how many — the reloaded overview does.
      await loadQueues();
      if (result.acknowledged) {
        toast.success(`Replayed ${pending} queued push(es). The outbox is now empty.`);
      } else {
        toast.warning(
          `Replay ran but the POS did not acknowledge every push — some of the ${pending} queued KOT(s) are still in the outbox. Reload the queue for the current depth.`,
        );
      }
    } catch (error) {
      toast.error(
        `Replay failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setIsReplaying(false);
    }
  };

  const statusTone =
    overviewStatus === "ACTIVE"
      ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/20"
      : overviewStatus === "UNAVAILABLE"
        ? "bg-red-50 text-red-700 dark:text-red-300 border-red-500/20"
        : "bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/20";

  return (
    <div className="space-y-6">
      {/* View switcher: gateway queue dashboard vs the server-backed review
          queue. Same page, no new nav tab. */}
      <div className="flex items-center gap-1 rounded-xl border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-1 w-fit shadow-sm font-sans">
        {(
          [
            ["queues", "Queue dashboard"],
            ["unmatched", "Unmatched events"],
          ] as Array<["queues" | "unmatched", string]>
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={activeView === value}
            onClick={() => setActiveView(value)}
            className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer ${
              activeView === value
                ? "bg-primary text-white dark:bg-accent"
                : "text-gray-500 hover:text-gray-900 dark:hover:text-gray-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {activeView === "unmatched" ? (
        <PetpoojaUnmatchedPanel />
      ) : (
        <>
      {/* Queues fleet list — derived from the gateway's real jobs. */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {queueCards.map((q) => {
          const isSelected = selectedQueue === q.name;
          return (
            <motion.div
              key={q.name}
              whileHover={{ y: -2 }}
              onClick={() => setSelectedQueue(q.name)}
              className={`rounded-[20px] p-5 border text-left cursor-pointer transition-all duration-200 shadow-sm ${
                isSelected
                  ? "border-primary bg-primary/[0.02] dark:border-accent dark:bg-accent/[0.02] ring-2 ring-[#0E4825]/5 dark:ring-accent/10"
                  : "border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] hover:border-gray-200"
              }`}
            >
              <div className="flex items-center justify-between mb-3 font-sans">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gray-50 dark:bg-gray-900 text-primary dark:text-emerald-400">
                  <Boxes size={18} />
                </div>
                <div className="flex gap-1.5 font-mono text-[9px] font-black uppercase tracking-wider">
                  <span className={`px-2 py-0.5 rounded border ${statusTone}`}>{q.status}</span>
                  <span className="px-2 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400">
                    Waiting: {q.waiting}
                  </span>
                </div>
              </div>

              <div className="space-y-1 font-sans">
                <h4 className="text-xs font-black text-gray-900 dark:text-white truncate">
                  {q.name}
                </h4>
                <p className="text-[10px] font-semibold text-gray-400">{q.description}</p>
                <p className="text-[10px] font-mono font-bold text-gray-400 uppercase tracking-wider pt-1">
                  Waiting: {q.waiting} • Failed: {q.failed}
                </p>
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* Gateway overview counters — the real thing, or the load failure. */}
      <div className="bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800 rounded-[20px] p-4 shadow-sm grid grid-cols-2 sm:grid-cols-6 gap-3 font-sans">
        <div className="col-span-2 sm:col-span-1">
          <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
            Gateway status
          </span>
          <span className={`inline-block mt-1 px-2 py-0.5 rounded text-[10px] font-black border font-mono ${statusTone}`}>
            {overviewStatus}
          </span>
        </div>
        {(
          [
            ["Waiting", queueOverview.waitingJobsCount],
            ["Failed", queueOverview.failedJobsCount],
            ["Delayed", queueOverview.delayedJobsCount],
            ["Completed", queueOverview.completedJobsCount],
          ] as Array<[string, number]>
        ).map(([label, value]) => (
          <div key={label}>
            <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
              {label}
            </span>
            <span className="text-sm font-black font-mono text-gray-800 dark:text-gray-200">
              {loadPhase === "ok" ? value : "—"}
            </span>
          </div>
        ))}
        {/* W10-R3-F11: no worker pool exists in this client or on the server, so
            an "active / in flight" count is not a measurable number. Saying so
            beats printing a constant 0 beside measured counters. */}
        <div>
          <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
            In flight
          </span>
          <span
            className="text-sm font-black font-mono text-gray-400"
            title="No executor runs queued jobs, so an in-flight count is not measurable"
          >
            Not measurable
          </span>
        </div>
      </div>

      {/* Control Actions toolbar */}
      <div className="bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800 rounded-[20px] p-4 shadow-sm flex flex-wrap gap-3 items-center justify-between font-sans">
        <div className="flex items-center gap-2">
          <Sliders size={14} className="text-primary dark:text-emerald-400" />
          <span className="text-xs font-black uppercase tracking-wider text-gray-800 dark:text-gray-200">
            Queue Actions ({selectedQueue})
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {selectedQueue === PETPOOJA_OUTBOX_QUEUE && (
            <AdminButton
              variant="outline"
              size="sm"
              isLoading={isReplaying}
              onClick={() => void handleRetryPushes()}
            >
              <ListRestart size={12} className="mr-1" />
              <span>Retry Pushes</span>
            </AdminButton>
          )}
          <AdminButton variant="outline" size="sm" onClick={() => void loadQueues()}>
            <RefreshCw size={12} className="mr-1" />
            <span>Reload Queue</span>
          </AdminButton>
        </div>
      </div>

      {/* Jobs State Tabs visualizer */}
      <div className="border-b border-gray-100 dark:border-gray-800/80 flex gap-1 font-sans overflow-x-auto no-scrollbar">
        {(
          ["active", "waiting", "completed", "failed", "delayed", "paused"] as QueueJob["state"][]
        ).map((tab) => {
          const isActive = activeTab === tab;
          const count = getJobCount(tab);

          return (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`px-4 py-3 border-b-2 text-[10px] font-black uppercase tracking-wider transition-all duration-150 cursor-pointer ${
                isActive
                  ? "border-primary text-primary dark:border-accent dark:text-accent-light font-black"
                  : "border-transparent text-gray-400 hover:text-gray-700"
              }`}
            >
              <div className="flex items-center gap-2">
                <span>{tab}</span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold font-mono ${
                    isActive ? "bg-primary/10 text-primary" : "bg-gray-100 text-gray-500"
                  }`}
                >
                  {count}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Jobs list dashboard */}
      <AdminCard
        title="Queue Jobs"
        subtitle={`Jobs the gateway reports for '${selectedQueue}'`}
      >
        <div className="space-y-4">
          {loadPhase === "failed" ? (
            <div role="alert" className="text-center py-12 font-sans">
              <AlertTriangle size={24} className="mx-auto text-red-500 mb-2" />
              <p className="text-xs font-bold text-gray-800 dark:text-gray-200">
                Queue status unavailable. Could not load queue data
                {loadError ? `: ${loadError}` : "."}
              </p>
              <p className="text-xs font-semibold text-gray-400 mt-1 mb-4">
                Job counts shown above may be incomplete — this is not an idle queue.
              </p>
              <AdminButton variant="outline" size="sm" onClick={() => void loadQueues()}>
                <span>Retry</span>
              </AdminButton>
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="text-center py-12 text-gray-400 font-sans">
              {loadPhase === "loading" ? (
                <>
                  <Clock size={24} className="mx-auto text-gray-300 dark:text-gray-600 mb-2 animate-spin" />
                  <p className="text-xs font-semibold">Loading queue status…</p>
                </>
              ) : (
                <>
                  <CheckCircle size={24} className="mx-auto text-gray-300 dark:text-gray-600 mb-2" />
                  <p className="text-xs font-semibold">
                    {selectedQueueJobs.length === 0
                      ? "No jobs in this queue. Queue is idle."
                      : `No jobs in the '${activeTab.toUpperCase()}' state — ${selectedQueueJobs.length} job(s) are in other states.`}
                  </p>
                </>
              )}
            </div>
          ) : (
            filteredJobs.map((job) => (
              <div
                key={job.id}
                className="rounded-xl border border-gray-100 dark:border-gray-800 p-5 bg-gray-50/50 dark:bg-gray-900/20 font-sans"
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-100 dark:border-gray-800/50 pb-3 mb-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-extrabold text-sm text-gray-900 dark:text-white">
                        {job.name}
                      </span>
                      <span className="font-mono text-[10px] text-gray-400 font-bold">
                        ID: {job.id}
                      </span>
                    </div>
                    <div className="text-[10px] text-gray-400 font-bold font-mono uppercase">
                      Created: {job.createdAt} • Attempt: {job.attempts} of {job.maxAttempts}
                    </div>
                  </div>

                  {job.state === "failed" && (
                    <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-red-50 text-red-700 font-mono flex items-center gap-1 shrink-0">
                      <AlertTriangle size={11} />
                      <span>Fault Threshold Triggered</span>
                    </span>
                  )}
                  {job.state === "active" && (
                    <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-50 text-emerald-700 font-mono flex items-center gap-1 shrink-0">
                      <Clock size={11} className="animate-spin" />
                      <span>Processing Node</span>
                    </span>
                  )}
                  {job.state === "waiting" && (
                    <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-blue-50 text-blue-700 font-mono flex items-center gap-1 shrink-0">
                      <Boxes size={11} />
                      <span>In Queue Pool</span>
                    </span>
                  )}
                  {job.state === "completed" && (
                    <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-50 text-emerald-700 font-mono flex items-center gap-1 shrink-0">
                      <CheckCircle size={11} />
                      <span>Succeeded</span>
                    </span>
                  )}
                </div>

                {/* Job diagnostic details */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Arguments payload */}
                  <div className="space-y-1.5 font-sans">
                    <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                      Arguments / Payload Input
                    </span>
                    <pre className="p-3 rounded-lg bg-gray-950 text-gray-300 border border-gray-800 font-mono text-[10px] leading-relaxed max-h-32 overflow-y-auto no-scrollbar">
                      {JSON.stringify(job.payload, null, 2)}
                    </pre>
                  </div>

                  {/* Last recorded error for this outbox entry. There is no
                      stacktrace client-side; the gateway stores the message
                      (network/refusal) from the last push or replay. */}
                  <div className="space-y-1.5 font-sans">
                    <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                      Last Attempt Error
                    </span>
                    {job.errorMessage ? (
                      <pre className="p-3 rounded-lg bg-red-950/10 text-red-500 border border-red-900/35 font-mono text-[10px] leading-relaxed max-h-32 overflow-y-auto no-scrollbar font-semibold">
                        {job.errorMessage}
                      </pre>
                    ) : (
                      <div className="p-3 rounded-lg bg-emerald-50/10 border border-emerald-900/10 text-emerald-600 font-mono text-[10px] italic">
                        No failed attempt recorded for this job yet.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </AdminCard>
        </>
      )}
    </div>
  );
}
