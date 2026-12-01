/**
 * Realtime POS-stock divergences for one outlet.
 *
 * The row is server-owned (see `../services/posSyncDivergence`): a listener on
 * `pos_sync_divergences` filtered to the outlet keeps EVERY device at that
 * outlet in step — a push that failed on the KDS tablet is a retry row on all
 * three tills, without a reload and without staff noticing it themselves.
 *
 * The device ledger is the offline fallback: when a report could not reach the
 * server (or the listener itself is denied/unavailable), the rows this device
 * knows about are still shown with the same retry affordance, and they drop out
 * once a server row for the same item arrives.
 *
 * Deliberate shape of the state:
 *  - the listener state carries the outlet it belongs to, so switching outlets
 *    cannot flash the previous outlet's rows (they are gated at read time
 *    instead of being cleared with a synchronous setState in an effect);
 *  - the fallback is DERIVED from localStorage (memoised on branch + refresh
 *    key), not mirrored into state: a one-shot read of an external store needs
 *    no effect, and recording a divergence never re-subscribes the listener
 *    (a category fan-out records one row per failed item).
 */

import { useEffect, useMemo, useState } from 'react';
import {
  deviceOnlyItemIds,
  mergeDivergences,
  subscribePosSyncDivergences,
  type PosSyncDivergence,
} from '../services/posSyncDivergence';
import { loadPendingPosStockPushes } from '../services/posSyncPending';

export interface PosSyncDivergenceState {
  /** Server rows for the outlet, merged with this device's offline fallback. */
  divergences: PosSyncDivergence[];
  /**
   * POS item ids whose only record is this device's fallback ledger. Non-empty
   * means the list is NOT outlet-wide, so the panel must not claim that it is.
   */
  deviceOnlyItemIds: Set<string>;
  /**
   * Why the outlet-wide view is unavailable (listener denied, missing index,
   * transport). Non-null means the list may be showing device-local rows only.
   */
  listenerError: string | null;
}

interface ListenerState {
  /** Outlet these rows/errors were delivered for. */
  branchId: string | null;
  rows: PosSyncDivergence[];
  error: string | null;
}

const EMPTY_LISTENER_STATE: ListenerState = { branchId: null, rows: [], error: null };

/**
 * @param branchId outlet whose ledger to watch; no subscription when null.
 * @param refreshKey bump to re-read the device fallback after a local write
 *   (the fallback lives in localStorage, which React cannot observe).
 */
export function usePosSyncDivergences(
  branchId: string | null,
  refreshKey = 0,
): PosSyncDivergenceState {
  const [listener, setListener] = useState<ListenerState>(EMPTY_LISTENER_STATE);

  useEffect(() => {
    if (!branchId) return;

    return subscribePosSyncDivergences(branchId, {
      onRows: (rows) => setListener({ branchId, rows, error: null }),
      onError: (error) => {
        // Not silent: the panel says the outlet-wide view is unavailable and
        // keeps whatever this device knows.
        console.warn('[usePosSyncDivergences] listener failed:', error.message);
        setListener((previous) => ({
          branchId,
          // Keep the rows already delivered for THIS outlet; drop another
          // outlet's rows so a failed switch cannot show the wrong store's POS.
          rows: previous.branchId === branchId ? previous.rows : [],
          error: error.message,
        }));
      },
    });
  }, [branchId]);

  // Device fallback: read on render, re-read when the outlet changes or a local
  // write bumps `refreshKey`. Never the source of truth — see mergeDivergences.
  const deviceRows = useMemo(() => {
    // `refreshKey` is not READ here: it is the cache-buster that re-reads this
    // external store (localStorage) after a local write. Referenced so the
    // dependency is intentional rather than an oversight.
    void refreshKey;
    return branchId ? loadPendingPosStockPushes(branchId) : [];
  }, [branchId, refreshKey]);

  const serverRows = listener.branchId === branchId ? listener.rows : [];
  const listenerError = listener.branchId === branchId ? listener.error : null;

  return {
    divergences: mergeDivergences(serverRows, deviceRows),
    // Provenance, kept separate from the merged list: the panel needs to know
    // whether everything it is showing reached the server (see MenuPage copy).
    deviceOnlyItemIds: deviceOnlyItemIds(serverRows, deviceRows),
    listenerError,
  };
}
