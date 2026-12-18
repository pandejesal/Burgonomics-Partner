import { describe, expect, it } from "vitest";
import {
  WEBHOOK_FEED_EMPTY_NOTICE,
  WEBHOOK_FEED_SCOPE_NOTICE,
  WEBHOOK_STATUS_UNKNOWN_LABEL,
  webhookListenerLabel,
  webhookStatusTone,
  webhookSubscriptionState,
} from "./webhookFeedTruth";

/**
 * W10-R3-F5/F6 — the webhook console must not claim a live delivery feed.
 *
 * The real inbound audit is `pos_webhook_audits`, which firestore.rules denies to
 * every client, and `petpooja_webhook_logs` (the only readable trail) has no
 * writer. These pins keep the copy from drifting back to "LISTENING"/"awaiting
 * live payloads", and keep a missing status from rendering as a success.
 */
describe("webhook subscription state — browser feed, not delivery monitor", () => {
  it("reports paused / failed / subscribed from the subscription's own state", () => {
    expect(webhookSubscriptionState(false, null)).toBe("paused");
    expect(webhookSubscriptionState(true, "permission-denied")).toBe("failed");
    expect(webhookSubscriptionState(true, null)).toBe("subscribed");
  });

  it("never labels the feed as listening or active", () => {
    const labels = [
      webhookListenerLabel("paused"),
      webhookListenerLabel("failed"),
      webhookListenerLabel("subscribed"),
    ].join(" ");
    expect(labels).toContain("BROWSER FEED");
    expect(labels.toUpperCase()).not.toContain("LISTENING");
    expect(labels.toUpperCase()).not.toContain("ACTIVE");
  });

  it("states the audit collection is client-denied and the readable one has no writer", () => {
    expect(WEBHOOK_FEED_SCOPE_NOTICE).toContain("pos_webhook_audits");
    expect(WEBHOOK_FEED_SCOPE_NOTICE).toContain("petpooja_webhook_logs");
    expect(WEBHOOK_FEED_SCOPE_NOTICE).toContain("deny");
    expect(WEBHOOK_FEED_SCOPE_NOTICE.toLowerCase()).not.toContain("awaiting incoming live payloads");
    // "no rows" must never read as "no callbacks".
    expect(WEBHOOK_FEED_EMPTY_NOTICE).toContain("pos_webhook_audits");
    expect(WEBHOOK_FEED_EMPTY_NOTICE).toContain("does not mean");
  });
});

describe("webhookStatusTone — a missing status is unknown, never success", () => {
  it("maps absent/blank/unknown to unknown", () => {
    expect(webhookStatusTone(undefined)).toBe("unknown");
    expect(webhookStatusTone(null)).toBe("unknown");
    expect(webhookStatusTone("")).toBe("unknown");
    expect(webhookStatusTone("unknown")).toBe("unknown");
  });

  it("maps explicit outcomes honestly", () => {
    expect(webhookStatusTone("SUCCESS")).toBe("success");
    expect(webhookStatusTone("ok")).toBe("success");
    expect(webhookStatusTone("ignored")).toBe("ignored");
    expect(webhookStatusTone("replay_ignored")).toBe("ignored");
    expect(webhookStatusTone("error")).toBe("failure");
    expect(webhookStatusTone("partial")).toBe("failure");
  });

  it("uses an explicit unknown label for the table", () => {
    expect(WEBHOOK_STATUS_UNKNOWN_LABEL).toBe("Not recorded");
  });
});
