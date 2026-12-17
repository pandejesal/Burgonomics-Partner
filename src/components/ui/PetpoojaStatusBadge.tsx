import React, { useState, useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { isManualMenuSyncCurrent, useGuardedManualMenuSync } from '@/hooks/useMenu';
import { useAuthStore } from '@/stores/authStore';
import { canSyncPetpoojaMenu, MENU_SYNC_DENIED_COPY } from '@/services/petpoojaMenuSyncRoles';
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';

interface PetpoojaStatusBadgeProps {
  branchId: string;
  onSyncComplete?: () => void;
}

export type PetpoojaBadgeStatus =
  | 'online'
  | 'syncing'
  | 'error'
  | 'unknown'
  | 'not_linked'
  | 'degraded'
  | 'stale';

// Loop 58/120: pure status→label/color map. The badge used to mount as
// 'online'/'Live' with a 'Just now' timestamp it never measured — every
// header render asserted a live POS link with zero verification. It now
// mounts 'unknown' until a real sync succeeds or fails.
export function petpoojaBadgeMeta(status: PetpoojaBadgeStatus): {
  label: string;
  dot: string;
} {
  switch (status) {
    case 'online':
      return { label: 'Live', dot: 'bg-emerald-500' };
    case 'syncing':
      return { label: 'Syncing', dot: 'bg-amber-500' };
    case 'degraded':
      return { label: 'Degraded', dot: 'bg-amber-500' };
    case 'stale':
      return { label: 'Stale', dot: 'bg-amber-500' };
    case 'error':
      return { label: 'Sync failed', dot: 'bg-rose-500' };
    case 'not_linked':
      return { label: 'Not linked', dot: 'bg-rose-500' };
    case 'unknown':
    default:
      return { label: 'Unknown', dot: 'bg-zinc-500' };
  }
}

/** Server status payload as the badge consumes it (new fields optional). */
export interface PetpoojaServerStatusLike {
  linked?: boolean | null;
  lastSyncStatus?: 'success' | 'failed' | string | null;
  /** Raw latest-row status when a backend provides it (RUNNING/PENDING). */
  status?: string | null;
  syncState?: 'ok' | 'degraded' | 'failed' | 'unknown' | string | null;
  simulated?: boolean | null;
  syncReadFailed?: boolean | null;
  catalogueReady?: boolean | null;
  availabilityWarning?: string | null;
  skippedPruneReason?: string | null;
  isStale?: boolean | null;
  degradedReasons?: string[];
}

function hasDegradedSignal(s: {
  syncState?: string | null;
  catalogueReady?: boolean | null;
  availabilityWarning?: string | null;
  skippedPruneReason?: string | null;
  degradedReasons?: string[];
}): boolean {
  return (
    s.syncState === 'degraded' ||
    s.catalogueReady === false ||
    Boolean(s.availabilityWarning) ||
    Boolean(s.skippedPruneReason) ||
    (Array.isArray(s.degradedReasons) && s.degradedReasons.length > 0)
  );
}

/**
 * Pure mapping from the durable server status to a badge state. A failed
 * sync-log read is `unknown` (with `syncReadFailed`), never `not_linked`
 * and never "never synced"; a degraded or stale COMPLETED sync is amber,
 * never emerald Live. Legacy payloads without the new fields map exactly
 * as before (success → online, failed → error).
 */
export function petpoojaBadgeStatusForServerStatus(
  result: PetpoojaServerStatusLike
): PetpoojaBadgeStatus {
  if (result.linked === false) return 'not_linked';
  if (result.syncReadFailed) return 'unknown';
  // RUNNING/PENDING before degraded: the server derives syncState "unknown"
  // + degradedReasons ["sync_in_progress"] for an in-flight sync, and a raw
  // status spelling may also arrive — either way this is syncing, not a
  // degraded completed sync and not Live.
  const rawStatus = String(result.status ?? result.lastSyncStatus ?? result.syncState ?? '').toUpperCase();
  if (
    rawStatus === 'RUNNING' ||
    rawStatus === 'PENDING' ||
    (Array.isArray(result.degradedReasons) && result.degradedReasons.includes('sync_in_progress'))
  ) {
    return 'syncing';
  }
  if (result.lastSyncStatus === 'failed' || result.syncState === 'failed') return 'error';
  // A simulated (mock) sync never relayed to the POS — it is not proof of a
  // live link, so it reads degraded, never Live/online.
  if (result.simulated === true) return 'degraded';
  if (hasDegradedSignal(result)) return 'degraded';
  if (result.isStale) return 'stale';
  if (result.lastSyncStatus === 'success' || result.syncState === 'ok') return 'online';
  return 'unknown';
}

/** Manual-sync result as consumed from `syncPetpoojaMenuForBranch`. */
export interface PetpoojaManualSyncResultLike {
  itemsSynced?: number | null;
  itemCount?: number | null;
  catalogueReady?: boolean | null;
  availabilityWarning?: string | null;
  syncState?: string | null;
  simulated?: boolean | null;
  error?: string | null;
  degradedReasons?: string[];
  skippedPruneReason?: string | null;
}

/**
 * Pure mapping from a finished manual sync to a badge state. Zero items or
 * a not-ready catalogue must never force `online`: the ingest finishing is
 * not proof anything is orderable. Legacy results (counts only, no
 * readiness fields) keep the old behaviour when items were written.
 */
export function petpoojaBadgeStatusForManualSync(
  result: PetpoojaManualSyncResultLike | null | undefined
): PetpoojaBadgeStatus {
  if (result?.syncState === 'failed' || result?.error) return 'error';
  // Simulated (mock) ingest: nothing was relayed to the POS, so a finished
  // mock run is degraded evidence at best — never Live.
  if (result?.simulated === true) return 'degraded';
  const items =
    typeof result?.itemsSynced === 'number'
      ? result.itemsSynced
      : typeof result?.itemCount === 'number'
        ? result.itemCount
        : null;
  if (hasDegradedSignal(result ?? {}) || items === 0) return 'degraded';
  return 'online';
}

/**
 * A 409 (a sync is already in flight / stale state) or 503 (status service
 * unavailable) is not proof the link failed — it is unknown. Anything else
 * keeps the honest `error` state. Duck-typed on the HTTP status so network
 * errors and plain Errors classify by their failure, not their type.
 */
export function petpoojaBadgeStatusForSyncError(err: unknown): PetpoojaBadgeStatus {
  const status = (err as { status?: unknown } | null | undefined)?.status;
  if (status === 409 || status === 503) return 'unknown';
  return 'error';
}

export const PetpoojaStatusBadge: React.FC<PetpoojaStatusBadgeProps> = ({
  branchId,
  onSyncComplete,
}) => {
  const { user } = useAuthStore();
  const syncPetpooja = useGuardedManualMenuSync(branchId);
  // The server refuses POST /petpooja/syncMenu for anything outside
  // brand_owner/developer/regional_manager/branch_owner, so offering the
  // refresh icon to (say) branch_staff only produced a 403 that looked like a
  // POS outage. The gate is mirrored client-side; the server rule is unchanged.
  const maySync = canSyncPetpoojaMenu(user?.role);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState<string>('Not checked');
  const [status, setStatus] = useState<PetpoojaBadgeStatus>('unknown');

  useEffect(() => {
    let active = true;
    setStatus('unknown');
    setLastSyncTime('Not checked');
    if (!branchId) return undefined;
    void partnerFunctionsApi
      .getPetpoojaStatus(branchId)
      .then((result) => {
        if (!active) return;
        if (!result.linked) {
          setStatus('not_linked');
          setLastSyncTime('Not linked');
          return;
        }
        // The sync-log read failed server-side: the link truth stands, but
        // the sync state is unavailable — unknown, never "never synced".
        if (result.syncReadFailed) {
          setStatus('unknown');
          setLastSyncTime('Sync status unavailable');
          return;
        }
        setLastSyncTime(
          result.lastSyncAt
            ? new Date(result.lastSyncAt).toLocaleString([], {
                day: '2-digit',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
              })
            : 'Never synced'
        );
        setStatus(petpoojaBadgeStatusForServerStatus(result));
      })
      .catch((err) => {
        console.error('[Petpooja status] fetch failed:', err);
        if (active) setStatus('unknown');
      });
    return () => {
      active = false;
    };
  }, [branchId, user?.id, user?.role]);

  // Loop 58/120: no timer pulse — the old 60s interval rewrote the
  // "last sync" timestamp to now() without syncing, so an unverified or
  // long-stale link always looked freshly checked. The timestamp now only
  // updates on real sync outcomes below.
  const handleManualSync = async () => {
    try {
      setSyncing(true);
      setStatus('syncing');
      const outcome = await syncPetpooja.mutateAsync();
      if (!isManualMenuSyncCurrent(outcome)) {
        setStatus('unknown');
        return;
      }
      // A finished ingest is not proof of an orderable catalogue: zero
      // items or a degraded readiness verdict renders amber Degraded,
      // never emerald Live.
      const manualStatus = petpoojaBadgeStatusForManualSync(
        (outcome as { result?: PetpoojaManualSyncResultLike }).result
      );
      setStatus(manualStatus);
      if (manualStatus !== 'error') {
        setLastSyncTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      }
      if (onSyncComplete && manualStatus !== 'error') onSyncComplete();
    } catch (err) {
      console.error('Petpooja sync failed:', err);
      // 409/503 and other read/availability failures are unknown, not a
      // proven sync failure — and never "Not linked".
      setStatus(petpoojaBadgeStatusForSyncError(err));
    } finally {
      setSyncing(false);
    }
  };

  const meta = petpoojaBadgeMeta(status);
  // Phone widths used to hide the "Petpooja POS:" identity (`hidden lg:inline`)
  // and leave a bare "UNKNOWN" pill that read exactly like an unknown *role*
  // badge in the same header. The brand now stays visible at every breakpoint,
  // and the chip carries one complete accessible name instead of relying on
  // desktop-only text.
  // Each state gets its own honest clause; only a completed sync may name a
  // clock time, so 'syncing'/'fallback' never borrow one.
  const statusDescription = (() => {
    switch (status) {
      case 'online':
        return `synced at ${lastSyncTime}`;
      case 'degraded':
        return 'last sync completed with warnings';
      case 'stale':
        return 'last sync is old — re-sync to verify';
      case 'syncing':
        return 'sync in progress';
      case 'error':
        return 'last sync attempt failed';
      case 'not_linked':
        return 'no Petpooja outlet is linked';
      case 'unknown':
      default:
        return 'not verified yet';
    }
  })();
  const accessibleLabel = `Petpooja POS: ${meta.label} — ${statusDescription}`;
  // Only a role that may sync is told to tap the icon; the refusal path must
  // not point at a control it does not render.
  const statusHint = !maySync
    ? 'POS link not verified yet — a manager can sync the Petpooja catalog'
    : status === 'not_linked'
      ? 'This outlet has no Petpooja outlet id — link it in Store Network, then sync'
      : 'POS link not verified yet — tap the sync icon to verify';

  return (
    // Bounded reflow at narrow widths with large root text: `shrink-0` plus
    // `space-x-*` kept the chip on one unbreakable line, so at 320px CSS px
    // with 200% root text it measured 400px inside a ~272px content box and
    // pushed the document to 424px in real Brave. It now wraps and is capped
    // to the row width. Nothing is truncated, hidden, or shrunk: the full
    // identity, the honest state and the 44px target all stay.
    <div
      role="status"
      aria-label={accessibleLabel}
      className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 bg-surface/80 border border-border px-2 sm:px-2.5 py-1.5 rounded-full text-xs text-white">
      <span className="flex h-2 w-2 shrink-0 relative">
        <span
          className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${petpoojaBadgeMeta(status).dot}`}
        />
        <span
          className={`relative inline-flex rounded-full h-2 w-2 ${petpoojaBadgeMeta(status).dot}`}
        />
      </span>

      <span className="min-w-0 font-medium text-zinc-300">Petpooja POS:</span>
      <span
        className="min-w-0 font-semibold uppercase tracking-wider text-[10px] text-zinc-300"
        title={
          status === 'unknown' || status === 'not_linked' || status === 'degraded' || status === 'stale'
            ? statusHint
            : undefined
        }
      >
        {meta.label}
      </span>

      <span className="text-zinc-500 hidden xl:inline text-[11px]">({lastSyncTime})</span>

      {maySync ? (
        <button
          type="button"
          onClick={handleManualSync}
          disabled={syncing}
          aria-label="Sync menu and items from Petpooja POS"
          title="Sync menu & items from Petpooja POS"
          className="ml-1 p-1 min-h-11 min-w-11 shrink-0 inline-flex items-center justify-center hover:bg-[#1C3D21] rounded-full text-zinc-300 hover:text-white transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-accent-light' : ''}`} />
        </button>
      ) : (
        // No dead button and no 403: the role simply may not sync, and the
        // badge says who can.
        <span
          className="ml-1 text-zinc-500 text-[10px] font-medium hidden sm:inline"
          title={MENU_SYNC_DENIED_COPY}
        >
          Manager action
        </span>
      )}
    </div>
  );
};
