/**
 * Truth model for the Petpooja webhook console (W10-R3-F5 / F6).
 *
 * What actually exists in this stack:
 *  - The Functions backend writes ONE inbound audit row per admitted callback to
 *    `pos_webhook_audits` (functions/src/modules/petpooja/webhookAudit.ts:
 *    `{ source, endpoint, outcome, restId, orderId, itemId, itemCount, partial,
 *    event, detail, receivedAt }`).
 *  - `firestore.rules` denies every client read/write on `pos_webhook_audits`
 *    (`allow read, write: if false`), so a partner console CANNOT display that
 *    trail.
 *  - `petpooja_webhook_logs` is admin-readable but has NO writer anywhere in
 *    this repository, so the feed is always empty.
 *
 * The console therefore must never claim a live delivery stream. These helpers
 * are pure so the copy and states are pinned by tests.
 */

/** How the browser subscription itself is doing — not a claim about deliveries. */
export type WebhookSubscriptionState = "paused" | "failed" | "subscribed";

export function webhookSubscriptionState(
  isPlaying: boolean,
  subscribeError: string | null,
): WebhookSubscriptionState {
  if (!isPlaying) return "paused";
  return subscribeError ? "failed" : "subscribed";
}

/** Chip label in the callback-routes header. */
export function webhookListenerLabel(state: WebhookSubscriptionState): string {
  switch (state) {
    case "paused":
      return "BROWSER FEED PAUSED";
    case "failed":
      return "BROWSER FEED FAILED";
    default:
      return "BROWSER FEED SUBSCRIBED";
  }
}

/**
 * One sentence stating exactly what this console can and cannot see.
 * Deliberately does not use "live", "listening" or "awaiting payloads": no
 * server writer feeds the collection it subscribes to.
 */
export const WEBHOOK_FEED_SCOPE_NOTICE =
  "Inbound webhook audits are written server-side to pos_webhook_audits, which Firestore rules deny to every client. The table below subscribes to petpooja_webhook_logs, an admin-readable collection that no server writer currently writes — expect it to stay empty.";

/** Empty-table copy: "no rows" here never means "no callbacks happened". */
export const WEBHOOK_FEED_EMPTY_NOTICE =
  "No rows in petpooja_webhook_logs. This does not mean no callbacks were delivered — the server records those in pos_webhook_audits, which this console cannot read.";

/** Status cell text for a record whose stored status is unknown/absent. */
export const WEBHOOK_STATUS_UNKNOWN_LABEL = "Not recorded";

/** Event-type cell text for a record whose stored type is unknown/absent. */
export const WEBHOOK_TYPE_UNKNOWN_LABEL = "not recorded";

export type WebhookStatusTone = "success" | "ignored" | "unknown" | "failure";

/**
 * Classify a stored status for rendering. A missing status is `unknown` — the
 * old mapper defaulted it to "success", which painted an unrecorded delivery
 * green.
 */
export function webhookStatusTone(status: string | null | undefined): WebhookStatusTone {
  const normalized = typeof status === "string" ? status.trim().toLowerCase() : "";
  if (!normalized || normalized === "unknown") return "unknown";
  if (normalized === "success" || normalized === "ok" || normalized === "delivered") return "success";
  if (normalized === "ignored" || normalized === "replay_ignored") return "ignored";
  return "failure";
}
