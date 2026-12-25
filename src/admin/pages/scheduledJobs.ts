/**
 * W9-R3-F5 — the complete list of deployed Cloud Scheduler jobs.
 *
 * Source of truth: `functions/src/index.ts` (every `onSchedule(...)` export,
 * all Asia/Kolkata). Names + cadences are copied from that file; purposes are
 * the job's own one-line description. The system console cannot query Cloud
 * Scheduler, so this is a static reference — it is NOT a live scheduler read
 * and carries no last-run data.
 *
 * The cron-jobs tab used to list 5 of these 26 as if that were the estate; it
 * now renders this manifest and states the count, and a test pins the row
 * count so a new scheduler cannot silently go missing here.
 *
 * Keep in sync when a scheduler is added or removed in functions/src/index.ts.
 */
export interface DeployedScheduledJob {
  job: string;
  cadence: string;
  purpose: string;
}

export const DEPLOYED_SCHEDULED_JOBS = [
  {
    job: "hourlyPetpoojaMenuSync",
    cadence: "Hourly (0 * * * *)",
    purpose: "Pulls each active outlet's menu from Petpooja",
  },
  {
    job: "retryPetpoojaOrders",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Re-posts KOTs the POS did not acknowledge, from the server-side outbox",
  },
  {
    job: "alertPendingPetpoojaOrders",
    cadence: "Every minute (*/1)",
    purpose: "Raises the 2-minute POS-pending alert and the 5-minute escalation",
  },
  {
    job: "retryPetpoojaOrderCancels",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Retries POS order cancellations; parks the ones needing a human",
  },
  {
    job: "restoreSoldOutItems",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Restores items whose sold-out timer expired, syncing POS stock",
  },
  {
    job: "ticketInactivityReminder",
    cadence: "Every 15 minutes (*/15)",
    purpose: "Sends inactivity reminders on stale support tickets",
  },
  {
    job: "pollActivePorterDeliveries",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Reconciles active Porter deliveries when callbacks are missed",
  },
  {
    job: "pollActiveShadowfaxDeliveries",
    cadence: "Every 5 minutes (*/5)",
    purpose:
      "Reconciles active Shadowfax deliveries, plus dispatch-ready and cancel retries",
  },
  {
    job: "pollActiveBorzoDeliveries",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Reconciles active Borzo deliveries via GET /api/business/1.8/orders when callbacks are missed",
  },
  {
    job: "autoRebookCancelledDispatches",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Re-dispatches carrier-cancelled orders with the next provider",
  },
  {
    job: "markDispatchAcceptOverdueJob",
    cadence: "Every minute (* * * * *)",
    purpose: "Marks a booking with no accepted rider after 8 minutes for staff action",
  },
  {
    job: "sweepStaleDispatchClaimsJob",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Parks orders with an expired dispatch claim so a second rider is never booked",
  },
  {
    job: "monthlyBranchSettlements",
    cadence: "Daily at 00:20 IST (20 0 * * *)",
    purpose: "Settles the previous calendar month per branch; later days are no-ops",
  },
  {
    job: "monthlyBranchPayouts",
    cadence:
      "Monthly on the 2nd at 09:00 IST (PAYOUT_SCHEDULER_CRON default; env-overridable)",
    purpose: "RazorpayX franchise payouts — disabled unless explicitly enabled",
  },
  {
    job: "cleanupExpiredGuestSessions",
    cadence: "Daily at 03:00 IST (0 3 * * *)",
    purpose: "Purges expired guest-session carts",
  },
  {
    job: "pruneOperationalRetention",
    cadence: "Daily at 04:15 IST (15 4 * * *)",
    purpose: "Deletes rows past their retention policy across the reviewed collection list",
  },
  {
    job: "anonymiseAgedRecords",
    cadence: "Daily at 04:30 IST (30 4 * * *)",
    purpose: "Anonymises aged support tickets and orders without deleting money/tax content",
  },
  {
    job: "archiveAdminAuditLogs",
    cadence: "Daily at 04:45 IST (45 4 * * *)",
    purpose: "Archives admin_audit_logs before TTL expiry, honouring legal holds",
  },
  {
    job: "expireAbandonedUnpaidOrdersJob",
    cadence: "Every 10 minutes (*/10)",
    purpose: "Cancels abandoned unpaid online orders only after the gateway confirms no money",
  },
  {
    job: "recoverStuckCaptureFulfilmentsJob",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Finishes or refunds a capture decision stuck past its gate lease",
  },
  {
    job: "drainCouponObligationsJob",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Drains durable coupon obligations so a captured order never loses its slot",
  },
  {
    job: "sweepStaleAdmissionReceiptsJob",
    cadence: "Every 5 minutes (*/5)",
    purpose: "Re-sends admission notices whose send process died holding a lease",
  },
  {
    job: "sweepStuckSettlementCapturesJob",
    cadence: "Every 30 minutes (*/30)",
    purpose: "Recovers settlement captures that stalled mid-sweep",
  },
  {
    job: "sweepAwaitingCaptureOrdersJob",
    cadence: "Every 15 minutes (*/15)",
    purpose: "Re-reads authorised-but-uncaptured payments at the gateway",
  },
  {
    job: "retryPendingEvidenceErasures",
    cadence: "Every 30 minutes (*/30)",
    purpose: "Retries pending evidence-erasure deletes for account deletions",
  },
  {
    job: "resweepIncompleteAccountErasures",
    cadence: "Every 30 minutes (*/30)",
    purpose: "Re-runs account-erasure cleanup for Auth users already deleted",
  },
] as const satisfies readonly DeployedScheduledJob[];

/**
 * The payment-recovery schedulers, derived from the full manifest so the
 * payment health page and the system cron-jobs tab cannot drift. There is no
 * hourly Razorpay-vs-ledger comparison job, which is what an older
 * payment-health card claimed.
 */
export const SCHEDULED_PAYMENT_RECOVERY_JOBS = DEPLOYED_SCHEDULED_JOBS.filter((entry) =>
  [
    "recoverStuckCaptureFulfilmentsJob",
    "sweepAwaitingCaptureOrdersJob",
    "sweepStuckSettlementCapturesJob",
  ].includes(entry.job),
);
