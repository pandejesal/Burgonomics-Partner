import { useState } from "react";
import {
  useMenu,
  comboIsVegFromRawProducts,
  resolveMenuBranchSelection,
} from "@/hooks/useMenu";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { db } from "@/config/firebase";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  Timestamp,
} from "firebase/firestore";
import { useAppStore } from "@/stores/appStore";
import { useAuth } from "@/hooks/useAuth";
import { partnerFunctionsApi, type PushStockAck } from "@/services/partnerFunctionsApi";
import { fetchAppliedStockVersion } from "@/services/petpoojaSync";
import { toast } from "sonner";
import { usePosSyncDivergences } from "./usePosSyncDivergences";
import {
  clearPosStockDivergenceEverywhere,
  reportPosStockDivergence,
  type DivergenceClearTarget,
  type DivergenceSaveTarget,
  type PosSyncDivergence,
} from "../services/posSyncDivergence";
import type { EightSixDuration } from "../components/Instant86ingModal";
import type { MenuItem, User } from "@/types";

/**
 * POS push outcome.
 *
 * `skipped` (no POS identity) and `pos-managed` (Petpooja owns availability,
 * nothing was pushed) are NOT failures and must never create a divergence row.
 */
export type StockPushStatus = "synced" | "skipped" | "failed" | "pos-managed";

/**
 * Firestore `writeBatch` accepts at most 500 writes. A category can hold
 * more products than that, so the category toggle commits sequential
 * batches capped well under the limit instead of one uncapped batch.
 */
const CATEGORY_BATCH_SIZE = 400;

/**
 * Offline gate for stock writes: an 86/restore must never optimistic-flip
 * into a memory-only mutation queue that a reload silently discards
 * (customers would keep ordering an 86'd item). Offline writes fail BEFORE
 * any optimistic update, with honest copy; the caller retries when back.
 */
export function assertOnlineForStockWrite(): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error(
      "You're offline — stock change NOT saved. Reconnect and try again.",
    );
  }
}

/**
 * A category write that failed part-way through its sequential batches.
 * Earlier batches are already committed (each `writeBatch.commit()` is its
 * own transaction), so the failure copy must never claim "no items were
 * changed" unless `committedItems` is provably 0.
 */
export class CategoryToggleWriteError extends Error {
  readonly committedItems: number;
  readonly totalItems: number;

  constructor(
    message: string,
    committedItems: number,
    totalItems: number,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "CategoryToggleWriteError";
    this.committedItems = committedItems;
    this.totalItems = totalItems;
  }
}

/**
 * What one best-effort POS push achieved. A 'failed' outcome carries the POS
 * item id and the vendor error so the caller can persist the divergence and
 * offer a retry that re-pushes EXACTLY this item.
 */
interface StockPushOutcome {
  status: StockPushStatus;
  petpoojaItemId?: string;
  error?: string;
  /**
   * The product's `stockVersion` as committed by the server ACK, when known.
   * Server-owned (rules forbid staff writes): the client only ever READS the
   * value the functions route wrote and reflects it locally — it never
   * fabricates or increments it. This is the field `menuSyncWebhook`'s merge
   * fence compares against its snapshot, so a server bump after a snapshot
   * preserves the staff 86 instead of re-listing the item.
   */
  stockVersion?: number;
}

/**
 * What the POS divergence ledger must do for one push outcome:
 *  - `report` a row only for a genuine FAILURE (the app truth landed, the POS
 *    did not);
 *  - `clear` an older row after a successful sync;
 *  - `none` for `skipped` (no POS identity) and `pos-managed` (Petpooja owns
 *    availability) — neither is a divergence and neither has a POS ACK.
 */
export function posPushLedgerAction(
  status: StockPushStatus,
): "report" | "clear" | "none" {
  if (status === "failed") return "report";
  if (status === "synced") return "clear";
  return "none";
}

/**
 * Map a /petpooja/pushStock acknowledgement onto the POS push status.
 * `posManaged` is a first-class outcome: Petpooja owns availability, so the
 * ack is neither a sync nor a failure and no stockVersion was committed.
 */
export function stockPushStatusFromAck(
  ack: PushStockAck | null | undefined,
): "pos-managed" | "synced" {
  return ack?.posManaged === true ? "pos-managed" : "synced";
}

export type RetryPosDecision =
  | {
      kind: "push";
      /** ALWAYS the product's current inStock — never the row's stored want. */
      inStock: boolean;
      petpoojaItemId: string;
      stockVersion?: number;
      /** True when current state/POS id differed from the recorded row. */
      refreshed: boolean;
    }
  | { kind: "drop" };

/**
 * Decide a POS retry from the product's CURRENT raw doc (re-read at retry
 * time), never from the divergence row alone. The row's `wantInStock` is a
 * snapshot of a past attempt: staff may have re-listed/re-86'd the item since,
 * and re-pushing the snapshot would drive the POS to the OPPOSITE of the app
 * truth and then clear the only evidence. So:
 *  - product gone, wrong outlet, or no current POS identity -> `drop`
 *    (caller clears the stale row and pushes nothing);
 *  - otherwise push the CURRENT `inStock === true` (canonical strict gate)
 *    to the CURRENT `petpoojaItemId`, refreshing a stale want/link.
 */
