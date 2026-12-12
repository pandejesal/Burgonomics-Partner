import { useState } from "react";
import { useMenu } from "@/hooks/useMenu";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { db } from "@/config/firebase";
import {
  collection,
  doc,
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
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import { fetchAppliedStockVersion } from "@/services/petpoojaSync";
import { toast } from "sonner";
import { usePosSyncDivergences } from "./usePosSyncDivergences";
import {
  clearPosStockDivergenceEverywhere,
  reportPosStockDivergence,
  type DivergenceSaveTarget,
  type PosSyncDivergence,
} from "../services/posSyncDivergence";
import type { EightSixDuration } from "../components/Instant86ingModal";
import type { MenuItem } from "@/types";

/** POS push outcome — 'skipped' (no POS identity) is NOT a failure. */
type StockPushStatus = "synced" | "skipped" | "failed";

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
 * for both apps). Availability changes also propagate to the physical
 * Petpooja POS best-effort — Firestore state is the instant UX either way.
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
  const branchId =
    branchIdOverride === undefined
      ? // "All Outlets" is a real selection, not "pick the first one". A
        // multi-outlet owner must choose an outlet before editing; only a
        // single-outlet account can safely default.
        selectedBranchId ||
        (user?.branchIds?.length === 1 ? user.branchIds[0] : null)
      : branchIdOverride;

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
    if (outcome.status === "failed" && outcome.petpoojaItemId) {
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
    if (outcome.status === "synced" && outcome.petpoojaItemId) {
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
        lastSyncedAt: Timestamp.now(),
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
      return { previous, itemId };
    },
    onError: (err, vars, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData<MenuItem[]>(
          ["menuItems", branchId],
          ctx.previous,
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
      // /unlinked items) is by design and stays silent.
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
   * Retry a listed POS divergence: re-calls the vendor push with the exact POS
   * item id and wanted state the failed attempt carried, then clears the SERVER
   * row so it disappears on every device at the outlet. A second failure keeps
   * it (attempts + 1, newest reason) so the row never disappears just because
   * someone pressed retry.
   *
   * The app truth is NOT re-written: Firestore already holds the state the
   * first attempt committed, so a retry can only converge the POS toward it.
   */
  const retryPosSync = useMutation({
    mutationFn: async (entry: PosSyncDivergence) => {
      if (!branchId) throw new Error("No branch selected");
      let ack: unknown;
      try {
        ack = await partnerFunctionsApi.toggle86Item({
          branchId,
          itemId: entry.itemId,
          inStock: entry.wantInStock,
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Petpooja POS refused the stock push.";
        // Counted server-side: a retry that failed is still a divergence, and
        // `attemptedAtMs` is what stops a replayed report double-counting it.
        const target = await reportPosStockDivergence({
          branchId,
          itemId: entry.itemId,
          // A row recorded by another device may carry no productId; never
          // invent one from the POS id (the panel would look up a wrong name).
          ...(entry.productId ? { productId: entry.productId } : {}),
          wantInStock: entry.wantInStock,
          lastError: message,
          attemptedAtMs: Date.now(),
        });
        if (target === "device") setLedgerVersion((v) => v + 1);
        throw new Error(`POS sync still failing — ${message}`, { cause: err });
      }
      const cleared = await clearPosStockDivergenceEverywhere({
        branchId,
        itemId: entry.itemId,
        ...(entry.productId ? { productId: entry.productId } : {}),
      });
      // Successful retry: reflect the SERVER's stockVersion locally (ACK
      // payload first, else a post-ACK re-read) — never written by the client.
      if (entry.productId) {
        let appliedStockVersion = stockVersionFromAck(ack);
        if (appliedStockVersion === undefined) {
          try {
            appliedStockVersion = await fetchAppliedStockVersion(
              entry.productId,
            );
          } catch {
            appliedStockVersion = undefined;
          }
        }
        if (appliedStockVersion !== undefined) {
          const stockVersion = appliedStockVersion;
          const productId = entry.productId;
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
      return { entry, cleared };
    },
    onSuccess: ({ cleared }) => {
      toast.success("Petpooja POS stock synced.");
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
      const batch = writeBatch(db);
      snap.docs.forEach((d) => {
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
            lastSyncedAt: Timestamp.now(),
          },
          { merge: true },
        );
      });
      await batch.commit();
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
      // The batch is atomic: a rejection means NO item in the category moved.
      toast.error("Could not update the category — no items were changed.", {
        description:
          err instanceof Error ? err.message : "Firestore batch write failed.",
      });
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
      // A combo is veg only when EVERY selected component is known-veg.
      // Unknown ids (stale/foreign catalogue) fail safe to non-veg rather
      // than inheriting the old hardcoded `isVeg: true`.
      const catalogById = new Map<string, MenuItem>();
      for (const item of queryClient.getQueryData<MenuItem[]>([
        "menuItems",
        branchId,
      ]) ?? []) {
        catalogById.set(item.id, item);
      }
      for (const item of baseMenu.items ?? []) {
        catalogById.set(item.id, item);
      }
      const isVeg =
        componentIds.length > 0 &&
        componentIds.every((id) => {
          const item = catalogById.get(id);
          return item !== undefined && (item.isVeg ?? item.veg) === true;
        });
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
