import { describe, it, expect } from 'vitest';
import {
  petpoojaBadgeMeta,
  petpoojaBadgeStatusForManualSync,
  petpoojaBadgeStatusForServerStatus,
  petpoojaBadgeStatusForSyncError,
} from './PetpoojaStatusBadge';

// Loop 58/120: the header badge mounted as 'Live' with a 'Just now'
// timestamp it never measured. It must mount 'unknown' (no measured state
// may render as verified), and each real state must map honestly.
describe('Loop 58: Petpooja badge honesty', () => {
  it('maps unknown to an honest Unknown label, never Live', () => {
    const meta = petpoojaBadgeMeta('unknown');
    expect(meta.label).toBe('Unknown');
    expect(meta.label).not.toBe('Live');
    expect(meta.dot).toContain('zinc');
  });

  it('maps online to Live with an emerald signal', () => {
    const meta = petpoojaBadgeMeta('online');
    expect(meta.label).toBe('Live');
    expect(meta.dot).toContain('emerald');
  });

  it('maps syncing and error distinctly from verified-live', () => {
    expect(petpoojaBadgeMeta('syncing').label).toBe('Syncing');
    expect(petpoojaBadgeMeta('syncing').label).not.toBe('Live');
    expect(petpoojaBadgeMeta('error').label).toBe('Sync failed');
    expect(petpoojaBadgeMeta('error').dot).toContain('rose');
  });

  it('names an outlet with no POS link instead of calling it unknown', () => {
    const meta = petpoojaBadgeMeta('not_linked');
    expect(meta.label).toBe('Not linked');
    expect(meta.dot).toContain('rose');
  });

  it('renders degraded and stale as amber warnings, never emerald Live', () => {
    const degraded = petpoojaBadgeMeta('degraded');
    expect(degraded.label).toBe('Degraded');
    expect(degraded.label).not.toBe('Live');
    expect(degraded.dot).toContain('amber');
    expect(degraded.dot).not.toContain('emerald');

    const stale = petpoojaBadgeMeta('stale');
    expect(stale.label).toBe('Stale');
    expect(stale.label).not.toBe('Live');
    expect(stale.dot).toContain('amber');
    expect(stale.dot).not.toContain('emerald');
  });
});

describe('badge status from the durable server status', () => {
  it('maps a degraded COMPLETED sync to degraded, not online', () => {
    expect(
      petpoojaBadgeStatusForServerStatus({
        linked: true,
        lastSyncStatus: 'success',
        syncState: 'degraded',
        catalogueReady: false,
        availabilityWarning: 'NO_ITEMS_IN_STOCK',
      })
    ).toBe('degraded');
  });

  it('derives degraded from adjacent fields even without a syncState', () => {
    expect(
      petpoojaBadgeStatusForServerStatus({
        linked: true,
        lastSyncStatus: 'success',
        catalogueReady: true,
        skippedPruneReason: 'feed_below_threshold',
      })
    ).toBe('degraded');
  });

  it('maps a stale clean sync to stale', () => {
    expect(
      petpoojaBadgeStatusForServerStatus({
        linked: true,
        lastSyncStatus: 'success',
        syncState: 'ok',
        isStale: true,
      })
    ).toBe('stale');
  });

  it('maps a failed sync-log read to unknown, never not_linked', () => {
    const status = petpoojaBadgeStatusForServerStatus({
      linked: true,
      syncReadFailed: true,
      syncState: 'unknown',
      lastSyncStatus: null,
    });
    expect(status).toBe('unknown');
    expect(status).not.toBe('not_linked');
    expect(status).not.toBe('online');
  });

  it('keeps legacy mapping: success without new fields is online, failed is error', () => {
    expect(
      petpoojaBadgeStatusForServerStatus({ linked: true, lastSyncStatus: 'success' })
    ).toBe('online');
    expect(
      petpoojaBadgeStatusForServerStatus({ linked: true, lastSyncStatus: 'failed' })
    ).toBe('error');
    expect(petpoojaBadgeStatusForServerStatus({ linked: false })).toBe('not_linked');
  });
});

describe('badge status from a manual sync outcome', () => {
  it('does not force online on itemCount 0', () => {
    expect(petpoojaBadgeStatusForManualSync({ itemsSynced: 0 })).toBe('degraded');
    expect(petpoojaBadgeStatusForManualSync({ itemCount: 0 })).toBe('degraded');
  });

  it('does not force online when the catalogue is not ready', () => {
    expect(
      petpoojaBadgeStatusForManualSync({ itemsSynced: 12, catalogueReady: false })
    ).toBe('degraded');
    expect(
      petpoojaBadgeStatusForManualSync({
        itemsSynced: 12,
        catalogueReady: true,
        syncState: 'degraded',
        degradedReasons: ['prune_skipped:prune_failed'],
      })
    ).toBe('degraded');
  });

  it('never reads a simulated (mock) sync as online Live', () => {
    expect(
      petpoojaBadgeStatusForManualSync({ itemsSynced: 12, catalogueReady: true, syncState: 'ok', simulated: true })
    ).toBe('degraded');
    expect(
      petpoojaBadgeStatusForServerStatus({
        linked: true,
        lastSyncStatus: 'success',
        syncState: 'ok',
        simulated: true,
      })
    ).toBe('degraded');
  });

  it('maps RUNNING/PENDING (sync_in_progress) to syncing before degraded', () => {
    expect(
      petpoojaBadgeStatusForServerStatus({
        linked: true,
        syncState: 'unknown',
        degradedReasons: ['sync_in_progress'],
      })
    ).toBe('syncing');
    expect(
      petpoojaBadgeStatusForServerStatus({
        linked: true,
        lastSyncStatus: 'success',
        status: 'RUNNING',
        degradedReasons: ['catalogue_not_ready'],
      })
    ).toBe('syncing');
  });

  it('is online only for a ready sync that wrote items (or a legacy count-only reply)', () => {
    expect(
      petpoojaBadgeStatusForManualSync({
        itemsSynced: 12,
        catalogueReady: true,
        syncState: 'ok',
      })
    ).toBe('online');
    expect(petpoojaBadgeStatusForManualSync({ itemsSynced: 12 })).toBe('online');
  });
});

describe('badge status from a manual sync failure', () => {
  it('treats 409/503 as unknown, never not_linked', () => {
    expect(petpoojaBadgeStatusForSyncError({ status: 409 })).toBe('unknown');
    expect(petpoojaBadgeStatusForSyncError({ status: 503 })).toBe('unknown');
    expect(petpoojaBadgeStatusForSyncError({ status: 409 })).not.toBe('not_linked');
  });

  it('keeps genuine failures as error', () => {
    expect(petpoojaBadgeStatusForSyncError({ status: 500 })).toBe('error');
    expect(petpoojaBadgeStatusForSyncError(new Error('network down'))).toBe('error');
  });
});
