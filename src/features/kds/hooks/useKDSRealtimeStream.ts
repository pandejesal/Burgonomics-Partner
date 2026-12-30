import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { logger } from "@/core/logging/logger";
import { useOrders } from "@/hooks/useOrders";
import { useAppStore } from "@/stores/appStore";
import { useAuthStore } from "@/stores/authStore";
import { db } from "@/config/firebase";
import {
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
} from "firebase/firestore";
import type { QueryConstraint } from "firebase/firestore";
import {
  fetchAliasedStoreOrders,
  canReadAliasedStoreOrders,
  normalizeOrderDoc,
  orderDocTimeMs,
  createKdsIngestionGate,
} from "@/utils/orderContract";
import { deliveryStoreIdsForBranches } from "@/utils/storeBranchRegistry";
import { classifyBumpFailure } from "../utils/bumpFailure";
import {
  chunkOrderBranchIds,
  chunkPlanCoversScope,
  isGlobalRole,
  resolveScopedBranchIds,
} from "@/utils/branchScope";
import {
  OPEN_ORDER_PAGE_SIZE,
  orderWindowTruncationNotice,
  pageWasCapped,
} from "@/utils/orderWindow";
import {
  playKDSArrivalCue,
  stopRepeatingKDSAlarm,
  resetKDSAlarmState,
  syncKDSAlarmState,
} from "@/utils/kdsAudio";
import {
  capNewOrderIds,
  type KdsNewOrderAlertState,
} from "@/features/kds/newOrderAlert";
import { isPermanentBumpRefusal, isStaleOrderConflict } from "@/utils/orderConflict";
import { orderPaymentChannel } from "@/utils/analyticsMath";
import { WALK_IN_CUSTOMER_ID } from "@/features/orders/utils/walkInOrder";
import type { Order, OrderStatus } from "@/types";
import { useOnlineStatus } from "@/components/ui/OfflineBanner";

/**
 * Bumped statuses a Recall can NEVER undo: the server freezes terminal orders
 * before it even compares `expectedStatus`, so a recall here is a guaranteed
 * 409 - and that 409 is `ORDER_STATUS_CONFLICT`, which the UI reports as
 * "another terminal already moved this order". Offering the control was a dead
 * button with misleading copy.
 */
const TERMINAL_BUMP_TARGETS = new Set([
  "delivered",
  "completed",
  "picked_up",
  "cancelled",
  "canceled",
  "refunded",
  "failed",
]);
function isTerminalBumpTarget(status: unknown): boolean {
  return TERMINAL_BUMP_TARGETS.has(String(status ?? "").trim().toLowerCase());
}

export interface RecalledOrderHistory {  order: Order;
  previousStatus: OrderStatus;
  /**
   * The status this bump PRODUCED. Recall's precondition is this exact status,
   * not "whatever the card shows now": if another terminal advanced the order
   * in the meantime, sending the newer status as `expectedStatus` let the recall
   * undo that terminal's work (ready -> pending). Optional only for older
   * in-memory entries; a missing value falls back to the displayed status.
   */
  bumpedStatus?: OrderStatus;
  timestamp: number;
  /**
   * Authorisation scope this bump happened under. Optional only for
   * backwards-compatible consumers of the type; every record this hook creates
   * is tagged, and an UNTAGGED record is never displayed (fail closed).
   */
  scopeKey?: string;
}

/** One queued offline bump. `queuedAt`/`expectedStatus` were added in v2. */
export interface PendingKdsBump {
  orderId: string;
  targetStatus: OrderStatus;
  /** Epoch ms the operator tapped — replays past the TTL are dropped. */
  queuedAt?: number;
  /** Status the KDS card showed when queued — lost-update precondition. */
  expectedStatus?: OrderStatus;
  /**
   * Authorisation scope that PRODUCED this bump (`kdsAuthScopeKey`).
   *
   * Optional for backwards compatibility with rows already on disk. A row
   * without it is never replayed under a guessed owner: it is retained and
   * reported. This field is queue metadata only and is NEVER sent to the
   * backend — the wire payload stays orderId/status/expectedStatus.
   */
  scopeKey?: string;
}

/**
 * An offline bump older than this is dropped instead of replayed. A queue
 * entry from last night must never flip a delivered/cancelled order back to
 * "preparing" as if it were fresh work.
 */
export const KDS_BUMP_TTL_MS = 10 * 60 * 1000;

const PENDING_BUMPS_KEY = "kds-pending-bumps:v1";
/** Web Locks name: serialises the outbox read-modify-write across tabs. */
const KDS_OUTBOX_LOCK = "kds-bump-outbox:v1";

/**
 * Serialise an outbox read-modify-write across same-origin documents.
 *
 * Two tabs (or a WebView plus a browser tab) each read `[]`, each push its own
 * row and each write the whole array back: the later write silently drops the
 * other tab's queued tap, while both operators were told it was queued. The
 * Web Locks API is the only cross-document mutex available to a browser; when
 * it is absent the callback still runs (single-tab behaviour unchanged).
 */
export function withKdsOutboxLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const locks =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request(KDS_OUTBOX_LOCK, { mode: "exclusive" }, fn) as Promise<T>;
  }
  return Promise.resolve().then(fn);
}

/** Silence beyond this while online forces a listener refresh (watchdog). */
export const KDS_SNAPSHOT_WATCHDOG_MS = 90_000;

/** Minimum gap between window `online` reconnect resubscriptions. */
export const KDS_RECONNECT_THROTTLE_MS = 5_000;

/** One-shot cache older than this is never adopted onto the KDS makeline. */
export const KDS_SEED_CACHE_MAX_AGE_MS = 60_000;

/**
 * Shape-validates the persisted outbox and drops entries past the TTL.
 * Entries written by older builds carry no `queuedAt` — those are treated as
 * expired rather than replayed with unknown age.
 */
export function readPendingKdsBumps(
  raw: string | null,
  nowMs: number = Date.now(),
): { fresh: PendingKdsBump[]; stale: PendingKdsBump[] } {
  const fresh: PendingKdsBump[] = [];
  const stale: PendingKdsBump[] = [];
  if (!raw) return { fresh, stale };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { fresh, stale };
  }
  if (!Array.isArray(parsed)) return { fresh, stale };
  for (const entry of parsed) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof (entry as PendingKdsBump).orderId !== "string" ||
      typeof (entry as PendingKdsBump).targetStatus !== "string"
    ) {
      continue;
    }
    const bump = entry as PendingKdsBump;
    const queuedAt = typeof bump.queuedAt === "number" ? bump.queuedAt : null;
    if (queuedAt === null || nowMs - queuedAt > KDS_BUMP_TTL_MS) {
      stale.push(bump);
      continue;
    }
    fresh.push(bump);
  }
  return { fresh, stale };
}

export function writePendingKdsBumps(queue: PendingKdsBump[]): boolean {
  try {
    window.localStorage.setItem(PENDING_BUMPS_KEY, JSON.stringify(queue));
    return true;
  } catch {
    /* storage unavailable/quota - caller must not claim the bump is queued */
    return false;
  }
}

/**
 * Tickets that RETURNED to pending since the previous tick (a recall).
 *
 * The seen-set deliberately never forgets an id that was pending once, so a
 * recalled ticket is not a "new" id and no arrival cue fired; and the
 * acknowledge latch only releases when the pending count RISES, so the board
 * could sit silent indefinitely with a recalled ticket on it. An id that is
 * pending now, was NOT pending on the previous tick (it had been bumped away),
 * and was seen before is exactly that recall.
 */
export function selectReturnedPendingIds(
  pendingIds: Iterable<string>,
  previousPendingIds: ReadonlySet<string>,
  seenIds: ReadonlySet<string>,
): string[] {
  const returned: string[] = [];
  for (const id of pendingIds) {
    if (!previousPendingIds.has(id) && seenIds.has(id)) returned.push(id);
  }
  return returned;
}

/**
 * Why the live onSnapshot listener stopped delivering. A missing composite
 * index is a deployment gap, not a data failure — but the operator-facing
 * consequence is identical, so the feed is not live either way.
 */
export type KdsStreamFailureKind = "missing_index" | "listener_error";

/**
 * One failing listener within a stream generation. A global role reads TWO
 * feeds (`createdAt` + the Delivery `placedAt` feed); the makeline is only
 * live when BOTH are healthy, so failures are tracked per feed rather than as
 * one shared flag that any healthy snapshot could erase.
 */
export type KdsFeedId = "primary" | "delivery";

export { createKdsIngestionGate } from "@/utils/orderContract";
export type { KdsIngestionGate } from "@/utils/orderContract";

/**
 * STRESS SWEEP 2026-10-24 (H3): eviction for the chime-dedupe set must not
 * evict ids that are STILL PENDING — the blind FIFO delete re-alarmed
 * long-pending tickets once their id scrolled out of the first 100 entries.
 */
export const pruneKdsSeenOrderIds = (
  seen: Set<string>,
  pendingIds: readonly string[],
  cap = 500,
  slice = 100,
): void => {
  if (seen.size <= cap) return;
  const pendingSet = new Set(pendingIds);
  let evicted = 0;
  for (const id of seen) {
    if (evicted >= slice) break;
    if (pendingSet.has(id)) continue; // never evict an active ticket
    seen.delete(id);
    evicted++;
  }
};

/**
 * Classify an onSnapshot error callback argument. `failed-precondition` is
 * Firestore's code for "this query needs an index that isn't deployed"; the
 * message check catches the same rejection surfaced without the code.
 */
export function classifyKdsStreamFailure(err: unknown): KdsStreamFailureKind {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  const message = (err as { message?: unknown } | null | undefined)?.message;
  if (code === "failed-precondition") return "missing_index";
  return /failed[- ]precondition|\bindex\b/i.test(String(message ?? ""))
    ? "missing_index"
    : "listener_error";
}

/**
 * Operator-readable error for the index-gap degradation. A module-level
 * instance keeps identity stable, so a repeatedly failing listener does not
 * re-render (or re-announce) the page on every identical rejection.
 */
export const KDS_STREAM_INDEX_ERROR: Error = Object.assign(
  new Error(
    "Live makeline stream unavailable — the Firestore index for this branch view is not deployed. Last good data stays on screen.",
  ),
  { name: "KdsStreamIndexError" },
);

/** What the KDS header may honestly claim about the makeline feed. */
export type KdsStreamStatus = "connecting" | "live" | "live_unavailable";

export interface KdsFeedStateInput {
  /** The branch-scoped onSnapshot listener has delivered ≥1 snapshot. */
  streamHydrated: boolean;
  /** The listener fired its error callback and no snapshot has arrived since. */
  listenerFailed: boolean;
  /** The one-shot useOrders query (seed/fallback) is still in flight. */
  oneShotLoading: boolean;
  /** The one-shot useOrders query rejected — fallback data is unavailable. */
  oneShotError: unknown;
  /**
   * Orders already verified in an earlier generation of the SAME scope are
   * still on screen. Optional; absent/false means "no verified history", which
   * preserves the cold-start controls below.
   */
  hasVerifiedLiveData?: boolean;
  /**
   * Browser connectivity (`navigator.onLine` mirror). Optional so existing
   * callers/tests that do not model connectivity keep their behaviour; when
   * explicitly false the feed can never claim to be live.
   */
  isOnline?: boolean;
}

/**
 * Header-badge state for the makeline feed. A failed listener must NEVER
 * read as live, and "live" is claimed only once some source has actually
 * delivered data — never from an unverified, silently-stalled stream.
 *
 * A one-shot failure only means the FALLBACK read failed. When previously
 * verified orders are still displayed (a same-scope refresh, mid-resubscribe),
 * that is not an unreadable makeline: the honest state is "connecting" while
 * the new generation proves itself. With no verified history a cold start plus
 * a failed one-shot is genuinely unavailable.
 */
export function deriveKdsStreamStatus(
  input: KdsFeedStateInput,
): KdsStreamStatus {
  // Offline the listener cannot deliver, whatever it last proved: claiming
  // "live" would be the frozen-board lie showing the last good read as fresh.
  if (input.isOnline === false) return "live_unavailable";
  if (input.listenerFailed) return "live_unavailable";
  if (input.streamHydrated) return "live";
  if (input.oneShotError && !input.hasVerifiedLiveData)
    return "live_unavailable";
  if (input.oneShotLoading) return "connecting";
  return "connecting";
}

/**
 * Authorisation identity for the makeline. Everything a KDS read depends on:
 * who it is, what role, which branches are actually resolved for reading, and
 * the UI selection. `selectedBranchId` alone is NOT an authorisation boundary —
 * two users can share a selection while seeing different tickets, and the same
 * user can narrow role or branch assignment without changing the selection.
 *
 * `resolvedBranchIds` is the sorted, normalised set `resolveScopedBranchIds`
 * produced (i.e. exactly what the query is clamped to), so a global role with
 * no selection ("all") is distinguishable from a scoped role that happens to
 * have the same empty selection.
 */
export function kdsAuthScopeKey(input: {
  userId: string | null | undefined;
  role: string | null | undefined;
  resolvedBranchIds: readonly string[];
  selectedBranchId: string | null | undefined;
}): string {
  const branches = [
    ...new Set(input.resolvedBranchIds.map((id) => String(id).trim())),
  ]
    .filter((id) => id.length > 0)
    .sort();
  return [
    input.userId ?? "anonymous",
    input.role ?? "no-role",
    branches.join(","),
    input.selectedBranchId ?? "all",
  ].join("::");
}

/**
 * Whether the data on screen was ever verified by the live stream or by a
 * successful one-shot read. Without this the columns would present an
 * unreadable feed as an empty kitchen ("grill is clear").
 */
export function kdsDataVerified(input: {
  streamHydrated: boolean;
  oneShotLoading: boolean;
  oneShotError: unknown;
}): boolean {
  return input.streamHydrated || (!input.oneShotLoading && !input.oneShotError);
}

/** Column body state — one source of truth for all three KDS columns. */
export type KdsColumnState = "loading" | "error" | "empty" | "orders";

/**
 * Decide what a makeline column renders. `error` requires that NO verified
 * data exists (dead listener AND unusable fallback); when the listener died
 * after data was verified the last good orders keep rendering instead of
 * being replaced by an error panel.
 */
export function deriveKdsColumnState(input: {
  isLoading: boolean;
  dataVerified: boolean;
  itemCount: number;
}): KdsColumnState {
  if (input.isLoading) return "loading";
  if (!input.dataVerified) return "error";
  return input.itemCount === 0 ? "empty" : "orders";
}

/**
 * Freshness label for the data-age chip. When the live feed is down the age
 * describes the LAST GOOD read, so a stale makeline can never masquerade as
 * fresh data.
 */
