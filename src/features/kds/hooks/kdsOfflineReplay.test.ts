import { describe, it, expect, vi } from "vitest";
import {
  replayPendingKdsBumps,
  describeDrainOutcome,
  pendingKdsBumpKey,
  isKdsBumpQuarantined,
  selectKdsReplayEligible,
  retryQuarantinedKdsRetirement,
  classifyOfflineBumpOwnership,
  KDS_DRAIN_RETRY_DELAY_MS,
  type PendingKdsBump,
} from "./useKDSRealtimeStream";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";

function bump(orderId: string): PendingKdsBump {
  return {
    orderId,
    targetStatus: "preparing",
    queuedAt: Date.now(),
    expectedStatus: "pending",
    scopeKey: "scope-a",
  };
}

/**
 * LOW — silent failed offline bumps.
 *
 * Replay failures were swallowed with no feedback and nothing re-triggered
 * the drain; 409 rows re-409ed forever. The replay core is pure so the
 * contract is pinned here: 500s stay queued + warn + retry, 409s are dropped
 * with their own notice.
 */
describe("offline bump replay (useKDSRealtimeStream)", () => {
  it("one 500 on replay: row retained, counted as failed, never treated as stale", async () => {
    const rows = [bump("ord-1")];
    const retire = vi.fn();
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: () => Promise.reject(new Error("Request failed with status 500")),
      retire,
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 0, failed: 1, staleDropped: 0 });
    expect(retire).not.toHaveBeenCalled();
  });

  it("mixed replay: the ack retires, the 500 stays queued", async () => {
    const rows = [bump("ord-1"), bump("ord-2")];
    const retire = vi.fn();
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: (item) =>
        item.orderId === "ord-1"
          ? Promise.resolve()
          : Promise.reject(new Error("Request failed with status 500")),
      retire,
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 1, failed: 1, staleDropped: 0 });
    expect(retire).toHaveBeenCalledTimes(1);
    expect(retire).toHaveBeenCalledWith(rows[0]);
  });

  it("409 (status-shaped) replay: row dropped, never re-409ed", async () => {
    const rows = [bump("ord-9")];
    const retire = vi.fn();
    const conflict = Object.assign(new Error("Precondition Failed"), {
      status: 409,
    });
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: () => Promise.reject(conflict),
      retire,
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 1 });
    expect(retire).toHaveBeenCalledWith(rows[0]);
  });

  it('409 (message-shaped) replay: "already moved" is also stale, not a failure', async () => {
    const retire = vi.fn();
    const result = await replayPendingKdsBumps({
      eligible: [bump("ord-9")],
      mutate: () =>
        Promise.reject(new Error("Order already moved by another terminal")),
      retire,
      isCurrent: () => true,
    });
    expect(result.staleDropped).toBe(1);
    expect(result.failed).toBe(0);
    expect(retire).toHaveBeenCalledTimes(1);
  });

  it("the real bump wrapper still classifies a keyword-less 409 as stale", async () => {
    // The server's stale body is a human sentence with no "stale"/"conflict"
    // word: only the structured 409 survives classification. This pins the
    // REAL partnerFunctionsApi wrapper (not a hand-built rejection) so a
    // message-only rethrow cannot silently turn the row into an endless retry.
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: "STALE_ORDER_STATUS",
              error:
                "Order o moved to READY since the screen loaded; refresh before acting",
            }),
            { status: 409, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    try {
      const rows = [bump("ord-real")];
      const retire = vi.fn();
      const result = await replayPendingKdsBumps({
        eligible: rows,
        mutate: () =>
          partnerFunctionsApi.bumpOrderStatus({
            orderId: "ord-real",
            status: "preparing",
            expectedStatus: "pending",
          }),
        retire,
        isCurrent: () => true,
      });
      expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 1 });
      expect(retire).toHaveBeenCalledWith(rows[0]);
    } finally {
      vi.stubGlobal("fetch", realFetch);
    }
  });

  it("stops issuing new replays once the scope is gone", async () => {
    const mutate = vi.fn(() => Promise.resolve());
    const result = await replayPendingKdsBumps({
      eligible: [bump("ord-1")],
      mutate,
      retire: () => {},
      isCurrent: () => false,
    });
    expect(mutate).not.toHaveBeenCalled();
    expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 0 });
  });

  it("failed outcome: warning names the exact count and requests a retry", () => {
    const outcome = describeDrainOutcome({
      acked: 0,
      failed: 1,
      staleDropped: 0,
    });
    expect(outcome.retry).toBe(true);
    expect(outcome.failedWarning).not.toBeNull();
    expect(outcome.failedWarning?.title).toContain("1");
    expect(outcome.failedWarning?.description).toMatch(/still queued/i);
  });

  it("clean outcome: no warning, no retry", () => {
    const outcome = describeDrainOutcome({
      acked: 2,
      failed: 0,
      staleDropped: 0,
    });
    expect(outcome.retry).toBe(false);
    expect(outcome.failedWarning).toBeNull();
    expect(outcome.staleNotice).toBeNull();
  });

  it("stale outcome: its own notice, no retry", () => {
    const outcome = describeDrainOutcome({
      acked: 0,
      failed: 0,
      staleDropped: 2,
    });
    expect(outcome.retry).toBe(false);
    expect(outcome.staleNotice?.title).toMatch(/another terminal/i);
  });

  it("accepted row whose storage retirement fails is not reported acked and warns without auto-retry", async () => {
    const rows = [bump("ord-retire-fail")];
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: () => Promise.resolve(),
      retire: () => false,
      isCurrent: () => true,
    });
    expect(result).toEqual({
      acked: 0,
      failed: 0,
      staleDropped: 0,
      persistenceFailed: 1,
    });
    const outcome = describeDrainOutcome(result);
    expect(outcome.retry).toBe(false);
    expect(outcome.persistenceWarning?.title).toMatch(/could not be cleared/i);
    expect(outcome.persistenceWarning?.description).toMatch(/quarantined/i);
  });

  it("stale-409 row whose storage retirement fails still warns about the stale terminal and is quarantined", async () => {
    const rows = [bump("ord-stale-retire-fail")];
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: () =>
        Promise.reject(
          Object.assign(new Error("STALE_ORDER_STATUS"), { status: 409 }),
        ),
      retire: () => false,
      isCurrent: () => true,
    });
    expect(result).toEqual({
      acked: 0,
      failed: 0,
      staleDropped: 0,
      staleRetirementFailed: 1,
    });
    const outcome = describeDrainOutcome(result);
    expect(outcome.retry).toBe(false);
    expect(outcome.staleNotice?.title).toMatch(/another terminal/i);
    expect(outcome.staleNotice?.title).toMatch(/not cleared/i);
    expect(outcome.staleNotice?.description).toMatch(/quarantined/i);
  });

  it("mixed leftover failure plus quarantine keeps retrying failures but never the quarantined row", async () => {
    const quarantined = bump("ord-applied-retire-fail");
    const failing = bump("ord-still-failing");
    const result = await replayPendingKdsBumps({
      eligible: [quarantined, failing],
      mutate: (item) => {
        if (item.orderId === failing.orderId) {
          return Promise.reject(new Error("Request failed with status 500"));
        }
        return Promise.resolve();
      },
      retire: (item) =>
        item.orderId === quarantined.orderId ? false : undefined,
      isCurrent: () => true,
    });
    expect(result).toEqual({
      acked: 0,
      failed: 1,
      staleDropped: 0,
      persistenceFailed: 1,
    });
    const outcome = describeDrainOutcome(result);
    expect(outcome.retry).toBe(true);
    expect(outcome.persistenceWarning).not.toBeNull();
  });

  it("mixed stale hit title says partially cleared, not dropped", () => {
    const outcome = describeDrainOutcome({
      acked: 0,
      failed: 0,
      staleDropped: 2,
      staleRetirementFailed: 1,
    });
    expect(outcome.staleNotice?.title).toMatch(/partially cleared/i);
    expect(outcome.staleNotice?.description).toMatch(/1 stale row/i);
  });

  it("quarantine identity is the exact queued tuple, so a newer re-bump is replayable", () => {
    const applied = bump("ord-identity");
    const newer = {
      ...bump("ord-identity"),
      queuedAt: (applied.queuedAt ?? 0) + 1,
    };
    const quarantined = new Set([pendingKdsBumpKey(applied)]);
    expect(isKdsBumpQuarantined(applied, quarantined)).toBe(true);
    expect(isKdsBumpQuarantined(newer, quarantined)).toBe(false);
    expect(
      isKdsBumpQuarantined({ ...applied, scopeKey: "scope-b" }, quarantined),
    ).toBe(false);
  });

  it("drain selection excludes quarantined rows but not newer or unquarantined rows", () => {
    const quarantinedRow = bump("ord-q");
    const newerRow = {
      ...bump("ord-q"),
      queuedAt: (quarantinedRow.queuedAt ?? 0) + 1,
    };
    const other = bump("ord-other");
    const quarantined = new Set([pendingKdsBumpKey(quarantinedRow)]);
    expect(
      selectKdsReplayEligible(
        [quarantinedRow, newerRow, other],
        quarantined,
      ).map((row) => row.orderId),
    ).toEqual(["ord-q", "ord-other"]);
    expect(
      selectKdsReplayEligible(
        [quarantinedRow, newerRow, other],
        quarantined,
      )[0],
    ).toBe(newerRow);
  });

  it("enqueue dedupe treats a quarantined same-target row as already applied but allows a different target", () => {
    const applied = bump("ord-dedupe");
    const newer = {
      ...bump("ord-dedupe"),
      queuedAt: (applied.queuedAt ?? 0) + 1,
    };
    const differentTarget = {
      ...bump("ord-dedupe"),
      targetStatus: "ready" as const,
    };
    const quarantined = new Set([pendingKdsBumpKey(applied)]);
    const input = {
      orderId: "ord-dedupe",
      targetStatus: "preparing" as const,
      scopeKey: "scope-a",
    };
    expect(classifyOfflineBumpOwnership([applied], input, quarantined)).toEqual(
      { liveOwned: [], alreadyApplied: applied },
    );
    expect(
      classifyOfflineBumpOwnership([applied, newer], input, quarantined)
        .liveOwned,
    ).toEqual([newer]);
    expect(
      classifyOfflineBumpOwnership([differentTarget], input, quarantined)
        .alreadyApplied,
    ).toBeUndefined();
    expect(
      classifyOfflineBumpOwnership(
        [applied],
        { ...input, scopeKey: "scope-b" },
        quarantined,
      ),
    ).toEqual({ liveOwned: [], alreadyApplied: undefined });
  });

  it("retire-only retry unquarantines a row once storage accepts the cleanup and never mutates it", async () => {
    const row = bump("ord-retire-recover");
    const other = bump("ord-untouched");
    const quarantined = new Set([pendingKdsBumpKey(row)]);
    const retire = vi.fn(() => false);
    expect(
      await retryQuarantinedKdsRetirement([row, other], quarantined, retire),
    ).toEqual({ rows: [row, other], cleared: 0 });
    expect(quarantined.has(pendingKdsBumpKey(row))).toBe(true);
    expect(retire).toHaveBeenCalledTimes(1);
    retire.mockReturnValue(true);
    expect(
      await retryQuarantinedKdsRetirement([row, other], quarantined, retire),
    ).toEqual({ rows: [other], cleared: 1 });
    expect(quarantined.has(pendingKdsBumpKey(row))).toBe(false);
    expect(retire).toHaveBeenCalledTimes(2);
  });

  it("awaits an ASYNC retirement before deciding to unquarantine", async () => {
    const row = bump("ord-retire-async");
    const quarantined = new Set([pendingKdsBumpKey(row)]);
    let resolved = false;
    const retire = vi.fn(async () => {
      // The Web Locks mutex makes the real retirement async; a caller that did
      // not await would treat the pending promise as success and drop the row
      // while storage still holds it.
      await Promise.resolve();
      resolved = true;
      return false;
    });
    const result = await retryQuarantinedKdsRetirement([row], quarantined, retire);
    expect(resolved).toBe(true);
    expect(result).toEqual({ rows: [row], cleared: 0 });
    expect(quarantined.has(pendingKdsBumpKey(row))).toBe(true);
  });

  it("retry delay is a positive finite interval", () => {
    expect(Number.isFinite(KDS_DRAIN_RETRY_DELAY_MS)).toBe(true);
    expect(KDS_DRAIN_RETRY_DELAY_MS).toBeGreaterThan(0);
  });
});

