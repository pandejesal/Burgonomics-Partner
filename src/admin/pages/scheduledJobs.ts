/**
 * The payment-recovery schedulers that exist in this backend
 * (`functions/src/index.ts`, all on Asia/Kolkata). Shared by the payment health
 * page and the system cron-jobs tab so the two surfaces cannot drift.
 *
 * There is no hourly Razorpay-vs-ledger comparison job, which is what an older
 * payment-health card claimed.
 */
export const SCHEDULED_PAYMENT_RECOVERY_JOBS = [
  {
    job: "recoverStuckCaptureFulfilmentsJob",
    cadence: "Every 5 minutes",
    purpose: "Finishes or refunds a capture decision stuck past its gate lease",
  },
  {
    job: "sweepAwaitingCaptureOrdersJob",
    cadence: "Every 15 minutes",
    purpose: "Re-reads authorised-but-uncaptured payments at the gateway",
  },
  {
    job: "sweepStuckSettlementCapturesJob",
    cadence: "Every 30 minutes",
    purpose: "Recovers settlement captures that stalled mid-sweep",
  },
] as const;
