/**
 * POS stock-push divergence ledger (device-local).
 *
 * The 86 flow is Firestore-first: the customer app stops selling the item the
 * moment the product write lands, and the Petpooja push is best-effort after
 * it. That ordering is right — the app truth must not wait on a vendor — but it
 * left a silent divergence: a failed push (vendor 5xx, expired token, outlet
 * offline) produced one toast, and the physical POS kept selling an item the
 * kitchen had 86'd. Nothing recorded that the two systems disagreed.
 *
 * This module is that record. A failed push is written here (per outlet), the
 * menu screen renders it as a sticky "POS out of sync" row with a Retry that
 * re-calls `toggle86Item`, and a successful retry — or any later successful
 * push of the same product — clears the row.
 *
 * Why localStorage and not Firestore: the POS push is a client call, nothing
 * server-side observes its failure, and the repo's existing KDS bump outbox
 * (see `useKDSRealtimeStream`) already uses this device-local pattern. It needs
 * no new collection, rules arm or composite index. The trade-off is explicit:
 * the record is per device, so the banner says "this device".
 */

/** One product whose POS stock state disagrees with the app. */
export interface PendingPosStockPush {
  /** Outlet the push belongs to. */
  branchId: string;
  /** Firestore `products` doc id — the row the retry control belongs to. */
  productId: string;
  /** Petpooja item id; the only id the vendor understands. */
  petpoojaItemId: string;
  /** The state the POS must end up in when the retry succeeds. */
  inStock: boolean;
  /** When the divergence was first seen (epoch ms). */
  queuedAt: number;
  /** How many retries have failed since (0 = never retried). */
  attempts: number;
  /** Last vendor/transport error, shown verbatim to staff. */
  lastError?: string;
}

const STORAGE_PREFIX = 'burgonomics.partner.posSyncPending.';

/** Storage key for one outlet's divergence ledger. */
export function posSyncPendingKey(branchId: string): string {
  return `${STORAGE_PREFIX}${branchId}`;
}

/**
 * `window.localStorage`, or null where it does not exist or throws (SSR, a
 * privacy mode that blocks storage, the node test env). A missing store must
 * degrade to "no record kept", never throw inside a mutation.
 */
function storage(): Storage | null {
  try {
    const candidate = (globalThis as { localStorage?: Storage }).localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

function isPendingPosStockPush(value: unknown): value is PendingPosStockPush {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.branchId === 'string' &&
    row.branchId.length > 0 &&
    typeof row.productId === 'string' &&
    row.productId.length > 0 &&
    typeof row.petpoojaItemId === 'string' &&
    row.petpoojaItemId.length > 0 &&
    typeof row.inStock === 'boolean' &&
    typeof row.queuedAt === 'number' &&
    Number.isFinite(row.queuedAt) &&
    typeof row.attempts === 'number' &&
    Number.isFinite(row.attempts)
  );
}

/**
 * Parse a stored ledger. Malformed entries are dropped, never repaired into a
 * guess: a fabricated pending row would send a Retry at a product that does not
 * exist, and a mistyped `inStock` would re-enable (or 86) the wrong state.
 */
export function readPendingPosStockPushes(raw: string | null): PendingPosStockPush[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isPendingPosStockPush).map((row) => ({
    branchId: row.branchId,
    productId: row.productId,
    petpoojaItemId: row.petpoojaItemId,
    inStock: row.inStock,
    queuedAt: row.queuedAt,
    attempts: row.attempts,
    ...(typeof row.lastError === 'string' ? { lastError: row.lastError } : {}),
  }));
}

/** The persisted ledger for one outlet (empty when nothing is stored). */
export function loadPendingPosStockPushes(branchId: string): PendingPosStockPush[] {
  const store = storage();
  if (!store) return [];
  try {
    return readPendingPosStockPushes(store.getItem(posSyncPendingKey(branchId)));
  } catch {
    return [];
  }
}

function persist(branchId: string, entries: PendingPosStockPush[]): PendingPosStockPush[] {
  const store = storage();
  if (!store) return entries;
  try {
    if (entries.length === 0) store.removeItem(posSyncPendingKey(branchId));
    else store.setItem(posSyncPendingKey(branchId), JSON.stringify(entries));
  } catch {
    // Storage full or blocked: the caller still gets the in-memory list so the
    // banner can show the divergence for this session.
  }
  return entries;
}

export interface PosStockDivergenceInput {
  branchId: string;
  productId: string;
  petpoojaItemId: string;
  inStock: boolean;
  lastError?: string;
  /** Injectable clock for tests. */
  now?: number;
}

/**
 * Record (or refresh) a divergence and return the outlet's new ledger.
 * Re-recording the same product keeps its original `queuedAt` — the divergence
 * began then — and only updates the wanted state and the last error.
 */
export function recordPosStockDivergence(input: PosStockDivergenceInput): PendingPosStockPush[] {
  const now = input.now ?? Date.now();
  const current = loadPendingPosStockPushes(input.branchId);
  const existing = current.find((row) => row.productId === input.productId);
  const entry: PendingPosStockPush = {
    branchId: input.branchId,
    productId: input.productId,
    petpoojaItemId: input.petpoojaItemId,
    inStock: input.inStock,
    queuedAt: existing?.queuedAt ?? now,
    attempts: existing?.attempts ?? 0,
    ...(input.lastError ? { lastError: input.lastError } : {}),
  };
  const next = [entry, ...current.filter((row) => row.productId !== input.productId)];
  return persist(input.branchId, next);
}

/** A retry failed: keep the row, count the attempt and keep the newest reason. */
export function notePosStockRetryFailure(
  branchId: string,
  productId: string,
  message: string,
): PendingPosStockPush[] {
  const current = loadPendingPosStockPushes(branchId);
  const next = current.map((row) =>
    row.productId === productId
      ? { ...row, attempts: row.attempts + 1, lastError: message }
      : row,
  );
  return persist(branchId, next);
}

/** The POS accepted the push (retry or a later toggle): drop the row. */
export function clearPosStockDivergence(
  branchId: string,
  productId: string,
): PendingPosStockPush[] {
  const current = loadPendingPosStockPushes(branchId);
  const next = current.filter((row) => row.productId !== productId);
  return persist(branchId, next);
}