export function resolveRetryPosPush(
  entry: { branchId: string; itemId: string; wantInStock: boolean },
  raw: Record<string, unknown> | null | undefined,
): RetryPosDecision {
  if (!raw || typeof raw !== "object") return { kind: "drop" };
  // Fail closed on outlet scope: a missing/non-string branchId is NOT proof
  // this doc belongs to the divergence's outlet, so it must drop too — the
  // old `typeof === "string" &&` guard pushed to the POS for unscoped docs.
  if (raw.branchId !== entry.branchId) {
    return { kind: "drop" };
  }
  const petpoojaItemId = raw.petpoojaItemId;
  if (typeof petpoojaItemId !== "string" || petpoojaItemId.length === 0) {
    return { kind: "drop" };
  }
  const inStock = raw.inStock === true;
  const stockVersion = stockVersionFromAck(raw);
  return {
    kind: "push",
    inStock,
    petpoojaItemId,
    ...(stockVersion !== undefined ? { stockVersion } : {}),
    refreshed: inStock !== entry.wantInStock || petpoojaItemId !== entry.itemId,
  };
}

/** The availability flags an optimistic 86 toggle flips on a menu row. */
export interface AvailabilityRow {
  id: string;
  inStock?: boolean;
  isAvailable?: boolean;
  available?: boolean;
}

/**
 * Roll back ONE failed optimistic toggle without stomping concurrent writes.
 *
 * Restoring the whole pre-mutation array (the old onError) raced: toggle A
 * fails slowly while toggle B (another item, or the same item again) lands,
 * and A's rollback resurrects B's pre-toggle state in the cache. So instead:
 *  - only the failed mutation's item is reverted, to its previous flags;
 *  - every other row keeps its CURRENT cached value, however it got there;
 *  - if the failed item's canonical `inStock` no longer equals this
 *    mutation's optimistic value, a newer toggle has moved it — leave it.
 */
export function rollbackOptimisticAvailability<T extends AvailabilityRow>(
  current: readonly T[] | undefined,
  previous: readonly T[] | undefined,
  itemId: string,
  optimisticState: boolean,
): T[] | undefined {
  if (!previous) return current as T[] | undefined;
  if (!current) return [...previous];
  const previousItem = previous.find((i) => i.id === itemId);
  if (!previousItem) return current as T[];
  return current.map((item) => {
    if (item.id !== itemId) return item;
    if (item.inStock !== optimisticState) return item;
    return {
      ...item,
      inStock: previousItem.inStock,
      isAvailable: previousItem.isAvailable,
      available: previousItem.available,
    };
  });
}

/**
 * Toast copy for a stale-row drop. A `server-error` clear means the shared
 * ledger row survived, so claiming "row dropped" would silently hide a row
 * that reappears on other devices — surface it as a warning instead.
 */
export function staleRetryToastCopy(cleared: DivergenceClearTarget): {
  variant: "info" | "warning";
  title: string;
  description: string;
} {
  if (cleared === "server-error") {
    return {
      variant: "warning",
      title: "Stale POS sync row NOT cleared on the server.",
      description:
        "Nothing was pushed to Petpooja, but the shared ledger could not be cleared from this device — other devices may still list this row until the next sync or refresh clears it.",
    };
  }
  return {
    variant: "info",
    title:
      "POS sync row dropped — the item's stock has changed since it was recorded.",
    description:
      "The product was re-checked before retrying, so nothing stale was pushed to Petpooja.",
  };
}

/**
 * Honest failure copy for a category toggle. Sequential <=400-write batches
 * commit one at a time, so a mid-loop failure may already have moved earlier
 * items: only a tracked zero commits may claim nothing changed, and any
 * untracked failure must say items MAY have changed.
 */
export function categoryToggleFailureCopy(err: unknown): {
  title: string;
  description: string;
} {
  const message =
    err instanceof Error ? err.message : "Firestore batch write failed.";
  if (err instanceof CategoryToggleWriteError) {
    if (err.committedItems > 0) {
      return {
        title:
          "Could not finish updating the category — some items were changed.",
        description: `${err.committedItems} of ${err.totalItems} items were already updated before the failure. The menu has been refreshed — retry to apply the rest. ${message}`,
      };
    }
    return {
      title: "Could not update the category — no items were changed.",
      description: message,
    };
  }
  return {
    title:
      "Could not update the category — some items may have been changed.",
    description: `Earlier items may already have been updated before the failure. The menu has been refreshed — check the category before retrying. ${message}`,
  };
}

/** Defensively read an optional numeric `stockVersion` off an ACK payload. */
function stockVersionFromAck(payload: unknown): number | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const version = (payload as { stockVersion?: unknown }).stockVersion;
  return typeof version === "number" && Number.isFinite(version)
    ? version
    : undefined;
}

