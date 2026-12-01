/**
 * POS-stock divergence ledger — SERVER-BACKED (the record every device reads).
 *
 * A Petpooja stock push is best-effort: the customer app stops selling an item
 * the moment the product write lands, and the vendor push happens after it. When
 * that push fails the app and the physical POS disagree, and this collection
 * (`pos_sync_divergences`, one row per outlet + POS item) is where the
 * disagreement is recorded.
 *
 * Why the server and not the device
 * ---------------------------------
 * The previous ledger was `localStorage`, so a divergence was visible only on
 * the till that happened to make the failed call. The other two tills, the KDS
 * tablet and the owner's phone at the same outlet kept silently selling — or
 * hiding — the item, and only that one device offered a retry. A row here is
 * read by every device at the outlet.
 *
 * Who writes it
 * -------------
 * The server, and only the server. `firestore.rules` denies every client
 * create/update/delete on this collection and grants staff a branch-scoped
 * read; the writes go through POST /pos-sync/divergences/report and
 * /pos-sync/divergences/resolve. A forged row would aim a staff "retry" at an
 * arbitrary POS item, so the client never gets a write path.
 *
 * Offline behaviour
 * -----------------
 * The device ledger (`./posSyncPending`) is kept as an OFFLINE FALLBACK: when
 * the report call cannot reach the server, the row is written locally so the
 * till still shows the disagreement, and the same row is removed from the
 * device once the server accepts it.
 */

