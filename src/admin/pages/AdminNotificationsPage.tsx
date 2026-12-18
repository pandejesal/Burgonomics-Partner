/**
 * RETIRED (W10-R3-F12) — this page is intentionally NOT routed.
 *
 * The /admin/notifications-hub route redirects to /admin/orders. The broadcast
 * action below is real (POST /notifications/broadcast), but this page is not
 * mounted anywhere. Kept only because the repository's copy guards still read
 * this file; do not import it into a route or nav.
 *
 * Firebase Push Notification Core — real vs. local, stated plainly.
 *
 * Two different actions live on this page, and the copy must never blur them:
 *  - "Save Campaign Draft" is LOCAL ONLY: the row is written to
 *    marketingStorage (this device's localStorage) and nothing is sent.
 *  - "Broadcast to Devices" is a REAL send through
 *    partnerFunctionsApi.sendBroadcast → POST /notifications/broadcast, which
 *    reaches every registered device. It is reachable only through the
 *    ConfirmDialog, and the counts it reports are measured by the server.
 *
 * An operator who believes the broadcast is a draft will fire an irreversible
 * mass push, so no label or subtitle may claim that nothing here is sent.
 */
import React, { useState } from "react";
import { toast } from "sonner";
import { Bell, Send, CheckCircle, Users, Megaphone } from "lucide-react";
import { PageHeader } from "../components/Headers";
import { StatCard, AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { Timeline, ActivityItem, ConfirmDialog } from "../components/Utilities";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import { useAuthStore } from "@/stores/authStore";
import { isBrandRole } from "@/core/auth/routePolicy";
import { marketingStorage, type PushLog } from "./marketingData";

const INITIAL_PUSH_LOGS: PushLog[] = [
  {
    id: "push_1",
    title: "Buy 1 Get 1 Free is Back",
    body: "Double Veg Supreme is available today at all outlets.",
    target: "All Registered Customers",
    sentAt: "2026-07-19 12:00",
    successCount: 1420,
    status: "fixture",
  },
  {
    id: "push_2",
    title: "Weekend Feast Fries Alert",
    body: "Get a free Peri Peri Fry on checkouts exceeding ₹350. Apply code FREEPERIPERI.",
    target: "Koramangala Bangalore users",
    sentAt: "2026-07-18 17:30",
    successCount: 410,
    status: "fixture",
  },
];

export const AdminNotificationsPage: React.FC = () => {
  const { user } = useAuthStore();
  // W9-R3-F6: POST /notifications/broadcast is gated server-side by
  // requireRole(["brand_owner", "developer"]). Offering an enabled broadcast to
  // every other role produced a guaranteed 403 after the operator confirmed an
  // irreversible mass push. The button is disabled with the reason, and the
  // server gate stays the authority.
  const canBroadcast = isBrandRole(user?.role);
  const broadcastDeniedCopy =
    "Broadcast is unavailable for your role — the server accepts POST /notifications/broadcast from brand owner and developer only.";
  const [logs, setLogs] = useState<PushLog[]>(() => [
    // Fixture rows are a development aid; a production admin must only see
    // broadcasts that were actually recorded.
    ...(import.meta.env.DEV ? INITIAL_PUSH_LOGS : []),
    ...marketingStorage.getPushLogs(),
  ]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [sendSuccess, setSendSuccess] = useState(false);
  // Readiness-9: measured result of the last real broadcast + confirm gate.
  // Broadcasts reach every registered device — never one tap away.
  const [lastResult, setLastResult] = useState<{
    targeted: number;
    successCount: number;
    failureCount: number;
  } | null>(null);
  const [confirmBroadcast, setConfirmBroadcast] = useState(false);

  // Honest local save: no request is made. The draft is persisted on this
  // device (marketingStorage) and clearly labeled as NOT dispatched —
  // inventing delivery counts would be worse than a local draft.
  const handleDispatchPush = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;

    const newLog: PushLog = {
      id: `push_${Date.now()}`,
      title,
      body,
      target: "All registered devices",
      sentAt: new Date().toISOString().replace("T", " ").substring(0, 16),
      successCount: 0,
      status: "draft",
    };

    marketingStorage.addPushLog(newLog);
    setLogs((prev) => [newLog, ...prev]);
    setSendSuccess(true);
    setLastResult(null); // stale-banner guard: this save made no broadcast
    setTitle("");
    setBody("");
  };

  // Readiness-9: REAL send through the server broadcast route. Runs only
  // after the confirm dialog (a broadcast reaches every registered device).
  // Records the server-measured counts — never estimates — and reports
  // failures loudly with no history row written.
  const handleBroadcast = async () => {
    if (!canBroadcast) return; // server gate is the authority; never even ask
    if (!title.trim() || !body.trim() || isSending) return;
    setConfirmBroadcast(false);
    setIsSending(true);
    setSendSuccess(false);
    setLastResult(null);
    try {
      const res = await partnerFunctionsApi.sendBroadcast({
        title: title.trim(),
        body: body.trim(),
      });
      const entry: PushLog = {
        id: res.broadcastId,
        title: title.trim(),
        body: body.trim(),
        target: "All registered devices",
        sentAt: new Date().toISOString().replace("T", " ").substring(0, 16),
        successCount: res.successCount,
        targeted: res.targeted,
        failedCount: res.failureCount,
        status: "sent",
      };
      marketingStorage.addPushLog(entry);
      setLogs((prev) => [entry, ...prev]);
      setLastResult({
        targeted: res.targeted,
        successCount: res.successCount,
        failureCount: res.failureCount,
      });
      setSendSuccess(true);
      setTitle("");
      setBody("");
    } catch (err) {
      toast.error("Broadcast NOT sent.", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsSending(false);
    }
  };

  // Stat cards count real state only: drafts exclude fixtures and dispatches,
  // and the delivery average is computed from server-measured send rows
  // (targeted/successCount as returned at send time) — never from fixtures.
  const sentLogs = logs.filter((l) => l.status === "sent" && (l.targeted ?? 0) > 0);
  const sentTargeted = sentLogs.reduce((s, l) => s + (l.targeted ?? 0), 0);
  const avgDeliveryPct =
    sentTargeted > 0
      ? Math.round((sentLogs.reduce((s, l) => s + l.successCount, 0) / sentTargeted) * 100)
      : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Firebase Push Notification Core"
        description="Craft local campaign drafts or broadcast to every registered device."
        breadcrumbs={[{ label: "Notifications" }]}
      />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <StatCard
          title="Total Tokens Synced"
          value="—"
          icon={Users}
          subtext="No live token count wired"
        />
        <StatCard
          title="Avg Delivery Rate"
          value={avgDeliveryPct === null ? "—" : `${avgDeliveryPct}%`}
          icon={CheckCircle}
          subtext={avgDeliveryPct === null ? "No dispatches yet" : "From server-measured sends"}
        />
        <StatCard
          title="Local Campaign Drafts"
          value={logs.filter((l) => l.status === "draft").length}
          icon={Megaphone}
          subtext="Saved on this device — never dispatched"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Creator panel */}
        <AdminCard
          title="Create FCM Campaign"
          subtitle="Drafts save to this device only — Broadcast to Devices sends to every registered device after you confirm"
        >
          <form onSubmit={handleDispatchPush} className="space-y-4 font-sans">
            {/* The server route's BroadcastSchema is strict and has no target
              field, and it multicasts to all device tokens. A selector here
              would be a dead control: state the real reach instead. */}
            <div className="p-3 rounded-2xl border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-[#1A1A1A] text-xs font-semibold text-gray-500 dark:text-gray-400">
              All registered devices — cohort targeting is not available yet
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-gray-400 uppercase tracking-wider">
                Campaign Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. BOGO Burger Madness is Live"
                className="w-full p-3 rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] text-sm text-gray-800 dark:text-gray-100 focus:outline-none"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-gray-400 uppercase tracking-wider">
                Campaign Body Message
              </label>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="e.g., Double-cheese burgers are back. Use code BOGO at checkout."
                rows={3}
                className="w-full p-3 rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] text-sm text-gray-800 dark:text-gray-100 focus:outline-none"
                required
              />
            </div>

            {sendSuccess &&
              (lastResult ? (
                <div className="p-3.5 rounded-2xl bg-emerald-50 text-emerald-800 text-xs font-semibold flex items-center gap-2">
                  <CheckCircle size={15} />
                  <span>
                    Broadcast delivered to {lastResult.successCount} of {lastResult.targeted}{" "}
                    devices
                    {lastResult.failureCount > 0
                      ? ` (${lastResult.failureCount} failed)` : ""}{" "}
                    — server-measured, recorded in history below.
                  </span>
                </div>
              ) : (
                <div className="p-3.5 rounded-2xl bg-amber-50 text-amber-800 text-xs font-semibold flex items-center gap-2">
                  <CheckCircle size={15} />
                  <span>Draft saved on this device — not dispatched. Use Broadcast below to send.</span>
                </div>
              ))}

            <AdminButton type="submit" variant="secondary" className="w-full">
              <Send size={14} />
              <span>Save Campaign Draft</span>
            </AdminButton>
            {/* Readiness-9: the REAL send — confirm-gated, server-measured.
                W9-R3-F6: disabled for roles the server denies. */}
            <AdminButton
              type="button"
              variant="primary"
              isLoading={isSending}
              disabled={!canBroadcast}
              title={canBroadcast ? undefined : broadcastDeniedCopy}
              className="w-full"
              onClick={() => {
                if (!canBroadcast) return;
                if (!title.trim() || !body.trim()) {
                  toast.error("Write a title and body first.");
                  return;
                }
                setConfirmBroadcast(true);
              }}
            >
              <Megaphone size={14} />
              <span>Broadcast to Devices</span>
            </AdminButton>
            {!canBroadcast && (
              <p
                role="note"
                className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 leading-snug"
              >
                {broadcastDeniedCopy} Saving a local draft still works.
              </p>
            )}
            <ConfirmDialog
              isOpen={confirmBroadcast}
              onClose={() => setConfirmBroadcast(false)}
              onConfirm={() => void handleBroadcast()}
              title="Broadcast to all registered devices?"
              description="This sends the campaign to every registered device immediately. Counts reported afterwards are measured by the server."
              confirmLabel="Send Broadcast"
              isDestructive
            />
          </form>
        </AdminCard>

        {/* Dispatch Logs timeline */}
        <AdminCard
          title="Draft Log"
          subtitle="Drafts, dispatch records, and fixtures — each row states whether it was actually sent."
        >
          <Timeline>
            {logs.map((log) => (
              <ActivityItem
                key={log.id}
                title={log.title}
                description={`${log.body} \nTarget: ${log.target} · ${
                  log.status === "fixture"
                    ? "Fixture entry — never dispatched"
                    : log.status === "sent"
                      ? `Sent to ${log.successCount} of ${log.targeted ?? log.successCount} devices${
                          (log.failedCount ?? 0) > 0 ? ` (${log.failedCount} failed)` : ""
                        } — server-measured`
                      : "Draft — not dispatched"
                }.`}
                time={log.sentAt}
                variant={log.status === "fixture" ? "warning" : log.status === "sent" ? "success" : "info"}
                icon={Bell}
              />
            ))}
          </Timeline>
        </AdminCard>
      </div>
    </div>
  );
};