/**
 * All mutations target the canonical `products` collection (one menu source
 * for both apps). Availability changes are also sent to the physical Petpooja
 * POS best-effort, but item availability there is POS-MANAGED: the server
 * answers `posManaged` and nothing is pushed, so the outcome is never treated
 * as a sync and never opens a divergence row. Firestore state is the instant
 * UX either way.
 */
async function pushStock(
  branchId: string,
  items: MenuItem[] | undefined,
  itemId: string,
  inStock: boolean,
): Promise<StockPushOutcome> {
  const menuItem = items?.find((i) => i.id === itemId);
  // Loop 6: combos carry fabricated local ids (createComboMeal) unknown to
  // Petpooja — pushing one as an item id could 86 an unrelated POS item on
  // id collision, or silently no-op. Combos 86 on the customer app only;
  // component-level POS 86ing is a product call.
  if (menuItem?.isCombo) {
    console.warn(
      `[useBranchMenu] Combo ${itemId} has no POS identity — POS push skipped (app-only 86)`,
    );
    return { status: "skipped" };
  }
  const petpoojaItemId = menuItem?.petpoojaItemId;
  if (!petpoojaItemId) {
    // Never push a Firestore doc id to the POS as an item id — the KOT side
    // would 86 the wrong item (or nothing) with a success response.
    console.warn(
      `[useBranchMenu] No petpoojaItemId for ${itemId} — POS push skipped`,
    );
    return { status: "skipped" };
  }
  try {
    const ack = await partnerFunctionsApi.toggle86Item({
      branchId,
      itemId: petpoojaItemId,
      inStock,
    });
    // POS-MANAGED (Petpooja owns item availability): nothing was pushed, so
    // there is no ACKed stockVersion to resolve and this is NOT a sync. The
    // caller tells staff to toggle availability at the POS instead.
    if (stockPushStatusFromAck(ack) === "pos-managed") {
      return { status: "pos-managed", petpoojaItemId };
    }
    // SUCCESSFUL push only: resolve the server's `stockVersion`. Prefer a
    // version carried on the ACK itself; otherwise re-read the product doc
    // the ACK just committed (the ACK is server-side, so this reflects the
    // server's version, never a client-fabricated one). A failed re-read
    // must not downgrade an acknowledged POS push — the version is simply
    // unknown locally until the next snapshot.
    let stockVersion = stockVersionFromAck(ack);
    if (stockVersion === undefined) {
      try {
        stockVersion = await fetchAppliedStockVersion(itemId);
      } catch {
        stockVersion = undefined;
      }
    }
    return {
      status: "synced",
      petpoojaItemId,
      ...(stockVersion !== undefined ? { stockVersion } : {}),
    };
  } catch (err) {
    console.warn(
      "[useBranchMenu] Petpooja stock push failed (Firestore state kept):",
      err,
    );
    return {
      status: "failed",
      petpoojaItemId,
      error:
        err instanceof Error
          ? err.message
          : "Petpooja POS refused the stock push.",
    };
  }
}

/**
 * The ONE outlet a menu/86 write may target.
 *
 * `'all'` (and a blank id) is the aggregate view, never a branch: it resolves
 * to null. A specific selection is scope-validated by
 * `resolveMenuBranchSelection` (localStorage is user-writable), and when the
 * aggregate covers exactly one authorised outlet that outlet is unambiguous —
 * a multi-outlet aggregate stays null and callers must refuse. Never falls
 * back to `branchIds[0]` of several outlets.
 */
export function resolveBranchMenuWriteTarget(
  overrideBranchId: string | null | undefined,
  selectedBranchId: string | null | undefined,
  user: Pick<User, "role" | "branchIds"> | null | undefined,
): string | null {
  const selection = resolveMenuBranchSelection(overrideBranchId, selectedBranchId, user);
  return selection.branchId ?? (selection.branchIds.length === 1 ? selection.branchIds[0] : null);
}