export function formatKdsDataAge(
  nowMs: number,
  lastRefreshAtMs: number,
  streamLive: boolean,
): string {
  const ageSec = Math.max(0, Math.round((nowMs - lastRefreshAtMs) / 1000));
  const value = ageSec < 60 ? `${ageSec}s` : `${Math.floor(ageSec / 60)}m`;
  return streamLive ? `data ${value} old` : `last good data ${value} old`;
}

/**
 * F11: a 409 / stale-precondition rejection means ANOTHER terminal already
 * moved this order. Reporting "order unchanged" is a lie in that case — and
 * leaves the operator staring at a stale card. Surface the conflict and force
 * a resubscribe so the board catches up.
 */
export { isStaleOrderConflict } from "@/utils/orderConflict";

/** Delay before a drain with leftover failures re-runs itself. */
export const KDS_DRAIN_RETRY_DELAY_MS = 5000;

/** Fallback unlock when a confirmed HTTP bump's Firestore echo never lands. */
export const KDS_BUMP_ECHO_TIMEOUT_MS = 5000;

/**
 * Stable identity of one queued bump. Used to quarantine rows whose server
 * call succeeded but whose local retirement write failed: replaying them
 * would repeat an already-applied bump, so they must not be replayed again
 * in this session even though they may still be on disk.
 */
export function pendingKdsBumpKey(bump: PendingKdsBump): string {
  return JSON.stringify([
    bump.scopeKey ?? "",
    bump.orderId,
    bump.targetStatus,
    bump.queuedAt ?? null,
    bump.expectedStatus ?? null,
  ]);
}

/** True when this exact queued row must not be auto-replayed this session. */
export function isKdsBumpQuarantined(
  bump: PendingKdsBump,
  quarantined: ReadonlySet<string>,
): boolean {
  return quarantined.has(pendingKdsBumpKey(bump));
}

/**
 * Watchdog decision for a silent makeline. True only when the on-screen data is
 * older than the watchdog window AND no forced refresh was attempted within that
 * same window - a dead feed must not re-subscribe on every 15s tick, and the
 * REGIONAL path has no scoped listener to restart, so its recovery is the
 * `refresh()` path (invalidate + refetch), not an epoch bump.
 */
export function shouldForceKdsRefresh(
  nowMs: number,
  lastRefreshAt: number,
  lastAttemptAt: number,
  windowMs: number = KDS_SNAPSHOT_WATCHDOG_MS,
): boolean {
  if (nowMs - lastRefreshAt <= windowMs) return false;
  return nowMs - lastAttemptAt >= windowMs;
}

/**
 * Module-level quarantine (not a per-mount ref): a KDS page remount must not
 * resurrect a row whose server call already succeeded. A page reload loses it
 * because the failed storage write means there is nothing durable to write;
 * that is why the retire-only retry below still runs on every drain trigger.
 */
const kdsQuarantinedBumps = new Set<string>();

/** Rows that may still be replayed: owned rows minus quarantined ones. */
export function selectKdsReplayEligible(
  ownedRows: readonly PendingKdsBump[],
  quarantined: ReadonlySet<string>,
): PendingKdsBump[] {
  return ownedRows.filter((item) => !isKdsBumpQuarantined(item, quarantined));
}

/**
 * Which queued row (if any) an acknowledgement may retire - BY INDEX.
 *
 * Identity is the FULL tuple (order, target, queuedAt, expectedStatus, scope):
 * an old ack must never delete a newer same-order intent. The refresh fallback
 * exists only for the live ack path, where a mid-flight repeat tap rewrote the
 * stored row's `queuedAt`/`expectedStatus` so the exact tuple vanished while the
 * same intent stayed queued. It is:
 *  - never used by the quarantine retry (`exactOnly`), which must never delete a
 *    DIFFERENT row while a row it cannot find is the one it was clearing;
 *  - never applied to a row that is itself quarantined (that row may be an
 *    accepted-but-uncleared intent whose own cleanup is still pending).
 */
export function selectKdsRetirementIndex(
  rows: readonly unknown[],
  acked: PendingKdsBump,
  options: { exactOnly?: boolean; quarantined?: ReadonlySet<string> } = {},
): number {
  const exact = rows.findIndex((candidate) => {
    if (!candidate || typeof candidate !== "object") return false;
    const row = candidate as PendingKdsBump;
    return (
      row.orderId === acked.orderId &&
      row.targetStatus === acked.targetStatus &&
      row.queuedAt === acked.queuedAt &&
      row.expectedStatus === acked.expectedStatus &&
      row.scopeKey === acked.scopeKey
    );
  });
  if (exact >= 0 || options.exactOnly) return exact;
  return rows.findIndex((candidate) => {
    if (!candidate || typeof candidate !== "object") return false;
    const row = candidate as PendingKdsBump;
    if (isKdsBumpQuarantined(row, options.quarantined ?? new Set())) return false;
    return (
      row.orderId === acked.orderId &&
      row.targetStatus === acked.targetStatus &&
      row.scopeKey === acked.scopeKey
    );
  });
}

/**
 * Enqueue dedupe for one order under THIS scope. A live owned row blocks a
 * duplicate queue entry; an already-applied quarantined row for the SAME
 * target must not be reported as freshly queued, but a different target may
 * still be queued as a new intent.
 */
export function classifyOfflineBumpOwnership(
  rows: readonly PendingKdsBump[],
  input: {
    orderId: string;
    targetStatus: PendingKdsBump["targetStatus"];
    scopeKey: string;
  },
  quarantined: ReadonlySet<string>,
): {
  liveOwned: PendingKdsBump[];
  alreadyApplied: PendingKdsBump | undefined;
} {
  const ownedForOrder = rows.filter(
    (row) => row.orderId === input.orderId && row.scopeKey === input.scopeKey,
  );
  return {
    liveOwned: ownedForOrder.filter(
      (row) => !isKdsBumpQuarantined(row, quarantined),
    ),
    alreadyApplied: ownedForOrder.find(
      (row) =>
        isKdsBumpQuarantined(row, quarantined) &&
        row.targetStatus === input.targetStatus,
    ),
  };
}

/**
 * Retry LOCAL retirement only for quarantined rows - never the server call.
 * Once storage accepts the cleanup write the row is removed AND dropped from
 * this pass's candidate list (so it cannot be replayed from the stale
 * pre-cleanup read); until then it stays on disk and remains quarantined.
 */
export async function retryQuarantinedKdsRetirement(
  rows: readonly PendingKdsBump[],
  quarantined: Set<string>,
  retire: (item: PendingKdsBump) => boolean | void | Promise<boolean | void>,
): Promise<{ rows: PendingKdsBump[]; cleared: number }> {
  let cleared = 0;
  const remaining: PendingKdsBump[] = [];
  for (const row of rows) {
    const key = pendingKdsBumpKey(row);
    if (!quarantined.has(key)) {
      remaining.push(row);
      continue;
    }
    // Retirement is a cross-tab lock-guarded read-modify-write, so it is async.
    if ((await retire(row)) === false) {
      remaining.push(row);
      continue;
    }
    quarantined.delete(key);
    cleared += 1;
  }
  return { rows: remaining, cleared };
}

/** Outcome counts of one offline-outbox replay pass. */
export interface DrainReplayResult {
  /** Replays the server accepted AND retired from device storage. */
  acked: number;
  /** Replays that failed and STAY queued (rows retained for a retry). */
  failed: number;
  /** Stale-precondition rows dropped - another terminal already moved them. */
  staleDropped: number;
  /**
   * Server accepted rows whose local retirement write failed (e.g. quota):
   * they may still be on disk and are NOT counted in acked. Quarantined from
   * automatic replay this session to avoid re-sending an accepted bump.
   */
  persistenceFailed?: number;
  /**
   * Stale-409 rows whose local retirement write failed: the order was already
   * moved elsewhere, but the row may remain on disk. Not counted in
   * staleDropped; still surfaces the stale notice/refresh and is quarantined.
   */
  staleRetirementFailed?: number;
  /**
   * Rows dropped because the server gave a TYPED, permanent refusal the same
   * payload can never satisfy (unpaid order, missing rider/handover). They are
   * dropped - NOT retried every 5s until the TTL - and get one honest notice.
   */
  permanentDropped?: number;
}

/**
 * Offline outbox replay core — pure apart from the injected I/O, so the
 * contract is pinned by unit tests (`kdsOfflineReplay.test.ts`).
 *
 * A 500-style rejection leaves its row queued and counts `failed`; a
 * stale-precondition rejection — the SAME error shape the live bump path
 * matches via `isStaleOrderConflict` (HTTP 409 or a
 * conflict/stale/already-moved message) — drops its row instead of
 * re-409ing forever. Stops issuing new replays the moment `isCurrent`
 * reports the scope moved or the drain was cancelled.
 */
export async function replayPendingKdsBumps(input: {
  eligible: readonly PendingKdsBump[];
  mutate: (item: PendingKdsBump) => Promise<unknown>;
  /** Return false when the local retirement write did not persist. */
  retire: (item: PendingKdsBump) => boolean | void | Promise<boolean | void>;
  isCurrent: () => boolean;
}): Promise<DrainReplayResult> {
  let acked = 0;
  let failed = 0;
  let staleDropped = 0;
  let persistenceFailed = 0;
  let staleRetirementFailed = 0;
  let permanentDropped = 0;
  for (const item of input.eligible) {
    if (!input.isCurrent()) break;
    try {
      await input.mutate(item);
      if ((await input.retire(item)) === false) persistenceFailed += 1;
      else acked += 1;
    } catch (err) {
      if (isStaleOrderConflict(err)) {
        if ((await input.retire(item)) === false) staleRetirementFailed += 1;
        else staleDropped += 1;
      } else if (isPermanentBumpRefusal(err)) {
        // A typed refusal (unpaid order, missing rider/handover) will NEVER
        // succeed by replaying the identical row: drop it instead of re-POSTing
        // every 5s until the TTL.
        if ((await input.retire(item)) === false) failed += 1;
        else permanentDropped += 1;
      } else {
        failed += 1;
      }
    }
  }
  return {
    acked,
    failed,
    staleDropped,
    ...(persistenceFailed > 0 ? { persistenceFailed } : {}),
    ...(staleRetirementFailed > 0 ? { staleRetirementFailed } : {}),
    ...(permanentDropped > 0 ? { permanentDropped } : {}),
  };
}

/** Operator-facing notices for one replay outcome, plus whether to retry. */
export interface DrainOutcomeDescription {
  retry: boolean;
  failedWarning: { title: string; description: string } | null;
  staleNotice: { title: string; description: string } | null;
  persistenceWarning: { title: string; description: string } | null;
  /** Rows dropped on a typed, permanent refusal (shown once, never retried). */
  permanentNotice: { title: string; description: string } | null;
}

/**
 * Decides what the operator is told after a replay pass: leftover failures
 * warn with the exact count and schedule a retry; dropped stale rows get
 * their own "another terminal already moved this order" notice; accepted
 * rows that could not be cleared from storage get an honest storage warning
 * (never auto-retried, since the server already accepted them).
 */
export function describeDrainOutcome(
  result: DrainReplayResult,
): DrainOutcomeDescription {
  const persistenceFailed = result.persistenceFailed ?? 0;
  const staleRetirementFailed = result.staleRetirementFailed ?? 0;
  const staleTotal = result.staleDropped + staleRetirementFailed;
  return {
    retry: result.failed > 0,
    failedWarning:
      result.failed > 0
        ? {
            title: `${result.failed} offline bump(s) did NOT apply - still queued`,
            description:
              "They are still queued and will retry automatically in a few seconds. If they keep failing, re-bump the order once you are back online.",
          }
        : null,
    staleNotice:
      staleTotal > 0
        ? {
            title:
              staleRetirementFailed > 0 && result.staleDropped === 0
                ? "Another terminal already moved this order - stale bump(s) not cleared"
                : staleRetirementFailed > 0
                  ? "Another terminal already moved this order - stale bump(s) partially cleared"
                  : "Another terminal already moved this order - stale bump(s) dropped",
            description:
              result.staleDropped > 0 && staleRetirementFailed > 0
                ? `${result.staleDropped} queued bump(s) were for a status another till already changed; ${staleRetirementFailed} stale row(s) could not be removed from device storage and are quarantined from replay this session. The board is loading the latest status.`
                : staleRetirementFailed > 0
                  ? `${staleRetirementFailed} stale row(s) could not be removed from device storage and are quarantined from replay this session. The board is loading the latest status.`
                  : `${result.staleDropped} queued bump(s) were for a status another till already changed. The board is loading the latest status.`,
          }
        : null,
    persistenceWarning:
      persistenceFailed > 0
        ? {
            title: `${persistenceFailed} applied bump(s) could not be cleared from device storage`,
            description:
              "The server accepted the bump(s), but device storage refused the cleanup write (storage full or unavailable). They are quarantined from automatic replay this session to avoid repeating the action - free device storage and check the order status.",
          }
        : null,
    permanentNotice:
      (result.permanentDropped ?? 0) > 0
        ? {
            title: `${result.permanentDropped} queued bump(s) cannot apply - dropped`,
            description:
              "The server refused the change itself (for example an unpaid order, or a dispatch with no rider), so replaying it cannot succeed. Those bump(s) were removed from the queue and the orders were left unchanged - resolve the cause, then bump again.",
          }
        : null,
  };
}