import {
  collection,
  onSnapshot,
  orderBy,
  query,
  where,
  type QueryDocumentSnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import { db } from '@/config/firebase';
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';
import {
  clearPosStockDivergence,
  recordPosStockDivergence,
  notePosStockRetryFailure,
  type PendingPosStockPush,
} from './posSyncPending';

/** Top-level collection; mirrors the server constant. */
export const POS_SYNC_DIVERGENCES_COLLECTION = 'pos_sync_divergences';

/** One row of the server ledger, as this app consumes it. */
export interface PosSyncDivergence {
  /** Outlet the divergence belongs to. */
  branchId: string;
  /** Petpooja item id — the id a retry re-pushes. */
  itemId: string;
  /** Firestore `products` doc id, for menu-name rendering only. */
  productId?: string;
  /** The state the POS must end up in. */
  wantInStock: boolean;
  /** Failed retries counted server-side (0 = never retried). */
  attempts: number;
  /** Newest vendor/transport error, shown verbatim to staff. */
  lastError?: string;
  /** Server `updatedAt` in epoch ms (sort key, newest first). */
  updatedAtMs: number;
}

/** Deterministic doc id; mirrors `posSyncDivergenceDocId` in functions. */
export function posSyncDivergenceDocId(branchId: string, itemId: string): string {
  return `${branchId}_${itemId}`;
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  // Firestore Timestamp / serverTimestamp placeholder.
  if (value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = Number((value as { toMillis: () => number }).toMillis());
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * Validates one server row. Malformed rows are DROPPED, never repaired: a
 * fabricated row would put a retry button in front of staff that pushes an
 * unknown POS id, and a mistyped `wantInStock` would re-enable — or 86 — the
 * wrong state at the till. Same fail-closed stance the device ledger takes.
 */
export function normalizePosSyncDivergence(value: unknown): PosSyncDivergence | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.branchId !== 'string' || row.branchId.length === 0) return null;
  if (typeof row.itemId !== 'string' || row.itemId.length === 0) return null;
  if (typeof row.wantInStock !== 'boolean') return null;
  const attempts = finiteNumber(row.attempts);
  if (attempts === null) return null;
  const updatedAtMs = finiteNumber(row.updatedAt) ?? 0;
  return {
    branchId: row.branchId,
    itemId: row.itemId,
    wantInStock: row.wantInStock,
    attempts,
    updatedAtMs,
    ...(typeof row.productId === 'string' && row.productId.length > 0
      ? { productId: row.productId }
      : {}),
    ...(typeof row.lastError === 'string' && row.lastError.length > 0
      ? { lastError: row.lastError }
      : {}),
  };
}

/** Snapshot documents → rows, dropping anything unreadable. */
export function divergencesFromDocs(
  docs: ReadonlyArray<{ data: () => unknown }>,
): PosSyncDivergence[] {
  const rows: PosSyncDivergence[] = [];
  for (const doc of docs) {
    const row = normalizePosSyncDivergence(doc.data());
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Rows the outlet's devices subscribe to. The `where(branchId ==)` equality is
 * what the Firestore rule can prove for a LIST (`ownsBranch(resource.data
 * .branchId)`), and the ordered field is what the composite index covers —
 * without one the listener raises FAILED_PRECONDITION and the panel would never
 * appear.
 */
export function posSyncDivergenceQuery(branchId: string) {
  return query(
    collection(db, POS_SYNC_DIVERGENCES_COLLECTION),
    where('branchId', '==', branchId),
    orderBy('updatedAt', 'desc'),
  );
}

export interface DivergenceSubscriptionHandlers {
  onRows: (rows: PosSyncDivergence[]) => void;
  /** Listener failure (rules, index, transport). Never silent: the caller keeps
   * the device fallback visible and can say why the outlet-wide view is stale. */
  onError: (error: Error) => void;
}

/**
 * Realtime subscription for one outlet. Returns an unsubscribe function; the
 * caller unsubscribes on branch change/unmount.
 */
export function subscribePosSyncDivergences(
  branchId: string,
  handlers: DivergenceSubscriptionHandlers,
): Unsubscribe {
  return onSnapshot(
    posSyncDivergenceQuery(branchId),
    (snapshot) => {
      const docs = snapshot.docs as ReadonlyArray<QueryDocumentSnapshot>;
      handlers.onRows(
        divergencesFromDocs(docs).filter((row) => row.branchId === branchId),
      );
    },
    (error) => handlers.onError(error instanceof Error ? error : new Error(String(error))),
  );
}

/** Device-ledger row → the shape the UI renders, for the offline fallback. */
export function divergenceFromPending(pending: PendingPosStockPush): PosSyncDivergence {
  return {
    branchId: pending.branchId,
    itemId: pending.petpoojaItemId,
    productId: pending.productId,
    wantInStock: pending.inStock,
    attempts: pending.attempts,
    updatedAtMs: pending.queuedAt,
    ...(pending.lastError ? { lastError: pending.lastError } : {}),
  };
}

/**
 * Server rows plus any device row the server does not (yet) know about.
 *
 * A device row for an item the server already lists is dropped: the server row
 * is the record, and showing both would give staff two retry buttons for one
 * divergence. Device-only rows survive a failed/offline report so the till still
 * tells the truth about what it saw.
 */
export function mergeDivergences(
  serverRows: readonly PosSyncDivergence[],
  deviceRows: readonly PendingPosStockPush[],
): PosSyncDivergence[] {
  const known = new Set(serverRows.map((row) => row.itemId));
  const fallback = deviceRows
    .filter((row) => !known.has(row.petpoojaItemId))
    .map(divergenceFromPending);
  return [...serverRows, ...fallback].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

/**
 * POS item ids whose ONLY record is this device's ledger — i.e. the server has
 * not accepted them (offline report, or the endpoint is not deployed yet).
 *
 * Merging drops the distinction between a row the whole outlet can see and a row
 * that exists on one till; the panel must not claim outlet-wide coverage while
 * it is showing a device-only row, so provenance is surfaced separately instead
 * of being inferred by the view from `divergences` alone.
 */
export function deviceOnlyItemIds(
  serverRows: readonly PosSyncDivergence[],
  deviceRows: readonly PendingPosStockPush[],
): Set<string> {
  const onServer = new Set(serverRows.map((row) => row.itemId));
  const deviceOnly = new Set<string>();
  for (const row of deviceRows) {
    if (!onServer.has(row.petpoojaItemId)) deviceOnly.add(row.petpoojaItemId);
  }
  return deviceOnly;
}

export interface ReportDivergenceInput {
  branchId: string;
  /** Petpooja item id. */
  itemId: string;
  /**
   * Firestore products doc id, for the device fallback row and the menu name.
   * Omitted when the writer does not know it (a row another client recorded):
   * a POS item id is NOT a product id, so it is never sent as one.
   */
  productId?: string;
  wantInStock: boolean;
  lastError?: string;
  /** Epoch ms of a FAILED RETRY; omitted for the first failed push. */
  attemptedAtMs?: number;
}

/** Where a reported divergence actually landed. */
export type DivergenceSaveTarget = 'server' | 'device';

/** Key the device fallback row under the product id, or the POS id if unknown. */
function deviceLedgerProductKey(input: ReportDivergenceInput): string {
  return input.productId ?? input.itemId;
}

/**
 * Records a divergence server-first so EVERY device at the outlet sees it.
 *
 * If the server cannot be reached the row is written to the device ledger
 * instead — the till must still show that the POS is stale, and that local row
 * is dropped as soon as the server accepts a later report for the same item.
 */
export async function reportPosStockDivergence(
  input: ReportDivergenceInput,
): Promise<DivergenceSaveTarget> {
  const ledgerKey = deviceLedgerProductKey(input);
  try {
    await partnerFunctionsApi.reportPosStockDivergence({
      branchId: input.branchId,
      itemId: input.itemId,
      ...(input.productId ? { productId: input.productId } : {}),
      wantInStock: input.wantInStock,
      ...(input.lastError ? { lastError: input.lastError } : {}),
      ...(input.attemptedAtMs !== undefined ? { attemptedAtMs: input.attemptedAtMs } : {}),
    });
    // The server row supersedes any local copy of the same divergence.
    clearPosStockDivergence(input.branchId, ledgerKey);
    return 'server';
  } catch (error) {
    // Offline fallback ONLY: the local ledger keeps this device's view of the
    // disagreement. It is not a substitute for the server row — other tills will
    // not see it until the report reaches the server — and the caller says so.
    console.warn(
      '[posSyncDivergence] report failed — keeping a device-local fallback:',
      error instanceof Error ? error.message : error,
    );
    if (input.attemptedAtMs !== undefined) {
      // A failed RETRY: the row may exist only server-side (this device never
      // wrote it), so upsert the fallback first — notePosStockRetryFailure only
      // re-counts an existing row.
      recordPosStockDivergence({
        branchId: input.branchId,
        productId: ledgerKey,
        petpoojaItemId: input.itemId,
        inStock: input.wantInStock,
        ...(input.lastError ? { lastError: input.lastError } : {}),
      });
      notePosStockRetryFailure(
        input.branchId,
        ledgerKey,
        input.lastError ?? 'Retry failed.',
      );
    } else {
      recordPosStockDivergence({
        branchId: input.branchId,
        productId: ledgerKey,
        petpoojaItemId: input.itemId,
        inStock: input.wantInStock,
        ...(input.lastError ? { lastError: input.lastError } : {}),
      });
    }
    return 'device';
  }
}

/** Outcome of clearing a divergence after the POS accepted the push. */
export type DivergenceClearTarget = 'server' | 'device' | 'server-error';

/**
 * Clears a divergence once the POS accepted the push.
 *
 * The device copy is always dropped: the vendor took the toggle, so no local
 * trace may outlive it. A failed server clear is reported, not swallowed — the
 * row then lingers on the other devices until the next clear/listener cycle, and
 * the caller tells staff instead of pretending the ledger is clean.
 */
export async function clearPosStockDivergenceEverywhere(input: {
  branchId: string;
  /** Petpooja item id. */
  itemId: string;
  /** Firestore products doc id of the device-fallback row (see reportPosStockDivergence). */
  productId?: string;
}): Promise<DivergenceClearTarget> {
  clearPosStockDivergence(input.branchId, input.productId ?? input.itemId);
  try {
    await partnerFunctionsApi.resolvePosStockDivergence({
      branchId: input.branchId,
      itemId: input.itemId,
    });
    return 'server';
  } catch (error) {
    console.warn(
      '[posSyncDivergence] POS accepted the push but the server ledger could not be cleared:',
      error instanceof Error ? error.message : error,
    );
    return 'server-error';
  }
}