export function useBranchMenu(branchIdOverride?: string | null) {
  const baseMenu = useMenu(branchIdOverride);
  const queryClient = useQueryClient();
  const { selectedBranchId } = useAppStore();
  const { user } = useAuth();

  // Never default to a delivery store id — products are keyed by branchId and
  // a store id matches nothing, yielding permanently empty menus and writes.
  // A7 #5: an explicit override is the outlet the CALLING SURFACE is showing
  // (the KDS board). Without it, every 86 write landed on the session's first
  // branch: a two-outlet owner looking at "all outlets" 86'd outlet A's paneer
  // while outlet B — the one that actually ran out — kept selling it.
  // `'all'` is the aggregate view, not a write target: it is normalised to
  // null (or the single authorised outlet) here, before any Firestore/POS call.
  const branchId = resolveBranchMenuWriteTarget(branchIdOverride, selectedBranchId, user);

  // Divergences where the app truth landed but the POS push did not. The record
  // is SERVER-SIDE (pos_sync_divergences) so every device at the outlet sees the
  // same rows and offers the same retry; the device ledger survives only as the
  // offline fallback (see features/menu/services/posSyncDivergence).
  //
  // `ledgerVersion` re-reads that fallback after a local write: it lives in
  // localStorage, which React cannot observe.
  const [ledgerVersion, setLedgerVersion] = useState(0);
  const {
    divergences: posSyncDivergences,
    deviceOnlyItemIds: posSyncDeviceOnlyItemIds,
    listenerError: posSyncListenerError,
  } = usePosSyncDivergences(branchId, ledgerVersion);

  /**
   * Apply one push outcome to the ledger. A failure records (or refreshes) the
   * divergence server-side, so it reaches every till; a success clears any older
   * one — a later successful toggle resolves the divergence it superseded.
   *
   * Returns where the row landed, because a device-only row is NOT outlet-wide
   * and the caller must not tell staff it is.
   */
  const trackPosPush = async (
    outletId: string,
    productId: string,
    inStock: boolean,
    outcome: StockPushOutcome,
  ): Promise<DivergenceSaveTarget | null> => {
    const action = posPushLedgerAction(outcome.status);
    if (action === "report" && outcome.petpoojaItemId) {
      const target = await reportPosStockDivergence({
        branchId: outletId,
        itemId: outcome.petpoojaItemId,
        productId,
        wantInStock: inStock,
        ...(outcome.error ? { lastError: outcome.error } : {}),
      });
      if (target === "device") setLedgerVersion((v) => v + 1);
      return target;
    }
    // `pos-managed` deliberately falls through to `none`: Petpooja owns the
    // item's availability, so there is no POS divergence to report and no ACK
    // to clear.
    if (action === "clear" && outcome.petpoojaItemId) {
      // Always ask for the clear, not only when this device lists the row: the
      // divergence may have been recorded by ANOTHER till at this outlet, and
      // this device's listener may not have delivered it yet. The clear is
      // idempotent server-side (an absent row answers cleared:false).
      await clearPosStockDivergenceEverywhere({
        branchId: outletId,
        itemId: outcome.petpoojaItemId,
        productId,
      });
      // Reflect the SERVER's version into the local menu cache so it does not
      // keep serving the pre-push snapshot. Read-only on the client: the
      // value came from the functions ACK / a post-ACK re-read, and nothing
      // here writes `stockVersion` back to Firestore (rules forbid it).
      if (outcome.stockVersion !== undefined) {
        const stockVersion = outcome.stockVersion;
        queryClient.setQueryData<MenuItem[]>(["menuItems", outletId], (prev) =>
          prev?.map((i) =>
            i.id === productId
              ? ({ ...i, stockVersion } as MenuItem & { stockVersion: number })
              : i,
          ),
        );
      }
      setLedgerVersion((v) => v + 1);
    }
    return null;
  };

  const toggleAvailability = useMutation({
    mutationFn: async ({
      itemId,
      available,
      isAvailable,
    }: {
      itemId: string;
      available?: boolean;
      isAvailable?: boolean;
      notifyError?: boolean;
    }) => {
      assertOnlineForStockWrite();
      const activeState =
        available !== undefined ? available : (isAvailable ?? true);
      if (!branchId) throw new Error("No branch selected");
      const itemRef = doc(db, "products", itemId);
      const payload = {
        // F4: the readers AND every availability flag (inStock / isAvailable /
        // available). Writing only inStock left legacy docs with
        // `available: false` permanently sold out after a "restore". Set all
        // three to the same truth so a restore actually restores.
        inStock: activeState,
        isAvailable: activeState,
        available: activeState,
        disabledUntil: null,
        eightSixDuration: null,
        eightSixReason: null,
        updatedAt: Timestamp.now(),
        // Deliberately NOT stamping lastSyncedAt: that field records a verified
        // POS catalog sync (petpoojaSync) and drives its staleness check plus
        // the menu's "last synced" display. An availability toggle is not a
        // catalog sync — stamping it here would suppress the sync trigger and
        // misstate when the menu last synced.
      };
      // F16: no create-on-fail fallback. The old `.catch(() => setDoc(…,
      // { merge: true }))` turned ANY update failure — a rules denial, or a
      // transient error on a doc that already exists — into a partial
      // product document carrying only stock fields. Denials now reject and
      // the optimistic rollback + onError toast below tell staff the truth.
      await updateDoc(itemRef, payload);
      // Server confirmation first, then POS propagation (best-effort): the
      // returned status drives the honest POS-sync toast in onSuccess, and a
      // failure is recorded server-side so EVERY device at the outlet can retry.
      const outcome = await pushStock(
        branchId,
        baseMenu.items,
        itemId,
        activeState,
      );
      const divergenceTarget = await trackPosPush(
        branchId,
        itemId,
        activeState,
        outcome,
      );
      return {
        itemId,
        available: activeState,
        posStatus: outcome.status,
        posDivergenceTarget: divergenceTarget,
      };
    },
    // Optimistic 1-tap: the KDS drawer flips instantly, and the snapshot
    // (or the onError rollback below) is the server confirmation — the UI
    // never claims a state Firestore refused to take.
    onMutate: async ({ itemId, available, isAvailable }) => {
      // Gate BEFORE the optimistic flip: offline, nothing flips and the
      // onError toast says the change was not saved.
      assertOnlineForStockWrite();
      const activeState =
        available !== undefined ? available : (isAvailable ?? true);
      await queryClient.cancelQueries({ queryKey: ["menuItems", branchId] });
      const previous = queryClient.getQueryData<MenuItem[]>([
        "menuItems",
        branchId,
      ]);
      if (previous) {
        queryClient.setQueryData<MenuItem[]>(
          ["menuItems", branchId],
          previous.map((i) =>
            i.id === itemId
              ? {
                  ...i,
                  inStock: activeState,
                  isAvailable: activeState,
                  available: activeState,
                }
              : i,
          ),
        );
      }
      return { previous, itemId, activeState };
    },
    onError: (err, vars, ctx) => {
      if (ctx?.previous) {
        // Per-item rollback, not whole-array restore: a concurrent toggle
        // that landed while this one was in flight must not be stomped.
        queryClient.setQueryData<MenuItem[]>(
          ["menuItems", branchId],
          (current) =>
            rollbackOptimisticAvailability(
              current,
              ctx.previous,
              ctx.itemId,
              ctx.activeState,
            ),
        );
      }
      // Non-blocking: the drawer stays open, the item reverts, staff retries.
      if (vars.notifyError !== false) {
        toast.error("Could not update item stock", {
          description:
            err instanceof Error
              ? err.message
              : "Firestore write failed — item reverted.",
        });
      }
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["menuItems", branchId] });
      // Non-blocking POS warning: Firestore (the app truth) already took the
      // change — only the physical Petpooja POS is stale. 'skipped' (combos
      // /unlinked items) and 'pos-managed' (Petpooja owns availability) are by
      // design and stay silent here; their callers own the honest copy.
      if (result?.posStatus === "failed") {
        toast.warning("Item updated in app — Petpooja POS sync failed.", {
          description:
            result.posDivergenceTarget === "server"
              ? "Every device at this outlet now shows a POS-sync row with a retry."
              : "Recorded on this device only — other tills will not see it until the server is reachable. The menu screen keeps the retry row.",
        });
      }
    },
  });

  const markItem86 = useMutation({
    mutationFn: async ({
      itemId,
      duration,
      reason,
    }: {
      itemId: string;
      duration: EightSixDuration;
      reason: string;
      notifyError?: boolean;
    }) => {
      assertOnlineForStockWrite();
      if (!branchId) throw new Error("No branch selected");
      let disabledUntil: Date | null = null;
      const now = new Date();

      if (duration === "2_hours") {
        disabledUntil = new Date(now.getTime() + 2 * 60 * 60 * 1000);
      } else if (duration === "rest_of_day") {
        // Next 06:00 boundary: today if now is before 06:00 (e.g. an 86 at
        // 02:00 expires today at 06:00), otherwise tomorrow at 06:00. The
        // old always-tomorrow logic stretched early-morning 86s to ~28h.
        const boundary = new Date(now);
        boundary.setHours(6, 0, 0, 0);
        if (boundary <= now) {
          boundary.setDate(boundary.getDate() + 1);
        }
        disabledUntil = boundary;
      }

      const itemRef = doc(db, "products", itemId);
      const payload = {
        inStock: false,
        // F4: readers AND the availability flags — keep all of them false so
        // every surface agrees the item is 86'd.
        isAvailable: false,
        available: false,
        disabledUntil: disabledUntil ? Timestamp.fromDate(disabledUntil) : null,
        eightSixReason: reason,
        eightSixDuration: duration,
        updatedAt: Timestamp.now(),
      };
      // F16: no create-on-fail fallback (see toggleAvailability) — a denied
      // update must not plant a nameless product doc.
      await updateDoc(itemRef, payload);
      // Loop 6: report POS propagation honestly — the page toast must not
      // claim "& POS" when the best-effort push failed or skipped. A failure
      // is also recorded server-side, so every device at the outlet can offer
      // a real retry instead of leaving staff to toggle the item again by hand.
      // The full outcome (not just a boolean) is returned so the page can
      // toast a `skipped` push honestly: nothing went to the POS and NO
      // divergence row exists, so the panel must not be claimed.
      const outcome = await pushStock(branchId, baseMenu.items, itemId, false);
      const divergenceTarget = await trackPosPush(
        branchId,
        itemId,
        false,
        outcome,
      );
      return {
        posSynced: outcome.status === "synced",
        posStatus: outcome.status,
        posDivergenceTarget: divergenceTarget,
      };
    },
    // F16: this mutation had no error path at all — a denied write failed
    // silently while the drawer stayed open. There is no optimistic flip
    // here (state comes from the invalidated snapshot), so nothing to roll
    // back — just say the 86 was not saved.
    onError: (err, vars) => {
      // Same opt-out as the toggle path: a page that renders its own
      // severity-aware role="alert" passes notifyError:false so one rejected
      // write yields ONE error surface, not two. Default callers keep the toast.
      if (vars.notifyError !== false) {
        toast.error(
          "Could not 86 this item — it was NOT marked out of stock.",
          {
            description:
              err instanceof Error ? err.message : "Firestore write failed.",
          },
        );
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["menuItems", branchId] });
    },
  });

  /**
   * Retry a listed POS divergence — but the row is only a SNAPSHOT of a past
   * failed attempt. Before pushing anything, re-read the product's current
   * raw doc (inStock / petpoojaItemId / stockVersion): staff may have flipped
   * the item since, and re-pushing the stored `wantInStock` would drive the
   * POS to the opposite of the app truth and then clear the evidence.
   *  - Current state differs -> push the CURRENT state (refresh the row);
   *    a failure re-reports the current want, never the stale one.
   *  - Product gone / wrong outlet / unlinked -> drop the stale row, push
   *    nothing.
   *  - Re-read itself fails -> fail closed: no push, no clear, row kept.
   * The app truth is NOT re-written: a retry only converges the POS toward
   * the product doc as it stands now.
   */
  const retryPosSync = useMutation({
    mutationFn: async (entry: PosSyncDivergence) => {
      if (!branchId) throw new Error("No branch selected");
      // --- Re-read current product before any push (fail closed) ---
      let decision: RetryPosDecision;
      let resolvedProductId = entry.productId;
      try {
        let raw: Record<string, unknown> | null = null;
        if (entry.productId) {
          const snap = await getDoc(doc(db, "products", entry.productId));
          if (snap.exists()) raw = snap.data() as Record<string, unknown>;
        } else {
          // Row recorded by another device without a productId: resolve the
          // product by its CURRENT POS identity within this outlet.
          const snap = await getDocs(
            query(
              collection(db, "products"),
              where("branchId", "==", branchId),
              where("petpoojaItemId", "==", entry.itemId),
            ),
          );
          const first = snap.docs[0];
          if (first) {
            raw = first.data() as Record<string, unknown>;
            resolvedProductId = first.id;
          }
        }
        decision = resolveRetryPosPush(entry, raw);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Could not read the product.";
        throw new Error(
          `Could not verify the item's current stock before POS retry — row kept. ${message}`,
          { cause: err },
        );
      }
      if (decision.kind === "drop") {
        const cleared = await clearPosStockDivergenceEverywhere({
          branchId,
          itemId: entry.itemId,
          ...(entry.productId ? { productId: entry.productId } : {}),
        });
        setLedgerVersion((v) => v + 1);
        return { entry, cleared, stale: true, refreshed: false, posManaged: false };
      }
      const pushItemId = decision.petpoojaItemId;
      const pushInStock = decision.inStock;
      let ack: Awaited<ReturnType<typeof partnerFunctionsApi.toggle86Item>>;
      try {
        ack = await partnerFunctionsApi.toggle86Item({
          branchId,
          itemId: pushItemId,
          inStock: pushInStock,
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Petpooja POS refused the stock push.";
        // Counted server-side: a retry that failed is still a divergence, and
        // `attemptedAtMs` is what stops a replayed report double-counting it.
        // Reports the REFRESHED want/id, so the row now describes current truth.
        const target = await reportPosStockDivergence({
          branchId,
          itemId: pushItemId,
          ...(resolvedProductId ? { productId: resolvedProductId } : {}),
          wantInStock: pushInStock,
          lastError: message,
          attemptedAtMs: Date.now(),
        });
        if (target === "device") setLedgerVersion((v) => v + 1);
        throw new Error(`POS sync still failing — ${message}`, { cause: err });
      }
      if (ack?.posManaged === true) {
        // Petpooja owns availability: this row can never converge by pushing.
        // Clear it everywhere (idempotent) and say so honestly — never claim
        // the POS was synced, and never fetch a stockVersion nothing committed.
        const cleared = await clearPosStockDivergenceEverywhere({
          branchId,
          itemId: pushItemId,
          ...(resolvedProductId ? { productId: resolvedProductId } : {}),
        });
        if (pushItemId !== entry.itemId) {
          await clearPosStockDivergenceEverywhere({
            branchId,
            itemId: entry.itemId,
            ...(resolvedProductId ? { productId: resolvedProductId } : {}),
          });
        }
        setLedgerVersion((v) => v + 1);
        return {
          entry,
          cleared,
          stale: false,
          refreshed: decision.refreshed,
          posManaged: true,
        };
      }
      const cleared = await clearPosStockDivergenceEverywhere({
        branchId,
        itemId: pushItemId,
        ...(resolvedProductId ? { productId: resolvedProductId } : {}),
      });
      if (pushItemId !== entry.itemId) {
        // Relinked product: also retire the row keyed by the old POS id.
        await clearPosStockDivergenceEverywhere({
          branchId,
          itemId: entry.itemId,
          ...(resolvedProductId ? { productId: resolvedProductId } : {}),
        });
      }
      // Successful retry: reflect the SERVER's stockVersion locally (ACK
      // payload first, else a post-ACK re-read) — never written by the client.
      if (resolvedProductId) {
        let appliedStockVersion = stockVersionFromAck(ack);
        if (appliedStockVersion === undefined) {
          try {
            appliedStockVersion = await fetchAppliedStockVersion(
              resolvedProductId,
            );
          } catch {
            appliedStockVersion = undefined;
          }
        }
        if (appliedStockVersion !== undefined) {
          const stockVersion = appliedStockVersion;
          const productId = resolvedProductId;
          queryClient.setQueryData<MenuItem[]>(
            ["menuItems", branchId],
            (prev) =>
              prev?.map((i) =>
                i.id === productId
                  ? ({ ...i, stockVersion } as MenuItem & {
                      stockVersion: number;
                    })
                  : i,
              ),
          );
        }
      }
      setLedgerVersion((v) => v + 1);
      return {
        entry,
        cleared,
        stale: false,
        refreshed: decision.refreshed,
        posManaged: false,
      };
    },
    onSuccess: ({ cleared, stale, refreshed, posManaged }) => {
      if (stale) {
        // `server-error` means the shared row survived the clear: warn that
        // it may still be listed elsewhere instead of claiming it dropped.
        const copy = staleRetryToastCopy(cleared);
        if (copy.variant === "warning") {
          toast.warning(copy.title, { description: copy.description });
        } else {
          toast.info(copy.title, { description: copy.description });
        }
        return;
      }
      if (posManaged) {
        // Not a sync: nothing was pushed. Never claim the POS was updated.
        toast.info("Saved for online ordering.", {
          description:
            "Item availability is managed at the Petpooja POS. Toggle it there to change what the counter can sell — the sync row was cleared.",
        });
        return;
      }
      toast.success("Petpooja POS stock synced.", {
        description: refreshed
          ? "The recorded row was stale — the item's current stock state was pushed instead."
          : undefined,
      });
      if (cleared === "server-error") {
        // The POS took the toggle but the shared ledger row survived: say so
        // rather than let other tills keep showing a stale retry row in silence.
        toast.warning(
          "POS synced — other devices may still list this item briefly.",
          {
            description:
              "The sync ledger could not be cleared from this device. It clears on the next successful sync or refresh.",
          },
        );
      }
    },
    onError: (err) => {
      toast.error("POS sync NOT completed — the item stays listed below.", {
        description: err instanceof Error ? err.message : "Retry failed.",
      });
    },
  });

  const toggleCategoryAvailability = useMutation({
    mutationFn: async ({
      categoryId,
      isAvailable,
    }: {
      categoryId: string;
      isAvailable: boolean;
    }) => {
      assertOnlineForStockWrite();
      // No category docs exist (categories derive from items): hiding a
      // category 86s every item in it. Each item still pushes to Petpooja.
      if (!branchId) throw new Error("No branch selected");
      const snap = await getDocs(
        query(
          collection(db, "products"),
          where("branchId", "==", branchId),
          where("categoryId", "==", categoryId),
        ),
      );
      // Commit sequential <=400-write batches: one uncapped batch throws
      // past Firestore's 500-write limit and fails the whole toggle. Each
      // commit is its own transaction, so track the committed count — a
      // later failure must not claim nothing changed.
      let committedItems = 0;
      try {
        for (
          let offset = 0;
          offset < snap.docs.length;
          offset += CATEGORY_BATCH_SIZE
        ) {
          const chunk = snap.docs.slice(offset, offset + CATEGORY_BATCH_SIZE);
          const batch = writeBatch(db);
          chunk.forEach((d) => {
            batch.set(
              d.ref,
              {
                inStock: isAvailable,
                // F4: keep every flag the readers consume in sync (legacy docs
                // carried stale `available`/`isAvailable` values).
                isAvailable,
                available: isAvailable,
                // Re-enabling clears stale 86 metadata (see toggleAvailability).
                ...(isAvailable
                  ? {
                      disabledUntil: null,
                      eightSixDuration: null,
                      eightSixReason: null,
                    }
                  : {}),
                updatedAt: Timestamp.now(),
                // No lastSyncedAt: a category availability toggle is not a POS
                // catalog sync (see toggleAvailability).
              },
              { merge: true },
            );
          });
          await batch.commit();
          committedItems += chunk.length;
        }
      } catch (err) {
        throw new CategoryToggleWriteError(
          err instanceof Error ? err.message : "Firestore batch write failed.",
          committedItems,
          snap.docs.length,
          err,
        );
      }
      // The app truth for every item in the category just landed. The POS push
      // is per item and best-effort, so a partial fan-out is a real outcome:
      // each failure is persisted as its own divergence (same ledger the
      // single-item path uses) and the count is returned, never swallowed.
      let posFailed = 0;
      let posSkipped = 0;
      let deviceOnly = 0;
      for (const d of snap.docs) {
        const outcome = await pushStock(
          branchId,
          baseMenu.items,
          d.id,
          isAvailable,
        );
        const target = await trackPosPush(branchId, d.id, isAvailable, outcome);
        if (outcome.status === "failed") posFailed += 1;
        if (outcome.status === "skipped") posSkipped += 1;
        if (target === "device") deviceOnly += 1;
      }
      return { itemCount: snap.docs.length, posFailed, posSkipped, deviceOnly };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["menuItems", branchId] });
      if (result?.posFailed) {
        toast.warning(
          `${result.posFailed} of ${result.itemCount} items did not reach Petpooja POS.`,
          {
            description:
              result.deviceOnly > 0
                ? `The customer app has the new state. ${result.deviceOnly} item(s) are recorded on THIS device only — other tills will not see them until the server is reachable. Each failed item keeps a retry row in the menu screen.`
                : "The customer app has the new state. Every device at this outlet lists each failed item in the menu screen POS-sync panel with a retry.",
          },
        );
      }
    },
    onError: (err) => {
      // Sequential batches are NOT atomic across chunks: earlier commits may
      // already have landed. Refresh the menu so it shows the true state,
      // and use copy that never claims nothing changed unless tracked at 0.
      queryClient.invalidateQueries({ queryKey: ["menuItems", branchId] });
      const copy = categoryToggleFailureCopy(err);
      toast.error(copy.title, { description: copy.description });
    },
  });

  const createComboMeal = useMutation({
    mutationFn: async (comboData: {
      name: string;
      description: string;
      price: number;
      originalPrice: number;
      burgerIds: string[];
      sideIds: string[];
      drinkIds: string[];
    }) => {
      assertOnlineForStockWrite();
      if (!branchId) throw new Error("No branch selected");
      const comboId = `combo_${Date.now().toString(36)}`;
      const itemRef = doc(db, "products", comboId);

      // SEC-11 / cross-tenant catalogue injection: `restId` decides which
      // outlet's CUSTOMER menu a product appears in, and a branch role could
      // previously write any value here — planting an attacker-priced combo
      // in another outlet's menu. The client no longer sends it at all; the
      // server trigger `onComboProductCreatedStampRestId` derives it from the
      // caller's own branch secrets. The rules refuse a client-supplied restId
      // on the branch create arm.
      const componentIds = [
        ...(comboData.burgerIds ?? []),
        ...(comboData.sideIds ?? []),
        ...(comboData.drinkIds ?? []),
      ];
      // A combo is veg only when EVERY component's RAW product doc is
      // known-veg. Display-mapped MenuItem.isVeg defaults unknown diet to
      // true (badge fallback), so deriving from the cache labelled
      // unknown-diet combos VEG. Re-read the raw docs instead; a missing
      // doc, unreadable doc, or unknown/non-boolean diet field fails safe
      // to non-veg.
      const uniqueComponentIds = [...new Set(componentIds)];
      const rawById = new Map<string, unknown>();
      await Promise.all(
        uniqueComponentIds.map(async (id) => {
          try {
            const snap = await getDoc(doc(db, "products", id));
            if (snap.exists()) rawById.set(id, snap.data());
          } catch (err) {
            console.warn(
              `[useBranchMenu] Could not read component ${id} for combo veg check — treating diet as unknown (non-veg):`,
              err,
            );
          }
        }),
      );
      const isVeg = comboIsVegFromRawProducts(uniqueComponentIds, rawById);
      await setDoc(itemRef, {
        id: comboId,
        // Loop 6: NO fabricated petpoojaItemId — combos don't exist in
        // Petpooja, and a fake id in the shared id space risks 86ing an
        // unrelated POS item. pushStock skips docs without one (app-only 86).
        name: comboData.name,
        description: comboData.description,
        price: comboData.price,
        originalPrice: comboData.originalPrice,
        categoryId: "cat_combos",
        categoryName: "Combo Meals",
        branchId,
        inStock: true,
        isVeg,
        isCombo: true,
        comboComponents: {
          burgers: comboData.burgerIds,
          sides: comboData.sideIds,
          drinks: comboData.drinkIds,
        },
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["menuItems", branchId] });
    },
  });

  return {
    ...baseMenu,
    branchId,
    toggleAvailability,
    markItem86,
    toggleCategoryAvailability,
    createComboMeal,
    /** POS divergences for this outlet (server rows + offline fallback), newest first. */
    posSyncDivergences,
    /** POS item ids the server has not accepted — i.e. visible on this device only. */
    posSyncDeviceOnlyItemIds,
    /** Non-null when the outlet-wide listener is unavailable (see state docs). */
    posSyncListenerError,
    /** Re-push one diverged item to Petpooja and clear it everywhere on success. */
    retryPosSync,
  };
}