export function useKDSRealtimeStream() {
  const { user } = useAuthStore();
  const { selectedBranchId } = useAppStore();
  const {
    orders = [],
    isLoading,
    error: ordersError,
    updateOrderStatus,
    ordersDataScope,
    dataUpdatedAt = 0,
    refetch: refetchOrders,
    // r2 finding 1: the one-shot feed's own page bound. The regional makeline
    // reads ONLY through useOrders, so its cap is the cap that matters there.
    windowCapped: ordersFeedCapped,
  } = useOrders();

  // Shared connectivity: online/offline events PLUS focus/visibility
  // re-reads (a tablet waking from sleep may miss the event pair).
  const isOnline = useOnlineStatus();

  // Live makeline source: seeded from the one-shot useOrders query and then
  // owned exclusively by the branch-scoped Firestore snapshot (below).
  const [liveOrders, setLiveOrders] = useState<Order[]>(orders);
  // The auth scope `liveOrders` was populated under. A render-time fence
  // compares this against the CURRENT scope, so an identity switch can never
  // paint the previous identity's rows for even one commit — an effect-only
  // reset runs after render and would be too late.
  const [liveOrdersScope, setLiveOrdersScope] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<Error | null>(null);
  const [listenerEpoch, setListenerEpoch] = useState(0);
  // Bumped on window `online` (throttled) to resubscribe even when a stream
  // failed BEFORE `streamHydrated` (watchdog only runs once hydrated).
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const lastReconnectAtRef = useRef<number>(Number.NEGATIVE_INFINITY);
  const streamHydratedRef = useRef<boolean>(false);
  // Render-time mirror of streamHydratedRef: the header badge and the
  // column state must re-render the moment the listener's first snapshot
  // lands (or its failure proves no snapshot is coming).
  const [streamHydrated, setStreamHydrated] = useState<boolean>(false);

  // HISTORICAL verification of the dataset currently displayed. Deliberately
  // separate from per-generation `streamHydrated`: a same-scope refresh starts
  // a new generation (readiness resets to "connecting") but the orders on
  // screen were already verified, so the columns must keep rendering them
  // instead of flipping to an error panel. Tagged with the scope it was earned
  // under and cleared on any authorisation change.
  const [hasVerifiedLiveData, setHasVerifiedLiveData] =
    useState<boolean>(false);
  const [verifiedScope, setVerifiedScope] = useState<string | null>(null);

  // Primitive identity inputs. Depending on the raw `user` object meant a fresh
  // but equivalent object (same uid/role/branches) rebuilt everything below.
  const scopeUserId = user?.id ?? null;
  const scopeRole = user?.role ?? null;
  const regional = scopeRole === "regional_manager";
  // Only the canonical feed can prove a regional assignment. In particular,
  // session branchIds and the shared global-selection helper grant nothing.
  const regionalBranchSignature =
    regional &&
    ordersDataScope &&
    ordersDataScope.userId === scopeUserId &&
    ordersDataScope.role === scopeRole &&
    ordersDataScope.selectedBranchId === (selectedBranchId ?? null) &&
    !ordersError &&
    !isLoading
      ? JSON.stringify(ordersDataScope.resolvedBranchIds)
      : "[]";
  // Normalise BEFORE joining: an equal effective branch set must produce the
  // same signature even when the caller reorders, duplicates or pads ids.
  // A raw join would hash [y,z] and [z,y] differently while they mean the same.
  const scopeBranchListSignature = (user?.branchIds ?? [])
    .map((id) => String(id).trim())
    .filter((id) => id.length > 0)
    .filter((id, index, all) => all.indexOf(id) === index)
    .sort()
    .join("\u0000");

  // The typed minimal input `resolveScopedBranchIds` needs, rebuilt from the
  // stable signature — never from the raw `user` object, whose identity would
  // otherwise leak into every dependency list below. `null` when there is no
  // role at all: the resolver already accepts `null`, and fabricating a role
  // would be a silent authorisation claim.
  const scopeIdentity = useMemo(
    () =>
      scopeRole === null
        ? null
        : {
            role: scopeRole,
            branchIds: scopeBranchListSignature
              ? scopeBranchListSignature.split("\u0000")
              : [],
          },
    [scopeRole, scopeBranchListSignature],
  );

  // F6: the branch scope the stream actually reads — surfaced so the KDS
  // header can say when the Firestore `in` cap truncates it (no silent drop).
  // Declared early because the seeding path and the render fence both need it.
  // Stabilised: trimmed, deduped, sorted, so an equal fresh array (or a
  // reordered one) yields the SAME array instance.
  const scopeBranchIds = useMemo(
    () =>
      (regional
        ? (JSON.parse(regionalBranchSignature) as string[])
        : resolveScopedBranchIds(scopeIdentity, selectedBranchId)
      )
        .map((id) => String(id).trim())
        .filter((id) => id.length > 0)
        .filter((id, index, all) => all.indexOf(id) === index)
        .sort(),
    [regional, regionalBranchSignature, scopeIdentity, selectedBranchId],
  );

  // F6/W27-R3: the branch `in` dimension is read COMPLETELY on every path.  // This hook fans a scoped assignment out with `chunkOrderBranchIds` (see the
  // chunked read below), and a regional's rows come from `useOrders`, which
  // chunks the same way. The old `regional`-only answer told every branch role
  // its scope was truncated even though every chunk was queried. Completeness
  // is a fact about the read plan, not about the role: derive it from the
  // chunk plan. The bounded PAGE is a different fact and keeps its own notice
  // (`windowCapped`).
  const readsCompleteScope = regional || chunkPlanCoversScope(scopeBranchIds);

  // Branch-scoped roles cannot issue the store.id-only Delivery alias read
  // (rules are not filters), so linked Delivery tickets never reach this
  // makeline. Disclose that gap only once the scope is resolved/verified (a
  // regional scope comes from the server registry) and actually holds a
  // verified link; an unresolved registry resolves to [] and stays silent.
  const deliveryAliasExcluded =
    !canReadAliasedStoreOrders(scopeRole) &&
    deliveryStoreIdsForBranches(scopeBranchIds).length > 0;

  // Full authorisation identity (uid + role + resolved branches + selection).
  const authScopeKey = useMemo(
    () =>
      kdsAuthScopeKey({
        userId: user?.id ?? null,
        role: user?.role ?? null,
        resolvedBranchIds: scopeBranchIds,
        selectedBranchId: selectedBranchId ?? null,
      }),
    [user?.id, user?.role, scopeBranchIds, selectedBranchId],
  );

  /**
   * PROVENANCE. The one-shot rows may only be trusted when the cache entry that
   * produced them was keyed by THIS authorisation scope. The descriptor is null
   * while the query is pending or serving a placeholder from a previous query,
   * so a lagging A result can never be attributed to B.
   */
  const oneShotOwnedByScope = useMemo(() => {
    if (!ordersDataScope) return false;
    return (
      kdsAuthScopeKey({
        userId: ordersDataScope.userId,
        role: ordersDataScope.role,
        resolvedBranchIds: ordersDataScope.resolvedBranchIds,
        selectedBranchId: ordersDataScope.selectedBranchId,
      }) === authScopeKey
    );
  }, [ordersDataScope, authScopeKey]);
  const regionalFeedVerified =
    regional && oneShotOwnedByScope && !isLoading && !ordersError;

  // Latest scope for async callbacks. A captured local compared against another
  // captured local is a tautology; this ref is what a resolution must check.
  const latestAuthScopeKeyRef = useRef<string>(authScopeKey);
  latestAuthScopeKeyRef.current = authScopeKey;

  // Last page per global feed, retained ACROSS same-scope refreshes so a new
  // generation's first primary snapshot cannot drop the Delivery tickets that
  // were already on screen. Each retained page carries its own cache
  // provenance (`fromCache` of the snapshot that produced it): the merged
  // board may be stamped verified/fresh only when EVERY retained page is
  // server-fresh, never on one feed's server snapshot alone. Reset whenever
  // the authorised scope changes.
  const globalPagesRef = useRef<
    Map<
      string,
      {
        docs: Array<{ id: string; data: Record<string, any> }>;
        fromCache: boolean;
      }
    >
  >(new Map());
  // Last successfully resolved alias store page for this scope. A failed alias
  // `getDocs` on a later burst must never wipe previously shown Delivery tickets
  // back to direct-only rows — fall back to this last-good list instead. Reset
  // only on an authorisation scope change.
  const lastGoodAliasedDocsRef = useRef<
    Array<{ id: string; data: Record<string, any> }>
  >([]);
  const pageScopeRef = useRef<string | null>(null);
  // Latch: a fully server-sourced merged global board has been displayed in
  // the current scope. Deliberately separate from `verifiedScope` /
  // `streamHydrated`, which are withdrawn when a later cache-sourced merge
  // arrives — this latch is what still protects those fresh rows from being
  // replaced by cached rows. Reset only on an authorisation-scope change.
  const globalServerFreshRef = useRef<boolean>(false);
  /** Has the SCOPED path already displayed a server-fresh page for this scope? */
  const scopedServerFreshRef = useRef<boolean>(false);

  // Resubscribe + refetch. Declared before bumpOrder so a stale-precondition
  // (409) failure can force the board to catch up with the terminal that won.
  const queryClient = useQueryClient();
  const refresh = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["orders"] });
    if (regional) void refetchOrders();
    else setListenerEpoch((epoch) => epoch + 1);
  }, [queryClient, regional, refetchOrders]);

  // Surface the live-stream error when present, else the one-shot query error.
  const streamError = regional
    ? (ordersError ?? null)
    : (liveError ?? ordersError ?? null);

  // Recall stack (each entry active for 60 seconds, max 5 deep): rapid
  // successive bumps used to overwrite a single recall slot, stranding the
  // earlier bump with no undo. Expired entries are pruned on read.
  const [recallStack, setRecallStack] = useState<RecalledOrderHistory[]>([]);

  const pruneRecallStack = (
    stack: RecalledOrderHistory[],
  ): RecalledOrderHistory[] => {
    const now = Date.now();
    const fresh = stack.filter((e) => now - e.timestamp < 60000);
    return fresh.slice(-5);
  };

  /**
   * Recall entries belonging to the CURRENT authorisation scope only.
   *
   * The render fence is the security boundary: an effect-only clear would let
   * the first render of a new scope paint the old operator's Recall button.
   * An untagged entry is foreign by definition and never surfaces.
   */
  const scopedRecallStack = pruneRecallStack(recallStack).filter(
    (entry) => entry.scopeKey === authScopeKey,
  );
  const liveRecallStack = scopedRecallStack;
  const recallHistory =
    liveRecallStack.length > 0
      ? liveRecallStack[liveRecallStack.length - 1]
      : null;

  // Audio deduplication: store order IDs that have already chimed
  const seenOrderIdsRef = useRef<Set<string>>(new Set());
  /** Pending ids from the PREVIOUS tick: detects a recall (a return to pending). */
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const initialLoadDoneRef = useRef<boolean>(false);

  // Non-audio arrival signal (A11Y-14): ids that arrived since the previous
  // snapshot. The chime is best-effort; the page renders these as a visible
  // banner plus a polite live region so a muted/blocked speaker is never the
  // difference between seeing and missing a ticket. Only a capped tail is
  // retained (the full burst size is kept as `total`) so an ignored banner on
  // a long-lived tab cannot grow one aria-live string without bound.
  const [newOrderAlert, setNewOrderAlert] =
    useState<KdsNewOrderAlertState | null>(null);
  // Scope the alert was raised under. A bare `KdsNewOrderAlertState` carries no
  // owner, so the tag is kept beside it rather than widening the exported type.
  const [newOrderAlertScope, setNewOrderAlertScope] = useState<string | null>(
    null,
  );
  const dismissNewOrderAlert = useCallback(() => {
    setNewOrderAlert(null);
    setNewOrderAlertScope(null);
  }, []);

  /** Arrival banner, render-fenced to the current auth scope. */
  const scopedNewOrderAlert =
    newOrderAlertScope === authScopeKey ? newOrderAlert : null;

  // Online / offline listeners + outbox drain. Queued bumps replay in
  // order when connectivity returns; entries that still fail stay queued.
  // drainingRef keeps the drain single-flight across awaits. The effect now
  // depends on the stable `mutateAsync` FUNCTION plus scope/connectivity, not
  // on the mutation object (which react-query recreates every render).
  const drainingRef = useRef<boolean>(false);
  // Retry token: its VALUE is an effect dependency, so bumping it genuinely
  // re-runs the drain effect. (Previously the setter was destructured and the
  // value discarded, so the bump could never re-run anything.)
  const [drainRetry, setDrainRetry] = useState(0);
  // Last scope we told the operator about, so the unowned notice fires once.
  const unownedNoticeRef = useRef<string | null>(null);
  // Mounted for THIS hook instance. StrictMode's setup→cleanup→setup keeps this
  // true across the synthetic cycle; a real unmount sets it false for good.
  const mountedRef = useRef<boolean>(true);
  // A drain trigger arrived while an old flight was still awaiting. The
  // finalizer consumes it exactly once.
  const rerunRequestedRef = useRef<boolean>(false);
  // Rows the server accepted (or rejected as stale) whose local retirement
  // write failed. They may still be on disk; replaying them would repeat the
  // action, so they are never auto-replayed again in this app session.
  // (Module-level set shared across page remounts; see kdsQuarantinedBumps.)

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // The mutation FUNCTION, not the fresh `{ mutateAsync }` object: React Query
  // returns a new mutation object every render, so depending on the object made
  // this effect clean up (and cancel its own drain) on every re-render.
  const mutateAsyncFn =
    updateOrderStatus && typeof updateOrderStatus.mutateAsync === "function"
      ? updateOrderStatus.mutateAsync
      : null;

  /**
   * Remove exactly ONE entry that was just acknowledged, by re-reading storage.
   *
   * Never writes a batch snapshot: a concurrent enqueue or a newer replacement
   * of the same orderId must survive. Identity is the full tuple, so an old ack
   * cannot delete a newer same-order row.
   */
  const retireAcknowledgedUnlocked = (
    acked: PendingKdsBump,
    options: { exactOnly?: boolean } = {},
  ): boolean => {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(PENDING_BUMPS_KEY);
    } catch {
      return false;
    }
    if (!raw) return true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return false;
    }
    if (!Array.isArray(parsed)) return false;
    // Full-tuple identity; see selectKdsRetirementIndex for why the refresh
    // fallback is ack-only and never touches a quarantined row.
    const index = selectKdsRetirementIndex(parsed, acked, {
      ...options,
      quarantined: kdsQuarantinedBumps,
    });
    if (index < 0) return true;
    const next = [...parsed.slice(0, index), ...parsed.slice(index + 1)];
    return writePendingKdsBumps(next);
  };

  /**
   * Cross-tab SAFE retirement: the enqueue path already serialises its
   * read-modify-write under the Web Locks mutex, but retirement did not — tab A
   * could retire an acknowledged row from a stale read while tab B enqueued a
   * new bump, and A's write-back silently dropped B's queued tap (both operators
   * were told "queued"). The whole read-modify-write now runs inside the same
   * lock.
   */
  const retireAcknowledged = (
    acked: PendingKdsBump,
    options: { exactOnly?: boolean } = {},
  ): Promise<boolean> =>
    withKdsOutboxLock(() => retireAcknowledgedUnlocked(acked, options));

  useEffect(() => {
    if (!isOnline) return;
    if (drainingRef.current) {
      // A trigger (new scope / reconnect) arrived while an old flight still
      // awaits. Record it; the finalizer will start exactly ONE follow-up.
      // Ignored after unmount, so no retry is queued for a dead instance.
      if (mountedRef.current) rerunRequestedRef.current = true;
      return;
    }

    // Admission mirrors the one-shot seed effect: a signed-in operator AND
    // either a resolved branch scope or a genuinely global role. Without this,
    // an anonymous or no-access session whose key matches a forged persisted
    // row would drain it. Checked BEFORE any storage read/write.
    if (!scopeUserId) return;
    if (regional && (!regionalFeedVerified || scopeBranchIds.length === 0))
      return;
    if (scopeBranchIds.length === 0 && !isGlobalRole(scopeRole ?? undefined))
      return;

    // The operator this drain runs for. Anything else in the queue is foreign.
    const drainScope = authScopeKey;

    // Fail closed, never guess: only rows stamped with THIS scope are replayed.
    // Unscoped (legacy) and foreign rows are retained untouched. Rows already
    // quarantined this session (server applied, local cleanup failed) stay on
    // disk but are never sent again automatically; first retry ONLY the local
    // retirement so recovered storage can clear them without a server call.
    let cancelled = false;
    void (async () => {
    // TTL prune runs INSIDE the cross-tab outbox lock and re-reads storage
    // there: writing back a pre-lock snapshot would overwrite a concurrent
    // tab's locked enqueue/retirement (losing a bump already toasted queued).
    const pruned = await withKdsOutboxLock(() => {
      let raw: string | null = null;
      try {
        raw = window.localStorage.getItem(PENDING_BUMPS_KEY);
      } catch {
        raw = null;
      }
      const { fresh: liveRows, stale: expiredRows } = readPendingKdsBumps(raw);
      return {
        fresh: liveRows,
        stale: expiredRows,
        persisted:
          expiredRows.length === 0 ? true : writePendingKdsBumps(liveRows),
      };
    });
    if (cancelled) return;
    const fresh = pruned.fresh;
    const stale = pruned.stale;
    if (stale.length > 0) {
      // Only the expired rows are removed — every still-fresh row is written
      // back untouched. Only claim discarded when the write actually persisted.
      if (pruned.persisted) {
        // The expired rows left storage; drop any quarantine keys they held so
        // an aged-out row cannot leak a stale set entry for the session.
        for (const row of stale)
          kdsQuarantinedBumps.delete(pendingKdsBumpKey(row));
        toast.error(`${stale.length} offline bump(s) expired - discarded`, {
          description: `Queued bumps older than ${Math.round(KDS_BUMP_TTL_MS / 60000)} minutes are never replayed. Re-bump the order if it still needs to move.`,
        });
      } else {
        toast.error(
          `${stale.length} offline bump(s) expired — could not be cleared`,
          {
            description:
              "Device storage is unavailable, so the expired rows remain on disk; they will still not be replayed.",
          },
        );
      }
    }

    const ownedRows = fresh.filter((item) => item.scopeKey === drainScope);
    const { rows: replayRows } = await retryQuarantinedKdsRetirement(
      ownedRows,
      kdsQuarantinedBumps,
      // Exact identity ONLY: a quarantine retry must never delete a DIFFERENT
      // queued row (a newer replacement of the same order/target) while the row
      // it was clearing cannot be found.
      (row) => retireAcknowledged(row, { exactOnly: true }),
    );
    const eligible = selectKdsReplayEligible(replayRows, kdsQuarantinedBumps);
    const unowned = fresh.filter((item) => item.scopeKey !== drainScope);

    // The unowned notice must fire whether or not anything is eligible — a
    // mixed queue (owned + legacy) still leaves an unreplayable row behind.
    // Once per drain scope via the ref, so re-renders cannot spam it.
    if (unowned.length > 0 && unownedNoticeRef.current !== drainScope) {
      unownedNoticeRef.current = drainScope;
      toast.error(
        `${unowned.length} queued bump(s) are outside this session's scope`,
        {
          description:
            "They are kept, not replayed, because this session cannot prove they belong to its current account and outlet authorisation scope.",
        },
      );
    }

    if (eligible.length === 0) return;

    drainingRef.current = true;
    // Capture the function: React Query returns a new mutation object every
    // render, and the replay below must not chase it mid-flight.
    const replayMutate = mutateAsyncFn;
    if (!replayMutate) {
      drainingRef.current = false;
      return;
    }
    const outcome = await replayPendingKdsBumps({
        eligible,
        mutate: (item) =>
          replayMutate({
            orderId: item.orderId,
            status: item.targetStatus,
            ...(item.expectedStatus
              ? { expectedStatus: item.expectedStatus }
              : {}),
          }),
        retire: async (item) => {
          const retired = await retireAcknowledged(item);
          // Server already accepted (or another till already moved) this row;
          // if the local cleanup write failed it may still be on disk. Never
          // auto-replay it again this session - that could duplicate the bump.
          if (retired === false) {
            kdsQuarantinedBumps.add(pendingKdsBumpKey(item));
          }
          return retired;
        },
        // Re-checked before EVERY I/O: a scope change or unmount mid-drain
        // must stop new requests (already-issued ones cannot be retracted).
        // The ack path inside `retireAcknowledged` re-reads storage, so an
        // ack still retires its OWN row even after the scope moved.
        isCurrent: () =>
          !cancelled && latestAuthScopeKeyRef.current === drainScope,
      });
      // Feedback is gated on MOUNTED + SAME OWNER, not on `cancelled`. A flight
      // that already acknowledged rows must still report its count even when
      // its effect was superseded by an equivalent same-scope re-render; but
      // nothing is reported under another scope (N2b) or after unmount (N5).
      const stillOurs =
        mountedRef.current && latestAuthScopeKeyRef.current === drainScope;
      if (stillOurs && outcome.acked > 0) {
        toast.success("Queued bumps applied", {
          description: `${outcome.acked} offline bump(s) synced.`,
        });
      }
      const described = describeDrainOutcome(outcome);
      if (stillOurs && described.staleNotice) {
        // The order DID change — another terminal got there first. Say so and
        // catch up with the winning state instead of re-409ing the dropped row.
        toast.error(described.staleNotice.title, {
          description: described.staleNotice.description,
        });
        refresh();
      }
      if (stillOurs && described.permanentNotice) {
        // One honest notice instead of ~120 refused replays and duplicate toasts
        // over the outbox TTL.
        toast.error(described.permanentNotice.title, {
          description: described.permanentNotice.description,
        });
      }
      if (stillOurs && described.failedWarning) {
        toast.warning(described.failedWarning.title, {
          description: described.failedWarning.description,
        });
        // The effect deps never change on their own, so without this the
        // leftovers would sit queued in silence until the next reconnect.
        window.setTimeout(() => {
          if (
            mountedRef.current &&
            latestAuthScopeKeyRef.current === drainScope
          ) {
            setDrainRetry((n) => n + 1);
          }
        }, KDS_DRAIN_RETRY_DELAY_MS);
      }
      if (stillOurs && described.persistenceWarning) {
        toast.warning(described.persistenceWarning.title, {
          description: described.persistenceWarning.description,
        });
      }
      // A quarantined row is cleaned up locally on the next drain; schedule one
      // when this pass had no other failure to retry, so the cleanup does not
      // wait for a reconnect or TTL expiry.
      if (
        stillOurs &&
        !described.retry &&
        ((outcome.persistenceFailed ?? 0) > 0 ||
          (outcome.staleRetirementFailed ?? 0) > 0)
      ) {
        window.setTimeout(() => {
          if (
            mountedRef.current &&
            latestAuthScopeKeyRef.current === drainScope
          ) {
            setDrainRetry((n) => n + 1);
          }
        }, KDS_DRAIN_RETRY_DELAY_MS);
      }
    })().catch((err: any) => {
      logger.warn("kds.bump_drain_lock_failed", { message: err?.message });
    }).finally(() => {
      drainingRef.current = false;
      // The OLD effect's cleanup already set `cancelled`, so `!cancelled` here
      // was never satisfiable after a scope change — that is why OB5 stranded.
      // Correct predicate: run ONE follow-up when a trigger was deferred while
      // this flight awaited, or the current scope differs from the one drained.
      // Never on unmount (no setState/retry/toast after teardown).
      const scopeMoved = latestAuthScopeKeyRef.current !== drainScope;
      const wantsFollowUp = rerunRequestedRef.current || scopeMoved;
      if (!mountedRef.current || !wantsFollowUp) return;
      rerunRequestedRef.current = false;
      setDrainRetry((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [
    isOnline,
    mutateAsyncFn,
    authScopeKey,
    drainRetry,
    scopeUserId,
    scopeBranchIds,
    scopeRole,
    regional,
    regionalFeedVerified,
  ]);

  // Seed the makeline from the one-shot query only until the live stream
  // delivers its first snapshot (never clobber the stream afterward).
  //
  // Ownership rule: adoption requires the cache-derived descriptor to name the
  // CURRENT authorisation scope. The previous version compared a scope stamp
  // this hook had just written itself, which proved nothing about the rows — a
  // lagging A result was adopted under B.
  useEffect(() => {
    if (regional) return; // Never retain a regional last-good copy outside the authoritative feed.
    if (!scopeUserId) return;
    if (scopeBranchIds.length === 0 && !isGlobalRole(scopeRole ?? undefined))
      return;
    if (streamHydratedRef.current) return;
    if (orders.length === 0) return;
    if (!oneShotOwnedByScope) return;
    // A cached one-shot older than the seed freshness window is not shown as
    // current work. It still never verifies the board or arms audio on its own
    // (see `dataVerified` / `dataReady`); its `dataUpdatedAt` is surfaced via
    // `lastRefreshAt` below so the age chip reports the read's real age.
    if (
      dataUpdatedAt <= 0 ||
      Date.now() - dataUpdatedAt > KDS_SEED_CACHE_MAX_AGE_MS
    )
      return;
    setLiveOrders(orders);
    setLiveOrdersScope(authScopeKey);
  }, [
    orders,
    scopeUserId,
    scopeBranchIds,
    scopeRole,
    authScopeKey,
    oneShotOwnedByScope,
    dataUpdatedAt,
    regional,
  ]);

  // RENDER-TIME FENCE. An identity switch can render once before the effect
  // above runs, so the reset alone is too late: every derived value is gated on
  // the dataset/verification actually belonging to the CURRENT scope.
  const datasetOwnedByScope = liveOrdersScope === authScopeKey;
  const verifiedForScope =
    datasetOwnedByScope && verifiedScope === authScopeKey;
  const displayedOrders = regional
    ? regionalFeedVerified
      ? orders
      : []
    : datasetOwnedByScope
      ? liveOrders
      : [];
  // Does the dataset on screen actually belong to the CURRENT scope? Between a
  // scope switch and the new scope's first delivery the fence renders an EMPTY
  // frame; priming the chime dedupe on that frame made every pre-existing
  // ticket in the next snapshot look like an arrival (re-chime + alarm). Wait
  // for data stamped with this scope - including on a fresh mount with a
  // cached/settled empty one-shot query - then prime that first owned snapshot
  // silently and arm the repeat loop without an immediate cue.
  const datasetOwnedForAudio = regional
    ? regionalFeedVerified
    : datasetOwnedByScope;

  // Filter KDS active orders for current branch. Fail-closed: an order
  // without a branchId is unroutable (normalizeOrderDoc already resolves
  // branchId via the store↔branch registry), so it must not render on
  // every branch's makeline.
  //
  // Memoised (review finding 2): these arrays are effect dependencies of the
  // audio-sync effect below. A fresh array identity every render re-ran that
  // effect on every render, so mute→unmute recovery accidentally depended on
  // render churn instead of the mute state itself.
  /**
   * The DISPLAY filter must use the same CLAMPED scope the read uses.
   *
   * `scopeBranchIds` is what the Firestore query actually reads: a persisted
   * selection outside the caller's assignment (a role or branch change on the
   * same terminal) is clamped back to the assignment. The board filter compared
   * rows to the RAW selection, so the clamped read delivered tickets and the
   * filter then dropped every one of them: a silent empty kitchen that still
   * claimed "Makeline Live", with the pending count/alarm empty and no outlet
   * picker available (single-outlet terminals hide it) to correct the state.
   */
  const effectiveSelectedBranchId = useMemo(() => {
    const raw = typeof selectedBranchId === "string" ? selectedBranchId.trim() : "";
    if (!raw || raw === "all") return "";
    return scopeBranchIds.includes(raw) ? raw : "";
  }, [selectedBranchId, scopeBranchIds]);

  const activeOrders = useMemo(
    () =>
      displayedOrders.filter((o) => {
        // Keep every counter ticket visible, including a UPI walk-in whose
        // payment has not settled: this is unchanged from cash-pending
        // visibility. The backend refuses ORDER_NOT_PAID at bump/dispatch when
        // that UPI tender is still pending.
        if (
          orderPaymentChannel(o) === "unpaid" &&
          o.customerId !== WALK_IN_CUSTOMER_ID
        )
          return false;
        // 'all' is the app-wide selection, not a branch id: treat it like no
        // selection (mirrors useOrders / resolveScopedBranchIds), otherwise
        // every order's branchId fails the comparison and the board empties.
        if (
          effectiveSelectedBranchId &&
          o.branchId !== effectiveSelectedBranchId
        ) {
          return false;
        }
        const status = o.status as string;
        return (
          status === "pending" ||
          status === "placed" ||
          status === "preparing" ||
          status === "accepted" ||
          status === "ready" ||
          status === "ready_for_pickup"
        );
      }),
    [displayedOrders, selectedBranchId, effectiveSelectedBranchId],
  );

  // `accepted` is the server's alias for a confirmed, just-placed order (the
  // same alias OrderStatusStepper documents): the kitchen has NOT started prep
  // yet. It is a NEW ticket, so it belongs in the pending/audible set and must
  // offer "Accept KOT (Start Prep)" -> preparing. Folding it into preparing
  // skipped that step, silenced the arrival chime for every paid online order
  // the server writes as CONFIRMED, and let the card jump straight to ready.
  const pendingOrders = useMemo(
    () =>
      activeOrders.filter(
        (o) =>
          o.status === "pending" ||
          (o.status as string) === "placed" ||
          o.status === "accepted",
      ),
    [activeOrders],
  );
  const preparingOrders = useMemo(
    () => activeOrders.filter((o) => o.status === "preparing"),
    [activeOrders],
  );
  const readyOrders = useMemo(
    () =>
      activeOrders.filter(
        (o) =>
          o.status === "ready" || (o.status as string) === "ready_for_pickup",
      ),
    [activeOrders],
  );

  /**
   * The pending tickets the alarm may sound for. DEV demo seeds
   * (`isDemoSeed`, Runbook §8) render on the board but must never chime or
   * arm the repeating alarm — a fixture is not a kitchen ticket.
   */
  const audiblePendingOrders = useMemo(
    () => pendingOrders.filter((o) => !o.isDemoSeed),
    [pendingOrders],
  );

  useEffect(() => {
    resetKDSAlarmState();
    return () => resetKDSAlarmState();
  }, [authScopeKey]);

  // Audio chime alarm triggering on new pending orders
  useEffect(() => {
    // Arm the dedupe set only once the makeline has actually delivered data.
    // Priming on the very first render (query still in flight, stream not yet
    // hydrated) recorded an EMPTY set, so every pre-existing ticket then
    // counted as "new" and a plain page refresh chime-blasted — and started
    // the 10s repeating alarm in — a kitchen that had done nothing wrong.
    // `streamHydrated` flips only on a live server snapshot (including empty).
    // A settled one-shot query NEVER arms audio: cached tickets may already be
    // bumped elsewhere and must not start the repeating alarm.
    if (!scopeUserId) return;
    const dataReady = regional
      ? regionalFeedVerified
      : streamHydrated;
    if (!dataReady) return;

    // Demo seeds never sound: arrival detection and the alarm both run on the
    // audible (non-fixture) pending list.
    if (!initialLoadDoneRef.current) {
      // Never prime on the fenced EMPTY frame rendered between a scope switch
      // and the new scope's first owned dataset: priming {} there made every
      // pre-existing ticket in the next snapshot look like an arrival and
      // re-armed the alarm. Wait for data that actually belongs to this scope.
      if (!datasetOwnedForAudio) return;
      // Prime the set of known orders on initial load so page refresh doesn't blast chime
      audiblePendingOrders.forEach((o) => seenOrderIdsRef.current.add(o.id));
      pendingIdsRef.current = new Set(audiblePendingOrders.map((o) => o.id));
      initialLoadDoneRef.current = true;
      // Arm the repeating loop for these pre-existing pending tickets without
      // an immediate arrival cue (the kitchen did not just receive them).
      syncKDSAlarmState(audiblePendingOrders.length, { silent: true });
      return;
    }

    // Check for genuinely new orders (the seen-set still tracks them) AND for
    // tickets that RETURNED to pending (a recall): the seen-set keeps a recalled
    // id forever, so without this the kitchen was never told again - and the
    // acknowledge latch (released only when the count RISES) could keep the
    // board silent indefinitely with a recalled ticket sitting on it.
    let hasNewOrder = false;
    const arrivedIds: string[] = [];
    const returnedIds = selectReturnedPendingIds(
      audiblePendingOrders.map((o) => o.id),
      pendingIdsRef.current,
      seenOrderIdsRef.current,
    );
    pendingIdsRef.current = new Set(audiblePendingOrders.map((o) => o.id));
    if (returnedIds.length > 0) {
      arrivedIds.push(...returnedIds);
      hasNewOrder = true;
    }
    audiblePendingOrders.forEach((o) => {
      if (!seenOrderIdsRef.current.has(o.id)) {
        seenOrderIdsRef.current.add(o.id);
        arrivedIds.push(o.id);
        hasNewOrder = true;
      }
    });

    if (hasNewOrder) {
      // Arrival order for the banner: activeOrders is newest-first, so reverse
      // before trimming to keep the MOST RECENT ids when the cap applies.
      setNewOrderAlert({
        ids: capNewOrderIds([...arrivedIds].reverse()),
        total: arrivedIds.length,
      });
      // Tag with the scope that OBSERVED this arrival (this render's key), never
      // the live ref — stamping old data with a newer scope is exactly the
      // misattribution the fence exists to prevent.
      setNewOrderAlertScope(authScopeKey);
    }

    // Exactly one immediate cue for the arrival, without double-firing with
    // the repeating alarm or the acknowledge latch (candidate behaviour).
    playKDSArrivalCue(hasNewOrder, audiblePendingOrders.length);

    // Sync repeating alarm for unacknowledged orders
    syncKDSAlarmState(audiblePendingOrders.length);

    // Cap the chime dedupe set — bounded (no slow leak), and ACTIVE tickets
    // are never evicted (H3): the blind FIFO delete re-alarmed long-pending
    // orders once their id scrolled out of the first 100 entries.
    //
    // There must be exactly ONE eviction path. A second, blind eviction above
    // this call silently deleted still-pending ids before this pending-aware
    // helper could protect them; once the set passed its cap the next snapshot
    // treated an old ticket as new and re-chimed it (reproduced at the 56th
    // production-sized batch).
    pruneKdsSeenOrderIds(
      seenOrderIdsRef.current,
      audiblePendingOrders.map((o) => o.id),
    );
  }, [
    audiblePendingOrders,
    authScopeKey,
    scopeUserId,
    regional,
    regionalFeedVerified,
    datasetOwnedForAudio,
    isLoading,
    streamHydrated,
  ]);

  // Clean up timer on recall-stack expiration (60s) + 1s tick while any
  // recall is live: canRecall is computed during render, so without a
  // ticking clock the Recall button stayed visible past expiry until some
  // unrelated render happened.
  const [, setRecallTick] = useState(0);
  useEffect(() => {
    if (liveRecallStack.length === 0) return;

    const oldestExpiryMs = 60000 - (Date.now() - liveRecallStack[0].timestamp);
    const timer = setTimeout(
      () => {
        setRecallStack((curr) => pruneRecallStack(curr));
      },
      Math.max(0, oldestExpiryMs),
    );
    const ticker = setInterval(() => setRecallTick((t) => t + 1), 1000);

    return () => {
      clearTimeout(timer);
      clearInterval(ticker);
    };
    // Dep on state identity (stable between sets), NOT the derived pruned
    // array (new identity every render would churn the timers).
  }, [recallStack]);

  // In-flight bump guard (drives button disabled state on cards).
  const [bumpingIds, setBumpingIds] = useState<Record<string, boolean>>({});
  // Synchronous ref guard: setState commits async, so two rapid taps before
  // re-render both passed the bumpingIds check and double-bumped (each bump
  // now pushes its own recall entry, so both stay undoable).
  const bumpingRef = useRef<Set<string>>(new Set());
  // Confirmed bumps awaiting their Firestore status echo (with fallback timers).
  const bumpEchoRef = useRef<
    Map<
      string,
      { preStatus: OrderStatus | undefined; timer: ReturnType<typeof setTimeout> }
    >
  >(new Map());

  const releaseBumpEchoLock = (orderId: string): void => {
    const entry = bumpEchoRef.current.get(orderId);
    if (entry) {
      bumpEchoRef.current.delete(orderId);
      clearTimeout(entry.timer);
    }
    bumpingRef.current.delete(orderId);
    setBumpingIds((prev) => {
      if (!prev[orderId]) return prev;
      const next = { ...prev };
      delete next[orderId];
      return next;
    });
  };

  // Unlock an echo-held card once its status moves off the pre-bump value.
  useEffect(() => {
    for (const [orderId, entry] of Array.from(bumpEchoRef.current.entries())) {
      const current = displayedOrders.find((o) => o.id === orderId);
      if (!current || current.status !== entry.preStatus) {
        releaseBumpEchoLock(orderId);
      }
    }
  }, [displayedOrders]);

  // Clear every echo timer/lock on scope change or unmount so none can outlive it.
  useEffect(() => {
    return () => {
      for (const entry of bumpEchoRef.current.values()) clearTimeout(entry.timer);
      bumpEchoRef.current.clear();
      bumpingRef.current.clear();
      setBumpingIds({});
    };
  }, [authScopeKey]);

  // Offline bump outbox: a bump that fails for connectivity reasons is
  // queued in localStorage (shape-validated + TTL-filtered on read by
  // readPendingKdsBumps above) and replayed when the browser comes back
  // online — the operator no longer has to remember to re-bump after an
  // airplane-mode tap.

  // Bump Bar Action: recall history is recorded ONLY after the mutation
  // succeeds. The old code set it before awaiting — an offline bump looked
  // accepted (card gone + Recall offered) while Firestore never changed.
  const bumpOrder = useCallback(
    async (orderId: string, targetStatus: OrderStatus) => {
      // `authScopeKey` is this CALLBACK RENDER's scope. Reading the ref here
      // instead made the "before I/O" check a tautology: a handler captured in
      // scope A would stamp itself with the already-committed B and admit work.
      const callScope = authScopeKey;
      // Stale callback from a superseded scope: no lookup, no ref, no I/O, no
      // state. A no-op, leaving the current scope's state untouched.
      if (latestAuthScopeKeyRef.current !== callScope) return;
      const order = activeOrders.find((o) => o.id === orderId);
      if (!order) return;
      if (bumpingRef.current.has(orderId)) return;
      bumpingRef.current.add(orderId);
      setBumpingIds((prev) => ({ ...prev, [orderId]: true }));
      // Precondition: the status THIS card is showing. The client sends
      // expectedStatus as containment; transaction-side lost-update
      // enforcement is owned by the backend lane.
      const currentStatus = displayedOrders.find(
        (o) => o.id === orderId,
      )?.status;
      let confirmedHttpBump = false;
      try {
        if (
          updateOrderStatus &&
          typeof updateOrderStatus.mutateAsync === "function"
        ) {
          await updateOrderStatus.mutateAsync({
            orderId,
            status: targetStatus,
            ...(currentStatus ? { expectedStatus: currentStatus } : {}),
          });
          confirmedHttpBump = true;
        }
        const targetOrder = displayedOrders.find((o) => o.id === orderId);
        // A late success from an abandoned scope must not publish a recall
        // entry into the newly mounted scope. The request itself was already
        // issued and cannot be un-sent; only this UI record is withheld.
        if (
          targetOrder &&
          latestAuthScopeKeyRef.current === callScope &&
          !isTerminalBumpTarget(targetStatus)
        ) {
          const entry: RecalledOrderHistory = {
            order: { ...targetOrder },
            previousStatus: targetOrder.status,
            bumpedStatus: targetStatus,
            timestamp: Date.now(),
            scopeKey: callScope,
          };
          setRecallStack((curr) =>
            [...pruneRecallStack(curr), entry].slice(-5),
          );
        }
      } catch (err: any) {
        // Everything below is operator feedback/queueing for THIS scope only.
        if (latestAuthScopeKeyRef.current !== callScope) return;
        const offline =
          classifyBumpFailure(
            err,
            typeof navigator === "undefined" || navigator.onLine !== false,
          ) === "unknown";
        if (offline) {
          // Serialised across same-origin documents (two tabs, or a WebView
          // plus a browser tab): each used to read the whole array and write
          // its own copy back, silently dropping the other tab's queued tap.
          void withKdsOutboxLock(() => {
          let raw: string | null = null;
          try {
            raw = window.localStorage.getItem(PENDING_BUMPS_KEY);
          } catch {
            raw = null;
          }
          const { fresh } = readPendingKdsBumps(raw);
          // Dedup only against a row THIS scope owns. A foreign or unscoped row
          // for the same order must never block this operator's legitimate
          // enqueue (and must not be overwritten either). A quarantined row
          // (server already applied, local cleanup failed) must not make a
          // same-intent tap look like a fresh queue entry.
          const { liveOwned, alreadyApplied } = classifyOfflineBumpOwnership(
            fresh,
            { orderId, targetStatus, scopeKey: callScope },
            kdsQuarantinedBumps,
          );
          const sameTargetLive = liveOwned.some(
            (q) => q.targetStatus === targetStatus,
          );
          if (alreadyApplied) {
            logger.warn("kds.bump_already_applied_storage_pending", {
              orderId,
            });
            toast.warning(
              "Bump already queued - device storage cleanup pending",
              {
                description:
                  "A queued copy of this bump is still on this device because storage could not clear it. Free device storage, then tap again or reconnect to retry cleanup. No duplicate bump was queued.",
              },
            );
            // The retire-only retry runs on every drain trigger; ask for one
            // now so recovered storage can clear the quarantined row.
            setDrainRetry((n) => n + 1);
            return;
          }
          if (sameTargetLive) {
            // Refresh the existing same-target row instead of adding a
            // duplicate: a repeated tap near the TTL must extend it, and a
            // status change within the same column must update the
            // lost-update precondition the replay will send.
            const index = fresh.findIndex(
              (bump) =>
                bump.orderId === orderId &&
                bump.scopeKey === callScope &&
                bump.targetStatus === targetStatus &&
                !isKdsBumpQuarantined(bump, kdsQuarantinedBumps),
            );
            if (index >= 0) {
              fresh[index] = {
                ...fresh[index],
                queuedAt: Date.now(),
                ...(currentStatus ? { expectedStatus: currentStatus } : {}),
              };
            }
          } else {
            fresh.push({
              orderId,
              targetStatus,
              queuedAt: Date.now(),
              ...(currentStatus ? { expectedStatus: currentStatus } : {}),
              // Producer scope, captured at tap time - never the live ref.
              scopeKey: callScope,
            });
          }
          if (!writePendingKdsBumps(fresh)) {
            // Storage is full/blocked: the bump was NOT persisted, so never
            // tell the operator it is queued or arm a drain for a row that
            // does not exist. The bumping guard is released in `finally`.
            logger.warn("kds.bump_queue_failed", { orderId });
            toast.error("Offline - bump not queued", {
              description:
                "This device could not save the bump (storage unavailable or full). Retry when you are back online.",
            });
            return;
          }
          logger.warn("kds.bump_queued_offline", { orderId });
          // Enqueueing changes no drain dependency, so without this the queued
          // bump waited for an `online` event that may never fire (Wi-Fi up,
          // router down) and was TTL-expired after 10 minutes.
          setDrainRetry((n) => n + 1);
          toast.error("Offline - bump queued", {
            description:
              "It will apply automatically when you are back online.",
          });
          }).catch((lockErr: any) => {
            // The lock itself failed: nothing durable was written, so never
            // claim the bump is queued.
            logger.warn("kds.bump_queue_lock_failed", { orderId, message: lockErr?.message });
            toast.error("Offline - bump not queued", {
              description:
                "This device could not save the bump. Retry when you are back online.",
            });
          });
        } else if (isStaleOrderConflict(err)) {
          // F11: the order DID change — another terminal got there first. Do
          // not claim "unchanged"; reload so the card shows the winning state.
          logger.warn("kds.bump_conflict", { orderId, message: err?.message });
          toast.error(
            "Another terminal already moved this order — refreshing",
            {
              description:
                "Your tap was not applied. The board is loading the latest status.",
            },
          );
          refresh();
        } else {
          logger.warn("kds.bump_failed", { orderId, message: err?.message });
          toast.error("Bump failed — order unchanged", {
            description: err?.message || "Check connection and retry.",
          });
        }
      } finally {
        // Confirmed HTTP bumps stay locked until displayedOrders moves off currentStatus
        // (or the 5s echo timeout fires), so rapid taps never POST a stale expectedStatus.
        const shownAfter = displayedOrders.find((o) => o.id === orderId);
        const awaitEcho =
          confirmedHttpBump &&
          latestAuthScopeKeyRef.current === callScope &&
          (!shownAfter ||
            currentStatus === undefined ||
            shownAfter.status === currentStatus);
        if (awaitEcho) {
          const existing = bumpEchoRef.current.get(orderId);
          if (existing) clearTimeout(existing.timer);
          bumpEchoRef.current.set(orderId, {
            preStatus: currentStatus,
            timer: setTimeout(
              () => releaseBumpEchoLock(orderId),
              KDS_BUMP_ECHO_TIMEOUT_MS,
            ),
          });
        } else {
          releaseBumpEchoLock(orderId);
        }
      }
    },
    [activeOrders, displayedOrders, updateOrderStatus, refresh, authScopeKey],
  );

  // Recall the most recent bump within 60s (stack depth 5 — rapid
  // successive bumps each stay undoable). Guarded: empty/expired stack or
  // a failed write returns false (never an unhandled throw). A popped entry
  // is consumed — a second recall undoes the bump before it.
  const recallLastOrder = useCallback(async () => {
    // Scope of THIS callback render, not the live ref — see bumpOrder.
    const callScope = authScopeKey;
    // A stale handler must be a pure no-op: returning false must not clear the
    // current scope's recall stack (`setRecallStack([])` here wiped a fresh
    // entry the new operator had legitimately earned).
    if (latestAuthScopeKeyRef.current !== callScope) return false;
    const live = pruneRecallStack(recallStack).filter(
      (e) => e.scopeKey === callScope,
    );
    if (live.length === 0) {
      setRecallStack([]);
      return false;
    }
    const head = live[live.length - 1];

    try {
      const { order, previousStatus } = head;
      // Precondition: the status THIS bump produced. If another terminal has
      // advanced the order since, that status no longer matches and the server
      // refuses the recall (stale 409) instead of rolling their work backwards.
      const currentStatus =
        head.bumpedStatus ??
        displayedOrders.find((o) => o.id === order.id)?.status;
      if (
        updateOrderStatus &&
        typeof updateOrderStatus.mutateAsync === "function"
      ) {
        await updateOrderStatus.mutateAsync({
          orderId: order.id,
          status: previousStatus,
          ...(currentStatus ? { expectedStatus: currentStatus } : {}),
        });
      }
      // A scope change while the request was in flight: drop the local pop so a
      // superseded scope's entry is not consumed from another operator's view.
      if (latestAuthScopeKeyRef.current !== callScope) return false;
      // Functional update: a bump that resolved while the recall was in flight
      // pushed its own entry, and writing back the pre-flight `live` array
      // silently dropped it.
      setRecallStack((prev) =>
        prev.length > 0 && prev[prev.length - 1]?.order?.id === order.id
          ? prev.slice(0, -1)
          : prev.filter((entry) => entry.order?.id !== order.id),
      );
      return true;
    } catch (err: any) {
      logger.warn("kds.recall_failed", { message: err?.message });
      if (latestAuthScopeKeyRef.current !== callScope) return false;
      if (isStaleOrderConflict(err)) {
        toast.error("Another terminal already moved this order — refreshing", {
          description:
            "Your recall was not applied. The board is loading the latest status.",
        });
        refresh();
      } else {
        toast.error("Recall failed — order unchanged", {
          description: err?.message || "Check connection and retry.",
        });
      }
      return false;
    }
  }, [recallStack, updateOrderStatus, displayedOrders, refresh, authScopeKey]);

  const canRecall = liveRecallStack.length > 0;

  // Realtime, backend-driven makeline. The one-shot read in useOrders cannot
  // keep the KDS current, and 15s getDocs polling left a frozen green "Live"
  // dot whenever Firestore stalled. This branch-scoped, RBAC-clamped
  // onSnapshot replaces the poll; every snapshot is truth. lastRefreshAt
  // tracks the last successful stream delivery — never a manual tap
  // (refresh() resubscribes to force a fresh snapshot) and NEVER the
  // background HTTP poll: a successful useOrders refetch proves the REST
  // read worked, not that the displayed makeline moved, so stamping it here
  // is exactly the frozen-board lie this field exists to prevent.
  // 0 = "no snapshot has ever arrived". Initialising to Date.now() made the
  // header claim "last good data 0s old" (and keeps counting) beside a
  // Connecting… badge before any data was received; a scope switch already resets
  // it to 0, so mount now matches that honest state.
  // (Pre-hydration only, an adopted fresh seed surfaces `dataUpdatedAt` in the
  // returned `lastRefreshAt` below; state itself is only stamped by snapshots.)
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(0);
  /** Last watchdog-forced refresh (throttles a dead feed to one per window). */
  const lastWatchdogAttemptRef = useRef<number>(0);

  // Snapshot-age watchdog: if the listener goes silent while the device
  // reports online (dead socket, throttled WebView), force a listener
  // refresh instead of painting stale tickets as live forever.
  useEffect(() => {
    if (!isOnline || !streamHydrated) return undefined;
    // Non-browser environments (node hook tests) have no window/document:
    // skip the watchdog wiring instead of crashing.
    if (typeof window === "undefined") return undefined;
    const checkAge = () => {
      const nowMs = Date.now();
      if (
        !shouldForceKdsRefresh(nowMs, lastRefreshAt, lastWatchdogAttemptRef.current)
      ) {
        return;
      }
      lastWatchdogAttemptRef.current = nowMs;
      // The SAME recovery the Retry button uses. A regional makeline reads
      // through `useOrders` and has no scoped listener to restart, so bumping
      // `listenerEpoch` was a no-op there - the silently stalled feed the
      // watchdog exists for was never resubscribed.
      refresh();
    };
    const timer = window.setInterval(checkAge, 15000);
    // Waking/foregrounding is exactly when a throttled listener went stale:
    // re-check immediately instead of waiting for the next interval tick.
    const doc = typeof document !== "undefined" ? document : null;
    const onVisible = () => {
      if (doc?.visibilityState === "visible") checkAge();
    };
    doc?.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", checkAge);
    return () => {
      window.clearInterval(timer);
      doc?.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", checkAge);
    };
  }, [isOnline, streamHydrated, lastRefreshAt, refresh]);

  // A7 #2 honesty: which feeds returned a FULL page. A capped feed means older
  // still-open tickets may sit outside the window — tracked per feed so a
  // complete primary page cannot mask a capped Delivery (placedAt) page.
  const [cappedFeeds, setCappedFeeds] = useState<Record<string, boolean>>({});
  // The Delivery alias merge failed: branch-scoped reads cannot see Delivery
  // docs (they store store.id), so the makeline may be missing those tickets.
  // Direct rows stay on screen; this flag stops the board reading as complete.
  const [aliasStoreDegraded, setAliasStoreDegraded] = useState<boolean>(false);

  useEffect(() => {
    // ANY authorisation change (uid, role, resolved branches, selection)
    // invalidates everything scoped: readiness, faults, retained pages, the
    // displayed dataset and its verification. A same-scope refresh must clear
    // none of these.
    if (pageScopeRef.current !== authScopeKey) {
      pageScopeRef.current = authScopeKey;
      globalPagesRef.current = new Map();
      lastGoodAliasedDocsRef.current = [];
      globalServerFreshRef.current = false;
      // Scoped freshness is per-SCOPE (not per resubscribe): a cache page from
      // a resubscribed generation must not overwrite a board a server-fresh
      // generation already displayed.
      scopedServerFreshRef.current = false;
      setHasVerifiedLiveData(false);
      setVerifiedScope(null);
      setStreamHydrated(false);
      streamHydratedRef.current = false;
      // The chime dedupe belongs to the OLD scope's ticket set: every ticket
      // in the new scope would otherwise look "already seen" (no cue for real
      // arrivals) or, when the new scope's tickets were never seen, every
      // pre-existing ticket would look new (re-chime + 10s alarm on a scope
      // switch). Reset both refs so the next snapshot primes instead of
      // alarming. The repeating loop itself is already reset for the new
      // scope by the dedicated resetKDSAlarmState effect on authScopeKey.
      seenOrderIdsRef.current = new Set();
      pendingIdsRef.current = new Set();
      initialLoadDoneRef.current = false;
      setLiveError(null);
      // Clear scope-owned recall/arrival state on a real scope change so a
      // return to the previous scope cannot resurrect the old entry. (The render
      // fences above already withhold it on the first frame; this is the
      // retention half, not the security boundary.)
      setRecallStack([]);
      setNewOrderAlert(null);
      setNewOrderAlertScope(null);
      setCappedFeeds({});
      // A degraded alias read belongs to the scope that failed it: the next
      // scope's first successful merge clears it, but it must not be inherited.
      setAliasStoreDegraded(false);
      // The age chip is a claim about THIS scope's feed. A timestamp earned by
      // the previous identity/outlet would otherwise keep counting up here and
      // read as fresh data for a scope that has not delivered a snapshot yet.
      // 0 means "no verified delivery yet" — KDSPage hides the chip until the
      // new scope's first snapshot (or verified regional read) supplies one.
      setLastRefreshAt(0);
      // Deliberately leave `liveOrders` AND `liveOrdersScope` alone. The owner
      // stamp still names the OLD scope, so the render fence withholds those
      // rows from the new identity instead of presenting them; new data (or a
      // provenance-verified one-shot adoption) re-stamps both. Publishing an
      // empty array here would instead emit an artificial empty frame that
      // resets the audio acknowledge latch.
    }

    // Regional useOrders already owns the registry, complete query chunks and
    // retirement fences. A second KDS subscription could expose another user's
    // cached global rows before rules reject it, then retain them on denial.
    if (regional) return;

    // Both early exits below still publish an honest, non-live state. They used
    // to return BEFORE the resets, so leaving a healthy scope for a scoped user
    // with no branches kept reporting "live" and carried any old error across.
    if (!scopeUserId) {
      setLiveOrders([]);
      setLiveOrdersScope(authScopeKey);
      setStreamHydrated(false);
      streamHydratedRef.current = false;
      setHasVerifiedLiveData(false);
      setVerifiedScope(null);
      setLiveError(null);
      return;
    }

    // Scoped roles with no assigned branches must never read the global
    // collection (mirrors useOrders' fail-closed read guard).
    if (scopeBranchIds.length === 0 && !isGlobalRole(scopeRole ?? undefined)) {
      setLiveOrders([]);
      setLiveOrdersScope(authScopeKey);
      setStreamHydrated(false);
      streamHydratedRef.current = false;
      setHasVerifiedLiveData(false);
      setVerifiedScope(null);
      setLiveError(null);
      return;
    }

    // Scoped chunked reads: a Firestore `in` accepts at most ten values, so a
    // scope past ten outlets fans out to one onSnapshot per <=10-branch chunk
    // (the shared chunkOrderBranchIds contract, mirroring useOrders). Chunk
    // snapshots merge into a single doc-id-keyed map, so every assigned outlet
    // stays live with no silent drop. A single chunk keeps the exact
    // single-listener behaviour; an empty scope keeps the global two-feed read
    // below; the regional path returned above and is untouched.
    const chunks = chunkOrderBranchIds(scopeBranchIds);

    // A7 #2: `orderBy(createdAt) + limit(100)` with no status predicate hid the
    // OLDEST still-open ticket as soon as a branch passed 100 docs in a day —
    // the newest page fills with finished work and the pending ticket drops out
    // of the snapshot (no chime, nobody re-notices it). The page is now large
    // enough for a full trading day, and a capped page is DISCLOSED on screen
    // (`windowTruncationNotice`) rather than left to look complete. The index
    // definitions for a status-filtered read are published on the fix-wave bus
    // (`c11-indexes`); see `@/utils/orderWindow` for why that is not this fix.
    const scopedConstraints = (chunk: string[]): QueryConstraint[] => [
      where("branchId", "in", chunk),
      orderBy("createdAt", "desc"),
      limit(OPEN_ORDER_PAGE_SIZE),
    ];
    const globalConstraints: QueryConstraint[] = [
      orderBy("createdAt", "desc"),
      limit(OPEN_ORDER_PAGE_SIZE),
    ];

    let alive = true;
    // Reconnect recovery: a Firestore error callback is terminal for its
    // generation, and a pre-hydration failure latches `liveError` forever. A
    // window `online` event bumps `reconnectNonce`, re-running this effect with
    // a fresh generation (`feedFailures` is per-run), new listeners and the
    // retained last-good board (scope-key check above skips board reset).
    const onWindowOnline = (): void => {
      if (
        typeof navigator !== "undefined" &&
        navigator.onLine === false
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastReconnectAtRef.current < KDS_RECONNECT_THROTTLE_MS) return;
      lastReconnectAtRef.current = now;
      setReconnectNonce((nonce) => nonce + 1);
    };
    const hasWindowListeners =
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function";
    if (hasWindowListeners) {
      window.addEventListener("online", onWindowOnline);
    }
    const removeWindowOnline = (): void => {
      if (hasWindowListeners) {
        window.removeEventListener("online", onWindowOnline);
      }
    };

    // H1 sweep fix: every merge into state checks in through the generation
    // gate — a slower earlier alias-fetch must never overwrite a newer
    // snapshot's makeline.
    const ingestionGate = createKdsIngestionGate();

    // A new listener generation starts with clean fault and readiness truth.
    // The previous generation's `liveError` is React state and outlives this
    // effect, so without this reset a manual retry stayed "Live Unavailable"
    // forever even after every new feed delivered. Last-good ORDER DATA is
    // deliberately untouched here: `liveOrders` keeps rendering, so a retry
    // never flashes an empty kitchen or erases verified history.
    setLiveError(null);

    // Scoped Delivery-schema feed: Delivery docs carry `store.id`, not
    // `branchId`, and may lack `createdAt`, so the primary scoped query never
    // sees them realtime — previously they merged only via the one-shot
    // alias fetch riding on a primary snapshot. When the captured role may
    // issue the store.id read and linked stores exist, a dedicated listener
    // (no orderBy → no composite index) makes them realtime; other roles
    // keep the exact single-feed behaviour (the alias helper still refuses
    // for them, and rules remain the authority).
    const scopedDeliveryStoreIds =
      scopeBranchIds.length > 0 && canReadAliasedStoreOrders(scopeRole)
        ? deliveryStoreIdsForBranches(scopeBranchIds).slice(0, 10)
        : [];
    const hasScopedDeliveryFeed = scopedDeliveryStoreIds.length > 0;
    let scopedDeliveryPage: Array<{ id: string; data: Record<string, any> }> =
      [];
    let scopedDeliveryFromCache = false;
    let lastScopedPrimaryDocs: Array<{
      id: string;
      data: Record<string, any>;
    }> | null = null;
    let lastScopedPrimaryFromCache = false;
    let unsubscribeScopedDelivery: (() => void) | null = null;

    // Readiness is per generation and per feed. A global role reads TWO feeds;
    // claiming "live" on one delivery would advertise a feed that has never
    // proven it can deliver. Scoped reads need only their single feed — plus
    // the Delivery feed when one is actually subscribed.
    const requiredFeeds: KdsFeedId[] =
      scopeBranchIds.length === 0
        ? ["primary", "delivery"]
        : hasScopedDeliveryFeed
          ? ["primary", "delivery"]
          : ["primary"];
    const deliveredFeeds = new Set<KdsFeedId>();
    const publishReadiness = (): void => {
      if (!alive) return;
      setStreamHydrated(
        requiredFeeds.every((feed) => deliveredFeeds.has(feed)),
      );
    };
    publishReadiness();

    // Per-feed failure state for THIS listener generation. A global role reads
    // two feeds and either one dying means no new tickets from that schema. A
    // single shared `liveError` was cleared by `ingest()` on any healthy
    // snapshot, so one healthy feed masked the other's death. Each feed clears
    // only its OWN entry, and only when it actually delivers again.
    const feedFailures = new Map<KdsFeedId, Error>();

    /**
     * Publish the current aggregate: any failing feed in this generation keeps
     * the makeline "unavailable". Called after every failure and every
     * successful delivery so a recovered feed can restore `live`.
     */
    const publishFeedHealth = (): void => {
      if (!alive) return;
      const firstFailure = feedFailures.values().next();
      setLiveError(firstFailure.done ? null : firstFailure.value);
    };

    const recordFeedFailure = (feed: KdsFeedId, err: unknown): void => {
      if (!alive) return;
      // Firestore error callbacks are TERMINAL: that listener is torn down and
      // will never deliver again. Any alias merge already in flight must be
      // invalidated, otherwise its late resolution calls ingest() and clears
      // this newer failure. Advancing the gate makes `isCurrent(token)` false
      // for every outstanding merge.
      ingestionGate.next();
      // A dead scoped Delivery feed must not keep its frozen page in every
      // later primary merge, where it would overwrite fresher primary
      // status/items while the board still reads verified. Drop it (and its
      // server provenance) so primary ingests publish primary rows only and
      // cannot stamp merged freshness on a single feed's behalf.
      if (feed === "delivery" && hasScopedDeliveryFeed) {
        scopedDeliveryPage = [];
        scopedDeliveryFromCache = true;
        deliveredFeeds.delete("delivery");
      } else if (feed === "delivery") {
        // Global two-feed board: the dead Delivery listener never delivers
        // again, so its retained page would keep `mergedFromCache` true
        // forever and no later merge could ever be verified. Drop the page.
        globalPagesRef.current.delete("placedAt");
        deliveredFeeds.delete("delivery");
      }
      const kind = classifyKdsStreamFailure(err);
      const code = (err as { code?: string } | null)?.code;
      if (kind === "missing_index") {
        logger.warn("kds.stream_index_missing", {
          message: (err as any)?.message,
          code,
        });
        feedFailures.set(feed, KDS_STREAM_INDEX_ERROR);
        publishFeedHealth();
        return;
      }
      logger.warn("kds.stream_error", { message: (err as any)?.message, code });
      feedFailures.set(
        feed,
        err instanceof Error
          ? err
          : new Error(
              String(
                (err as { message?: unknown } | null)?.message ??
                  "Live order stream failed",
              ),
            ),
      );
      publishFeedHealth();
    };

    /**
     * A delivery from `feed` proves only THAT listener recovered — but never
     * after IT has errored in this generation. A terminal error is cleared only
     * by a new generation (refresh()/scope change), so a straggling snapshot
     * from the dead generation cannot resurrect a live claim.
     */
    const clearFeedFailure = (feed: KdsFeedId): void => {
      if (feedFailures.has(feed)) return; // errored in this generation → terminal
      publishFeedHealth();
    };

    /**
     * Record whether a feed's snapshot filled its page (A7 #2). Ignored for a
     * feed that already errored in this generation, so a straggler cannot claim
     * the window is complete after a terminal failure.
     */
    const noteFeedPage = (feed: KdsFeedId, pageSize: number): void => {
      if (!alive) return;
      if (feedFailures.has(feed)) return;
      const capped = pageWasCapped(pageSize);
      setCappedFeeds((prev) =>
        prev[feed] === capped ? prev : { ...prev, [feed]: capped },
      );
    };

    const ingest = (
      rawDocs: Array<{ id: string; data: Record<string, any> }>,
      from: KdsFeedId = "primary",
      options?: {
        fromCache?: boolean;
        ownFromCache?: boolean;
        scoped?: boolean;
        aliasFallback?: boolean;
      },
    ): void => {
      if (!alive) return;
      // A feed that errored in this generation is terminal: a late snapshot or
      // merge from it must not publish data or advertise recovery.
      if (feedFailures.has(from)) return;
      // A CACHE-sourced page from the SCOPED path must not overwrite a board a
      // server-fresh scoped generation already put on screen (the global feed
      // has the same guard in `ingestGlobalPage`). Without it a Retry/
      // resubscribe could resurrect bumped tickets, regress the pending count,
      // re-arm the alarm and prune checklists from a stale cache page.
      // `aliasFallback` is exempt: its direct half IS the arriving snapshot and
      // only its aliased half is retained last-good data.
      if (
        options?.scoped &&
        options.fromCache &&
        !options.aliasFallback &&
        scopedServerFreshRef.current
      ) {
        deliveredFeeds.delete(from);
        publishReadiness();
        streamHydratedRef.current = false;
        setStreamHydrated(false);
        setHasVerifiedLiveData(false);
        setVerifiedScope(null);
        return;
      }
      // Latest-first is restored here, never in Firestore: ordering the
      // scoped `in` read server-side would demand a composite index, and
      // orderDocTimeMs compares Timestamps and ISO-string dates alike.
      const sorted = [...rawDocs].sort(
        (a, b) => orderDocTimeMs(b.data) - orderDocTimeMs(a.data),
      );
      setLiveOrders(sorted.map((d) => normalizeOrderDoc(d.id, d.data)));
      // Tag the dataset with the scope it belongs to; the render fence compares
      // this against the live scope.
      setLiveOrdersScope(authScopeKey);
      // Per-feed credit vs merged freshness, kept apart:
      // - `ownFromCache` (this feed's snapshot): a server snapshot — even an
      //   EMPTY one — proves THIS feed delivers, so it is credited and can
      //   clear only its OWN failure. A cache snapshot proves nothing.
      // - merged `fromCache` (any constituent cached): the merged board is
      //   not verified and its age chip must not move — one feed's freshness
      //   is never attributed to the whole merged dataset. Cached rows
      //   advertising "Live" is exactly the frozen-board lie above.
      // No cross-feed credit either way: a primary ingest never marks the
      // Delivery feed delivered (or vice versa); the Delivery listener
      // credits itself in its callback, even before a primary page exists.
      if (!(options?.ownFromCache ?? options?.fromCache)) {
        deliveredFeeds.add(from);
        publishReadiness();
        clearFeedFailure(from);
      }
      if (options?.fromCache) return;
      if (options?.scoped) scopedServerFreshRef.current = true;
      streamHydratedRef.current = true;
      setHasVerifiedLiveData(true);
      setVerifiedScope(authScopeKey);
      setLastRefreshAt(Date.now());
    };

    /**
     * Merge a scoped Delivery page into a primary page, deduped by id. A
     * Delivery doc that is ALSO in the primary page is refreshed in place
     * with the Delivery listener's copy: that listener is the realtime
     * source for these docs, so its update (new status/items) must win
     * instead of being discarded in favour of the primary snapshot's
     * possibly stale copy.
     */
    const mergeScopedDeliveryPage = (
      docs: Array<{ id: string; data: Record<string, any> }>,
    ): Array<{ id: string; data: Record<string, any> }> => {
      if (scopedDeliveryPage.length === 0) return docs;
      const indexById = new Map(docs.map((d, index) => [d.id, index]));
      const merged = [...docs];
      for (const doc of scopedDeliveryPage) {
        const existingIndex = indexById.get(doc.id);
        if (existingIndex !== undefined) {
          merged[existingIndex] = doc;
        } else {
          indexById.set(doc.id, merged.length);
          merged.push(doc);
        }
      }
      return merged;
    };

    /**
     * Subscribe the scoped Delivery listener (if any). Its page is retained
     * in this generation and folded into every primary ingest so Delivery
     * tickets cannot flicker out when the primary feed fires; when the
     * Delivery feed itself fires after a primary page exists, it re-ingests
     * the union immediately — that is what makes them realtime standalone.
     */
    const subscribeScopedDelivery = (): void => {
      if (!hasScopedDeliveryFeed) return;
      unsubscribeScopedDelivery = onSnapshot(
        query(
          collection(db, "orders"),
          where("store.id", "in", scopedDeliveryStoreIds),
          limit(OPEN_ORDER_PAGE_SIZE),
        ),
        (snap) => {
          if (!alive) return;
          if (feedFailures.has("delivery")) return;
          scopedDeliveryFromCache = snap.metadata?.fromCache === true;
          if (scopedDeliveryFromCache) {
            // A cache snapshot proves nothing and must not be retained: a
            // frozen cached page merged into later primary ingests would
            // regress status/items under a verified board. Drop any prior
            // retained page, withdraw this feed's delivery credit, and let
            // the ingest below publish the primary page alone (unverified).
            scopedDeliveryPage = [];
            deliveredFeeds.delete("delivery");
            publishReadiness();
          } else {
            scopedDeliveryPage = snap.docs.map((d) => ({
              id: d.id,
              data: d.data() as Record<string, any>,
            }));
            // Credit THIS feed on its own server delivery — including when
            // no primary page exists yet to merge into.
            deliveredFeeds.add("delivery");
            publishReadiness();
          }
          noteFeedPage("delivery", snap.size);
          // No primary page yet: the first primary ingest folds this page
          // in instead of publishing a partial board.
          if (lastScopedPrimaryDocs === null) return;
          ingest(mergeScopedDeliveryPage(lastScopedPrimaryDocs), "delivery", {
            fromCache: scopedDeliveryFromCache || lastScopedPrimaryFromCache,
            ownFromCache: scopedDeliveryFromCache,
            scoped: true,
          });
        },
        (err) => recordFeedFailure("delivery", err),
      );
    };

    // Retained ACROSS same-scope refreshes (the ref outlives this effect), so a
    // new generation's first primary snapshot replaces only the primary page
    // and never deletes the Delivery tickets already on screen. A scope change
    // clears the ref above.
    const ingestGlobalPage = (
      field: string,
      page: Array<{ id: string; data: Record<string, any> }>,
      pageSize: number,
      fromCache = false,
    ) => {
      if (!alive) return;
      noteFeedPage(field === "placedAt" ? "delivery" : "primary", pageSize);
      // The secondary date feed owns only documents missing createdAt; it
      // must never overwrite the primary feed with a delayed older snapshot.
      // Provenance is stored WITH the page it describes, so a retained page
      // from an earlier generation/snapshot keeps truthfully reporting
      // whether it was a cache read.
      globalPagesRef.current.set(field, {
        docs:
          field === "placedAt"
            ? page.filter((doc) => doc.data.createdAt === undefined)
            : page,
        fromCache,
      });
      const retainedPages = [...globalPagesRef.current.values()];
      const merged = new Map(
        retainedPages
          .flatMap((retained) => retained.docs)
          .map((doc) => [doc.id, doc]),
      );
      // Merged freshness is conjunctive over EVERY retained page: one
      // server-fresh feed must never stamp the whole board verified/fresh
      // while another constituent page still sits on a cached read. The
      // arriving feed's own provenance stays separate (`ownFromCache`) so a
      // server delivery still credits/clears ONLY its own feed (and can
      // complete `streamHydrated` readiness) even when the merged stamp is
      // withheld because a sibling page is cached.
      const mergedFromCache = retainedPages.some(
        (retained) => retained.fromCache,
      );
      const feed: KdsFeedId = field === "placedAt" ? "delivery" : "primary";
      // A CACHE-sourced snapshot must not overwrite a board that a
      // server-fresh generation already put on screen: `ingest` withholds the
      // verified stamp for such merges but still published the (cached) rows.
      // Gate on the ARRIVING feed's provenance (`fromCache`), not the merged
      // aggregate: one stale sibling page must never block healthy server
      // snapshots from the other feed (that would freeze new KOTs and the
      // chime). The merged stamp still stays withheld via `mergedFromCache`.
      if (fromCache && globalServerFreshRef.current) {
        deliveredFeeds.delete(feed);
        publishReadiness();
        streamHydratedRef.current = false;
        setStreamHydrated(false);
        setHasVerifiedLiveData(false);
        setVerifiedScope(null);
        return;
      }
      if (!mergedFromCache) {
        globalServerFreshRef.current = true;
      }
      ingest([...merged.values()], feed, {
        fromCache: mergedFromCache,
        ownFromCache: fromCache,
      });
    };
    const handleStreamError = (feed: KdsFeedId) => (err: any) => {
      // Preserve last-good data on an index deployment gap; a cold query
      // failure remains visible through useOrders' error state.
      recordFeedFailure(feed, err);
      // lastRefreshAt tracks successful deliveries, never failed reads.
    };

    // Multi-chunk scope (>10 assigned outlets): one live listener per
    // <=10-branch chunk. Chunk snapshots merge into a single doc-id-keyed map
    // — the same order can surface in a direct page and in the aliased store
    // read, and downstream chime dedupe is keyed by order id, so publishing a
    // merged map (never concatenated arrays) keeps the acoustic cue firing
    // exactly once per new ticket. Generation fencing reuses this effect's
    // existing pattern: cleanup flips `alive` and unsubscribes EVERY chunk
    // listener, and every late callback (snapshot or alias merge) is ignored.
    if (chunks.length > 1) {
      const chunkUnsubscribers: Array<() => void> = [];
      const chunkPages = new Map<
        number,
        Array<{ id: string; data: Record<string, any> }>
      >();
      const chunkSizes = new Map<number, number>();
      const chunkFromCache = new Map<number, boolean>();
      const deliveredChunks = new Set<number>();
      // A full alias page is a DISCLOSED bound, not a complete set (the
      // fetchAliasedStoreOrders contract): the merge below can never prove it
      // saw every linked Delivery doc, so the makeline's cap notice must stay on.
      let aliasPageCapped = false;

      const refreshChunkedCapped = (): void => {
        if (!alive) return;
        const capped =
          aliasPageCapped ||
          [...chunkSizes.values()].some((size) => pageWasCapped(size));
        setCappedFeeds((prev) =>
          prev.primary === capped ? prev : { ...prev, primary: capped },
        );
      };

      const publishChunkedMerge = (
        aliased: Array<{ id: string; data: Record<string, any> }>,
        aliasResolved = true,
      ): void => {
        if (!alive) return;
        // A feed that errored in this generation is terminal: a late snapshot
        // or merge must not publish data or advertise recovery (same rule as
        // the single-listener ingest below).
        if (feedFailures.has("primary")) return;
        if (aliasResolved) {
          // Re-evaluate, never latch: a later SHORT alias page proves the
          // aliased set fits and clears the notice, exactly like the
          // single-listener path's noteFeedPage. A FAILED alias read
          // (`aliasResolved` false) proves nothing, so it keeps the last state.
          aliasPageCapped = pageWasCapped(aliased.length);
          refreshChunkedCapped();
          lastGoodAliasedDocsRef.current = aliased;
        }
        const seen = new Set<string>();
        const merged: Array<{ id: string; data: Record<string, any> }> = [];
        for (const page of chunkPages.values()) {
          for (const doc of page) {
            if (seen.has(doc.id)) continue;
            seen.add(doc.id);
            merged.push(doc);
          }
        }
        for (const doc of aliased) {
          if (seen.has(doc.id)) continue;
          seen.add(doc.id);
          merged.push(doc);
        }
        merged.sort((a, b) => orderDocTimeMs(b.data) - orderDocTimeMs(a.data));
        // Readiness — and the makeline itself — publishes only once EVERY
        // chunk has delivered, mirroring useOrders' `complete` gate: a partial
        // merge would briefly hide the outlets whose chunk is still in flight.
        if (deliveredChunks.size !== chunks.length) return;
        lastScopedPrimaryDocs = merged;
        const anyChunkFromCache = [...chunkFromCache.values()].some(Boolean);
        lastScopedPrimaryFromCache = anyChunkFromCache;
        ingest(mergeScopedDeliveryPage(merged), "primary", {
          fromCache: aliasResolved
            ? anyChunkFromCache || scopedDeliveryFromCache
            : true,
          ownFromCache: anyChunkFromCache,
          scoped: true,
          aliasFallback: !aliasResolved,
        });
      };

      chunks.forEach((chunk, index) => {
        chunkUnsubscribers.push(
          onSnapshot(
            query(collection(db, "orders"), ...scopedConstraints(chunk)),
            (snap) => {
              if (!alive) return;
              if (feedFailures.has("primary")) return;
              chunkSizes.set(index, snap.size);
              refreshChunkedCapped();
              chunkPages.set(
                index,
                snap.docs.map((d) => ({
                  id: d.id,
                  data: d.data() as Record<string, any>,
                })),
              );
              chunkFromCache.set(index, snap.metadata?.fromCache === true);
              deliveredChunks.add(index);
              // Gate the async merge: snapshot #5 must not be overwritten by
              // snapshot #1's slower fetch resolving later.
              const mergeToken = ingestionGate.next();
              // Capture the scope this merge was started for — the ref holds
              // the LATEST rendered scope, so a resolution that outlives an
              // identity switch is rejected.
              const mergeScope = authScopeKey;
              // Bounded exactly like useOrders' alias read: this merge runs on
              // every chunk snapshot, so an unbounded store-id query would
              // re-download the outlet's whole Delivery history per snapshot.
              // A full page is disclosed above (aliasPageCapped), never
              // presented as a complete set.
              fetchAliasedStoreOrders(db, scopeBranchIds, {
                role: scopeRole,
                limit: OPEN_ORDER_PAGE_SIZE,
              })
                .then((aliased) => {
                  if (!alive) return;
                  if (!ingestionGate.isCurrent(mergeToken)) return;
                  if (latestAuthScopeKeyRef.current !== mergeScope) return;
                  setAliasStoreDegraded(false);
                  publishChunkedMerge(aliased);
                })
                .catch((err) => {
                  logger.warn("kds.alias_stream_merge_failed", {
                    message: err?.message,
                  });
                  if (!alive) return;
                  if (!ingestionGate.isCurrent(mergeToken)) return;
                  if (latestAuthScopeKeyRef.current !== mergeScope) return;
                  setAliasStoreDegraded(true);
                  // Keep the last known good aliased Delivery rows visible
                  // alongside the fresh chunk rows instead of dropping them.
                  publishChunkedMerge(lastGoodAliasedDocsRef.current, false);
                });
            },
            (err) => {
              // One dead chunk fails the whole makeline honestly — the same
              // operator consequence as the single-listener PRIMARY failure.
              recordFeedFailure("primary", err);
            },
          ),
        );
      });

      subscribeScopedDelivery();

      return () => {
        // Generation fence: unsubscribe ALL chunk listeners and ignore late
        // callbacks from this generation (every snapshot/merge checks `alive`).
        alive = false;
        removeWindowOnline();
        unsubscribeScopedDelivery?.();
        for (const unsubscribeChunk of chunkUnsubscribers) unsubscribeChunk();
        // Resubscribing is keyed by the primitive authorisation key, not the raw
        // `user` object, so an equivalent fresh object cannot churn listeners;
        // listenerEpoch lets refresh() force one.
      };
    }

    // A 0/1-chunk scope keeps the exact single-listener behaviour (the empty
    // scope keeps the global two-feed read): one onSnapshot whose snapshot
    // either merges the single branch page or feeds the global pages.
    const unsubscribe = onSnapshot(
      query(
        collection(db, "orders"),
        ...(chunks.length === 1
          ? scopedConstraints(chunks[0])
          : globalConstraints),
      ),
      (snap) => {
        const direct = snap.docs.map((d) => ({
          id: d.id,
          data: d.data() as Record<string, any>,
        }));
        const snapFromCache = snap.metadata?.fromCache === true;
        // A7 #2: was the page full? Decide BEFORE any merge: the alias merge
        // only ADDS rows, and a capped primary page is truncated whether or not
        // the alias read found extra ones.
        noteFeedPage("primary", snap.size);

        // Branch-scoped reads can't see Delivery docs (they store store.id,
        // not branchId) — merge the aliased store orders like useOrders does.
        if (scopeBranchIds.length === 0) {
          ingestGlobalPage("createdAt", direct, snap.size, snapFromCache);
          return;
        }
        // Gate the async merge: snapshot #5 must not be overwritten by
        // snapshot #1's slower fetch resolving later.
        const mergeToken = ingestionGate.next();
        // Capture the scope this merge was started for. `alive` alone is not
        // enough, and comparing two captured locals is a tautology — the ref
        // holds the LATEST rendered scope, so a resolution that outlives an
        // identity switch is rejected.
        const mergeScope = authScopeKey;
        // The role captured for THIS listener generation. The alias read is
        // privileged (a store.id query has no branchId predicate to prove
        // ownership), so the helper refuses to send it for anyone but a brand
        // reader. `scopeRole` is the exact role this subscription was built
        // for; `isGlobalRole` is a selection test and is never used here.
        fetchAliasedStoreOrders(db, scopeBranchIds, {
          role: scopeRole,
          // Same bound as the direct page (useOrders passes it too): this
          // merge rides every snapshot, so the store-id read must not pull the
          // whole Delivery history each time. A full page is disclosed below.
          limit: OPEN_ORDER_PAGE_SIZE,
        })
          .then((aliased) => {
            // A superseded generation must not flip the degraded banner: its
            // read may resolve after teardown and claim the snapshot is fine
            // (or failed) while the CURRENT generation has not answered.
            if (!alive) return;
            if (!ingestionGate.isCurrent(mergeToken)) return;
            if (latestAuthScopeKeyRef.current !== mergeScope) return;
            setAliasStoreDegraded(false);
            // Contract: a page of exactly `limit` docs is possibly capped,
            // never a complete set. Keep the makeline's window notice on.
            if (pageWasCapped(aliased.length)) {
              noteFeedPage("primary", OPEN_ORDER_PAGE_SIZE);
            }
            const seen = new Set(direct.map((d) => d.id));
            const merged = [...direct];
            for (const doc of aliased) {
              if (!seen.has(doc.id)) {
                seen.add(doc.id);
                merged.push(doc);
              }
            }
            merged.sort(
              (a, b) => orderDocTimeMs(b.data) - orderDocTimeMs(a.data),
            );
            lastGoodAliasedDocsRef.current = aliased;
            lastScopedPrimaryDocs = merged;
            lastScopedPrimaryFromCache = snapFromCache;
            ingest(mergeScopedDeliveryPage(merged), "primary", {
              fromCache: snapFromCache || scopedDeliveryFromCache,
              ownFromCache: snapFromCache,
              scoped: true,
            });
          })
          .catch((err) => {
            logger.warn("kds.alias_stream_merge_failed", {
              message: err?.message,
            });
            if (!alive) return;
            if (!ingestionGate.isCurrent(mergeToken)) return;
            if (latestAuthScopeKeyRef.current !== mergeScope) return;
            setAliasStoreDegraded(true);
            // Merge fresh direct rows with LAST KNOWN GOOD aliased rows rather
            // than direct-only: direct-only wiped visible Delivery tickets and
            // also poisoned `lastScopedPrimaryDocs` for the next Delivery
            // snapshot. `fromCache: true` withholds a fresh verification stamp
            // (and `lastRefreshAt` advance) for the degraded merge.
            const seen = new Set(direct.map((d) => d.id));
            const fallbackMerged = [...direct];
            for (const doc of lastGoodAliasedDocsRef.current) {
              if (!seen.has(doc.id)) {
                seen.add(doc.id);
                fallbackMerged.push(doc);
              }
            }
            fallbackMerged.sort(
              (a, b) => orderDocTimeMs(b.data) - orderDocTimeMs(a.data),
            );
            lastScopedPrimaryDocs = fallbackMerged;
            lastScopedPrimaryFromCache = snapFromCache;
            ingest(mergeScopedDeliveryPage(fallbackMerged), "primary", {
              fromCache: true,
              ownFromCache: snapFromCache,
              scoped: true,
              aliasFallback: true,
            });
          });
      },
      (err) => {
        // A failed listener must NEVER render as a live makeline, and a
        // missing composite index (`failed-precondition`) is a deployment gap
        // with the same operator consequence: no new tickets will ever arrive.
        // Both kinds therefore record a PRIMARY failure. A healthy `placedAt`
        // feed cannot clear it — only this listener delivering again can.
        recordFeedFailure("primary", err);
        // lastRefreshAt is deliberately NOT touched here: it tracks the last
        // SUCCESSFUL data delivery, so the age label stays honest about how
        // stale the on-screen (last good) data is.
      },
    );
    // The global feed cannot use branch aliases. Listen to the Delivery date
    // field too, otherwise orderBy(createdAt) hides that entire order schema.
    const unsubscribeDelivery =
      scopeBranchIds.length === 0
        ? onSnapshot(
            query(
              collection(db, "orders"),
              orderBy("placedAt", "desc"),
              limit(OPEN_ORDER_PAGE_SIZE),
            ),
            (snap) =>
              ingestGlobalPage(
                "placedAt",
                snap.docs.map((d) => ({ id: d.id, data: d.data() })),
                snap.size,
                snap.metadata?.fromCache === true,
              ),
            handleStreamError("delivery"),
          )
        : null;
    subscribeScopedDelivery();

    return () => {
      alive = false;
      removeWindowOnline();
      unsubscribe();
      unsubscribeDelivery?.();
      unsubscribeScopedDelivery?.();
      // Resubscribing is keyed by the primitive authorisation key, not the raw
      // `user` object, so an equivalent fresh object cannot churn listeners;
      // listenerEpoch lets refresh() force one.
    };
  }, [
    authScopeKey,
    listenerEpoch,
    reconnectNonce,
    scopeBranchIds,
    scopeUserId,
    scopeRole,
    regional,
  ]);

  // Derived feed honesty for the header/columns: what the makeline may
  // claim about liveness, and whether the data on screen was ever verified
  // by the stream or by a successful one-shot read. Both are fenced on scope
  // ownership so a pre-effect render of a new identity cannot inherit either.
  const streamStatus = deriveKdsStreamStatus({
    streamHydrated: regional
      ? regionalFeedVerified
      : streamHydrated && datasetOwnedByScope,
    listenerFailed: regional ? !!ordersError : liveError !== null,
    oneShotLoading: isLoading,
    oneShotError: ordersError,
    // Verified orders still on screen mean a failed one-shot is a fallback
    // problem, not an unreadable makeline.
    hasVerifiedLiveData: regional ? regionalFeedVerified : verifiedForScope,
    isOnline,
  });
  // Column state uses HISTORICAL live verification: a dataset verified by a
  // server snapshot stays on screen across a same-scope refresh. A one-shot
  // query/seed alone NEVER verifies the makeline — cached rows may pre-date
  // bumps made elsewhere and must not render as live-verified cards.
  const dataVerified = regional
    ? regionalFeedVerified
    : verifiedForScope;

  // Seed age chip stamp: only when a fresh, scope-owned seed was actually
  // adopted (`datasetOwnedByScope`) and no live snapshot has stamped this
  // scope yet. Never overrides a real snapshot stamp.
  const seedFresh =
    !regional &&
    !verifiedForScope &&
    datasetOwnedByScope &&
    oneShotOwnedByScope &&
    dataUpdatedAt > 0 &&
    Date.now() - dataUpdatedAt <= KDS_SEED_CACHE_MAX_AGE_MS;

  // A7 #2 / r2 finding 1 honesty copy. The regional makeline reads through
  // `useOrders`, whose 500-row page bound this hook does not own — so the
  // regionals' cap must come FROM that hook instead of being assumed complete.
  // Non-regional feeds track their own snapshots (`cappedFeeds`).
  const windowCapped = regional
    ? !!ordersFeedCapped
    : Object.values(cappedFeeds).some(Boolean);
  const windowTruncationNotice = orderWindowTruncationNotice(windowCapped);

  return {
    isOnline,
    isLoading,
    streamError,
    streamStatus,
    dataVerified,
    activeOrders,
    pendingOrders,
    preparingOrders,
    readyOrders,
    bumpOrder,
    bumpingIds,
    recallLastOrder,
    canRecall,
    lastBumpedOrder: recallHistory?.order || null,
    newOrderIds: scopedNewOrderAlert?.ids ?? [],
    newOrderTotal: scopedNewOrderAlert?.total ?? 0,
    dismissNewOrderAlert,
    refresh,
    /**
     * Non-fixture pending count for the alarm path (KDSPage mute recovery and
     * the acknowledge control). Demo seeds render but never sound.
     */
    audiblePendingCount: audiblePendingOrders.length,
    // The scoped feed stamps its last complete snapshot; before one exists the
    // mount time keeps the age label finite (columns still show unverified).
    // A regional one-shot timestamp is only usable after its PROVENANCE matches
    // the live scope — otherwise a stale cache time from the previous outlet
    // becomes a "fresh" age chip after a scope switch.
    lastRefreshAt:
      regional && regionalFeedVerified && dataUpdatedAt > 0
        ? dataUpdatedAt
        : seedFresh && lastRefreshAt === 0
          ? dataUpdatedAt
          : lastRefreshAt,
    /** Branch scope this stream reads (F6: render truncation honestly). */
    scopeBranchIds,
    /**
     * True when every branch in the scope is queried: this hook chunks the
     * branch `in` dimension and a regional reads through `useOrders`, which
     * does the same. Derived from the read plan, never from the role.
     */
    readsCompleteScope,
    /**
     * A7 #2 / r2: a feed returned a FULL page (or the merged board was sliced
     * to one page), so older tickets may sit outside the window. Boolean DATA —
     * every KDS/board surface renders the notice from this, never a guess.
     */
    windowCapped,
    /**
     * A7 #2: the honest sentence for `windowCapped`. Null when the window is
     * known to be complete.
     */
    windowTruncationNotice,
    /**
     * The Delivery alias merge failed, so Delivery-shaped tickets for linked
     * outlets may be missing while direct rows stay on screen. A later
     * successful merge clears it; the page renders a retryable notice.
     */
    aliasStoreDegraded,
    /**
     * This role cannot issue the Delivery alias read and the RESOLVED scope
     * holds a verified Delivery link, so linked Delivery tickets are outside
     * this makeline. False until the scope resolves and whenever no link exists.
     */
    deliveryAliasExcluded,
  };
}

export default useKDSRealtimeStream;