describe("permanent refusals are terminal for the queue row", () => {
  it.each([
    ["ORDER_NOT_PAID", { status: 409, code: "ORDER_NOT_PAID" }],
    ["DISPATCH_RIDER_REQUIRED", { status: 409, code: "DISPATCH_RIDER_REQUIRED" }],
    ["typed message only", { status: 409, message: "ORDER_NOT_PAID: order is unpaid" }],
  ])("drops the row for %s instead of re-POSTing every 5s", async (_label, rejection) => {
    const row = bump("ord-permanent");
    const retire = vi.fn(() => true);
    const mutate = vi.fn(async () => {
      throw Object.assign(new Error("refused"), rejection);
    });

    const result = await replayPendingKdsBumps({
      eligible: [row],
      mutate,
      retire,
      isCurrent: () => true,
    });

    expect(result.permanentDropped).toBe(1);
    expect(result.failed).toBe(0);
    expect(retire).toHaveBeenCalledTimes(1);

    const described = describeDrainOutcome(result);
    // No 5s drain retry and no "still queued" warning: the row is gone.
    expect(described.retry).toBe(false);
    expect(described.failedWarning).toBeNull();
    expect(described.permanentNotice?.title).toMatch(/cannot apply/i);
  });

  it("an unknown/transient rejection still stays queued and retries", async () => {
    const retire = vi.fn(() => true);
    const result = await replayPendingKdsBumps({
      eligible: [bump("ord-transient")],
      mutate: async () => {
        throw Object.assign(new Error("gateway timeout"), { status: 503 });
      },
      retire,
      isCurrent: () => true,
    });
    expect(result.failed).toBe(1);
    expect(result.permanentDropped).toBeUndefined();
    expect(describeDrainOutcome(result).retry).toBe(true);
  });
});