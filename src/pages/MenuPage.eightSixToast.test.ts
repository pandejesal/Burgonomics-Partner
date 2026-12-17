import { describe, it, expect } from 'vitest';
import { describeEightSixToast, describeManualMenuSyncOutcome } from './MenuPage';

/**
 * MEDIUM — false success on 86-ing.
 *
 * `pushStock` returns `skipped` for combos / items with no `petpoojaItemId`
 * and `trackPosPush` records NO divergence row for that outcome, so the toast
 * must never claim "POS sync pending, listed in the POS-sync panel above".
 */
describe('86ing toast honesty (MenuPage.describeEightSixToast)', () => {
  it('skipped: app-only, names the missing POS identity, never claims the panel', () => {
    const toast = describeEightSixToast('Paneer Burger', '2_hours', 'skipped');
    expect(toast.severity).toBe('warning');
    expect(toast.message).toContain('Paneer Burger');
    expect(toast.message).toMatch(/customer app only/i);
    expect(toast.message).toMatch(/no POS|nothing sent to POS/i);
    expect(toast.message).not.toContain('POS-sync panel');
    expect(toast.message).not.toMatch(/pending/i);
  });

  it('failed: still claims the POS-sync panel row', () => {
    const toast = describeEightSixToast('Paneer Burger', '2_hours', 'failed');
    expect(toast.severity).toBe('warning');
    expect(toast.message).toContain('POS-sync panel');
  });

  it('pos-managed: saved for online ordering, points at the POS, never claims a sync', () => {
    const toast = describeEightSixToast('Paneer Burger', '2_hours', 'pos-managed');
    expect(toast.severity).toBe('warning');
    expect(toast.message).toContain('Paneer Burger');
    expect(toast.message).toMatch(/online ordering/i);
    expect(toast.message).toMatch(/Petpooja POS/);
    expect(toast.message).not.toContain('customer app & POS');
    expect(toast.message).not.toContain('POS-sync panel');
  });

  it('manual sync: a 0-item server result is a warning, never "Catalog refreshed"/online', () => {
    const verdict = describeManualMenuSyncOutcome({ itemsSynced: 0, syncState: 'ok' });
    expect(verdict.badgeStatus).not.toBe('online');
    expect(verdict.isSuccess).toBe(false);
    expect(verdict.severity).toBe('warning');
    expect(verdict.message).not.toContain('Catalog refreshed');
  });

  it('manual sync: degraded/simulated server results are warnings, not Live', () => {
    const degraded = describeManualMenuSyncOutcome({
      itemsSynced: 12,
      catalogueReady: false,
      syncState: 'degraded',
    });
    expect(degraded.badgeStatus).toBe('degraded');
    expect(degraded.isSuccess).toBe(false);
    const simulated = describeManualMenuSyncOutcome({
      itemsSynced: 12,
      catalogueReady: true,
      syncState: 'ok',
      simulated: true,
    });
    expect(simulated.badgeStatus).toBe('degraded');
    expect(simulated.message).not.toContain('Catalog refreshed');
  });

  it('manual sync: only a clean ready sync earns Catalog refreshed + online', () => {
    const verdict = describeManualMenuSyncOutcome({
      itemsSynced: 12,
      catalogueReady: true,
      syncState: 'ok',
    });
    expect(verdict.badgeStatus).toBe('online');
    expect(verdict.isSuccess).toBe(true);
    expect(verdict.message).toContain('Catalog refreshed');
  });

  it('synced: claims customer app & POS', () => {
    const toast = describeEightSixToast('Paneer Burger', 'rest_of_day', 'synced');
    expect(toast.severity).toBe('success');
    expect(toast.message).toContain('customer app & POS');
  });
});
