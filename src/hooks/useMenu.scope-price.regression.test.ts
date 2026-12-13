// Regression tests for two residual useMenu defects:
// 1) resolveMenuBranchSelection trusted any specific branch (forged stored
//    selection widened scope) and resolved regional_manager All Outlets to
//    [] via resolveScopedBranchIds' brand-wide sentinel.
// 2) mapProductDoc price validity lacked the canonical money-path gates
//    (server-written priceAvailable === false, price <= 100000), so stale /
//    corrupt-priced items presented as available; originalPrice passed
//    through unvalidated.
import { describe, it, expect } from 'vitest';
import { mapProductDoc, resolveMenuBranchSelection } from './useMenu';

describe('resolveMenuBranchSelection scope validation', () => {
  const scoped = { role: 'branch_owner' as const, branchIds: ['a', 'b'] };

  it('regional_manager All Outlets aggregates assigned branches (not empty, not brand-wide)', () => {
    const sel = resolveMenuBranchSelection(undefined, null, {
      role: 'regional_manager',
      branchIds: ['a', 'b'],
    });
    expect(sel.branchId).toBeNull();
    expect(sel.branchIds).toEqual(['a', 'b']);
    expect(sel.isBrandWide).toBe(false);
    expect(sel.isAllOutlets).toBe(true);
  });

  it('forged/unassigned specific selection falls back to the assigned aggregate', () => {
    for (const sel of [
      resolveMenuBranchSelection(undefined, 'c', scoped),
      resolveMenuBranchSelection('c', null, scoped),
      resolveMenuBranchSelection(undefined, 'c', {
        role: 'regional_manager',
        branchIds: ['a', 'b'],
      }),
    ]) {
      expect(sel.branchId).toBeNull();
      expect(sel.branchIds).toEqual(['a', 'b']);
      expect(sel.isAllOutlets).toBe(true);
    }
  });

  it('no session user + specific selection fails closed (reads nothing)', () => {
    const sel = resolveMenuBranchSelection(undefined, 'b', null);
    expect(sel.branchId).toBeNull();
    expect(sel.branchIds).toEqual([]);
  });

  it('controls: assigned specific wins; true-global specific anywhere wins', () => {
    expect(resolveMenuBranchSelection(undefined, 'b', scoped).branchId).toBe('b');
    expect(
      resolveMenuBranchSelection(undefined, 'z', { role: 'brand_owner', branchIds: [] }).branchId,
    ).toBe('z');
  });

  it('assigned ids are deduped and invalid entries dropped', () => {
    const sel = resolveMenuBranchSelection(undefined, null, {
      role: 'branch_owner',
      branchIds: ['a', 'a', '', ' b', 7 as unknown as string],
    });
    expect(sel.branchIds).toEqual(['a']);
  });
});

describe('mapProductDoc canonical price gates', () => {
  it('priceAvailable === false makes the item unavailable with NaN price (never the stale price)', () => {
    const item = mapProductDoc('p1', {
      name: 'X',
      price: 199,
      priceAvailable: false,
      inStock: true,
    });
    expect(item.priceInvalid).toBe(true);
    expect(Number.isNaN(item.price)).toBe(true);
    expect(item.available).toBe(false);
    expect(item.isAvailable).toBe(false);
    expect(item.inStock).toBe(true);
  });

  it('price above the canonical 100000 bound is invalid; the bound itself is valid', () => {
    const over = mapProductDoc('p1', { name: 'X', price: 100001, inStock: true });
    expect(over.priceInvalid).toBe(true);
    expect(Number.isNaN(over.price)).toBe(true);
    expect(over.available).toBe(false);

    const atBound = mapProductDoc('p1', { name: 'X', price: 100000, inStock: true });
    expect(atBound.priceInvalid).toBe(false);
    expect(atBound.price).toBe(100000);
    expect(atBound.available).toBe(true);
  });

  it('originalPrice passes only finite in-bound numbers, else undefined', () => {
    for (const bad of ['299', -1, NaN, Infinity, 100001, null, undefined]) {
      expect(
        mapProductDoc('p1', { name: 'X', price: 199, inStock: true, originalPrice: bad }).originalPrice,
      ).toBeUndefined();
    }
    expect(
      mapProductDoc('p1', { name: 'X', price: 199, inStock: true, originalPrice: 299 }).originalPrice,
    ).toBe(299);
  });
});
