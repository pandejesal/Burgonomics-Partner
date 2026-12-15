import { describe, it, expect } from 'vitest';
import { describeEightSixToast } from './MenuPage';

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

  it('synced: claims customer app & POS', () => {
    const toast = describeEightSixToast('Paneer Burger', 'rest_of_day', 'synced');
    expect(toast.severity).toBe('success');
    expect(toast.message).toContain('customer app & POS');
  });
});
