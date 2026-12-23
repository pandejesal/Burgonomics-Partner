/**
 * `retireAcknowledged` tuple edge (KDS audit D11).
 *
 * The exact-tuple lookup falls back to "any row with the same order/target/scope"
 * so a mid-flight refresh still gets retired. That fallback must never be used
 * by the QUARANTINE retry (which clears a row the server already applied) and
 * must never delete a row that is itself quarantined: with a quarantined row Q
 * and a newer replacement R of the same order/target, the fallback used to
 * delete R, drop Q's quarantine key, and leave Q on disk - losing R's
 * never-sent intent.
 */
import { describe, expect, it, vi } from "vitest";
import {
  pendingKdsBumpKey,
  retryQuarantinedKdsRetirement,
  selectKdsRetirementIndex,
  type PendingKdsBump,
} from "./useKDSRealtimeStream";

function bump(over: Partial<PendingKdsBump> = {}): PendingKdsBump {
  return {
    orderId: "ord_1",
    targetStatus: "preparing",
    queuedAt: 100,
    expectedStatus: "pending",
    scopeKey: "scope-a",
    ...over,
  };
}

describe("selectKdsRetirementIndex", () => {
  it("finds the FULL tuple, not merely a same-order/target row", () => {
    const acked = bump({ queuedAt: 100 });
    const rows = [bump({ queuedAt: 200 }), acked];
    expect(selectKdsRetirementIndex(rows, acked)).toBe(1);
  });

  it("exactOnly refuses to fall back to a newer replacement of the same intent", () => {
    const acked = bump({ queuedAt: 100 });
    const replacement = bump({ queuedAt: 200, expectedStatus: "preparing" });
    expect(selectKdsRetirementIndex([replacement], acked, { exactOnly: true })).toBe(-1);
  });

  it("the ack path still retires a refreshed non-quarantined row", () => {
    const acked = bump({ queuedAt: 100 });
    const refreshed = bump({ queuedAt: 200, expectedStatus: "preparing" });
    expect(selectKdsRetirementIndex([refreshed], acked)).toBe(0);
  });

  it("the ack path never retires a QUARANTINED row as a fallback", () => {
    const acked = bump({ queuedAt: 100 });
    const quarantined = bump({ queuedAt: 200 });
    const keys = new Set([pendingKdsBumpKey(quarantined)]);
    expect(selectKdsRetirementIndex([quarantined], acked, { quarantined: keys })).toBe(-1);
  });
});

describe("quarantine retirement with a newer replacement on disk", () => {
  it("retires the quarantined row and leaves the replacement's intent queued", async () => {
    const q = bump({ queuedAt: 100 });
    const replacement = bump({ queuedAt: 200, expectedStatus: "preparing" });
    const rows = [q, replacement];
    const quarantined = new Set([pendingKdsBumpKey(q)]);

    // Mirrors retireAcknowledged's exact-only storage removal.
    const retire = vi.fn((item: PendingKdsBump) => {
      const index = selectKdsRetirementIndex(rows, item, { exactOnly: true });
      if (index < 0) return true;
      rows.splice(index, 1);
      return true;
    });

    const result = await retryQuarantinedKdsRetirement(rows, quarantined, retire);

    expect(rows).toEqual([replacement]);
    expect(result.cleared).toBe(1);
    expect(quarantined.has(pendingKdsBumpKey(q))).toBe(false);
    expect(vi.mocked(retire)).toHaveBeenCalledTimes(1);
  });
});
