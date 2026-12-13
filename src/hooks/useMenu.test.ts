// Honesty-contract tests for the useMenu demo-catalog seeds (Runbook §8).
// Vitest env is 'node': hooks cannot run without a DOM/react provider, so
// this file pins the EXTRACTED seed function; wiring guards live in
// tests/partner-menu-seed-honesty-guard.test.ts.

import { describe, it, expect } from 'vitest';
import {
  ALL_OUTLETS_SYNC_DISABLED_COPY,
  comboIsVegFromRawProducts,
  demoSeedMenuItems,
  mapProductDoc,
  rawProductIsVeg,
  resolveMenuBranchSelection,
} from './useMenu';

describe('demoSeedMenuItems (dev-only empty-catalog seeds, Runbook §8)', () => {
  const items = demoSeedMenuItems();

  it('is a non-empty demo catalog, every row visibly prefixed [DEMO]', () => {
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.name.startsWith('[DEMO]')).toBe(true);
    }
  });

  it('never hides availability as an invented claim (seeds keep their neutral catalog flags, nothing claims POS-sync state)', () => {
    for (const item of items) {
      // A fabricate with a lastSyncedAt claim would read as "synced from POS".
      expect(item.lastSyncedAt).toBeUndefined();
    }
  });

  it('seed ids stay identifiable so allocations cannot be mistaken for real product doc ids', () => {
    for (const item of items) expect(item.id.startsWith('prd_')).toBe(true);
  });
});

describe('mapProductDoc availability (strict canonical inStock === true)', () => {
  const base = { name: 'Test Item', price: 199 };

  it('presents missing/non-boolean inStock as unavailable, as customer/money paths do', () => {
    for (const data of [{}, { inStock: undefined }, { inStock: null }, { inStock: 'true' }, { inStock: 1 }]) {
      const item = mapProductDoc('p1', { ...base, ...data });
      expect(item.inStock).toBe(false);
      expect(item.available).toBe(false);
      expect(item.isAvailable).toBe(false);
      expect(item.explicitlyDisabled).toBe(false);
    }
  });

  it('does not sell on isAvailable/available alone without inStock === true', () => {
    const item = mapProductDoc('p1', { ...base, isAvailable: true, available: true });
    expect(item.inStock).toBe(false);
    expect(item.available).toBe(false);
    expect(item.isAvailable).toBe(false);
  });

  it('honours explicit inStock: true with no sibling disable', () => {
    const item = mapProductDoc('p1', { ...base, inStock: true });
    expect(item.inStock).toBe(true);
    expect(item.available).toBe(true);
    expect(item.isAvailable).toBe(true);
    expect(item.explicitlyDisabled).toBe(false);
  });

  it('keeps canonical inStock true but surfaces sibling disable on the separate flag', () => {
    for (const sibling of [{ isAvailable: false }, { available: false }]) {
      const item = mapProductDoc('p1', { ...base, inStock: true, ...sibling });
      expect(item.inStock).toBe(true);
      expect(item.explicitlyDisabled).toBe(true);
      expect(item.available).toBe(false);
      expect(item.isAvailable).toBe(false);
    }
  });

  it('honours explicit inStock: false regardless of sibling true values', () => {
    const item = mapProductDoc('p1', { ...base, inStock: false, isAvailable: true, available: true });
    expect(item.inStock).toBe(false);
    expect(item.explicitlyDisabled).toBe(false);
    expect(item.available).toBe(false);
  });
});

describe('combo veg from RAW product docs (display default must not leak in)', () => {
  it('rawProductIsVeg is undefined for unknown/non-boolean diet', () => {
    for (const data of [{}, { isVeg: undefined }, { isVeg: 'yes' }, null, undefined, 'x']) {
      expect(rawProductIsVeg(data)).toBeUndefined();
    }
    expect(rawProductIsVeg({ isVeg: true })).toBe(true);
    expect(rawProductIsVeg({ veg: false })).toBe(false);
    expect(rawProductIsVeg({ isVeg: false, veg: true })).toBe(false);
  });

  it('mapProductDoc keeps the display default but flags vegKnown honestly', () => {
    const unknown = mapProductDoc('p1', { name: 'X', price: 1 });
    expect(unknown.isVeg).toBe(true); // badge default, unchanged
    expect(unknown.vegKnown).toBe(false);
    expect(mapProductDoc('p2', { name: 'Y', price: 1, isVeg: false }).vegKnown).toBe(true);
    expect(mapProductDoc('p3', { name: 'Z', price: 1, veg: true }).vegKnown).toBe(true);
  });

  it('combo is veg only when EVERY raw component is known-veg', () => {
    const raw = new Map<string, unknown>([
      ['a', { isVeg: true }],
      ['b', { veg: true }],
    ]);
    expect(comboIsVegFromRawProducts(['a', 'b'], raw)).toBe(true);
  });

  it('unknown-diet component (display-mapped to veg) makes the combo non-veg', () => {
    const raw = new Map<string, unknown>([
      ['a', { isVeg: true }],
      ['b', {}], // no diet field: mapProductDoc would show isVeg=true
    ]);
    expect(mapProductDoc('b', { name: 'B', price: 1 }).isVeg).toBe(true);
    expect(comboIsVegFromRawProducts(['a', 'b'], raw)).toBe(false);
  });

  it('missing component doc or empty combo is non-veg', () => {
    const raw = new Map<string, unknown>([['a', { isVeg: true }]]);
    expect(comboIsVegFromRawProducts(['a', 'gone'], raw)).toBe(false);
    expect(comboIsVegFromRawProducts([], raw)).toBe(false);
    expect(comboIsVegFromRawProducts(['a'], new Map([['a', { isVeg: false }]]))).toBe(false);
  });
});

describe('mapProductDoc price fail-closed (never ₹0)', () => {
  it('marks missing/non-number/non-finite/negative price invalid and unavailable, price NaN not 0', () => {
    for (const price of [undefined, null, '199', 'abc', NaN, Infinity, -Infinity, -5, true, {}]) {
      const item = mapProductDoc('p1', { name: 'X', price, inStock: true });
      expect(item.priceInvalid).toBe(true);
      expect(Number.isNaN(item.price)).toBe(true);
      expect(item.price).not.toBe(0);
      expect(item.available).toBe(false);
      expect(item.isAvailable).toBe(false);
      expect(item.inStock).toBe(true); // canonical flag untouched
    }
  });

  it('keeps finite non-negative prices (including a genuine ₹0) available', () => {
    for (const price of [0, 1, 199.5]) {
      const item = mapProductDoc('p1', { name: 'X', price, inStock: true });
      expect(item.priceInvalid).toBe(false);
      expect(item.price).toBe(price);
      expect(item.available).toBe(true);
      expect(item.isAvailable).toBe(true);
    }
  });
});

describe('resolveMenuBranchSelection (null = All Outlets, never branchIds[0])', () => {
  const scoped = { role: 'branch_owner' as const, branchIds: ['a', 'b'] };

  it('preserves null/"all" as All Outlets aggregating every assigned branch', () => {
    for (const selected of [null, 'all']) {
      const sel = resolveMenuBranchSelection(undefined, selected, scoped);
      expect(sel.branchId).toBeNull();
      expect(sel.isAllOutlets).toBe(true);
      expect(sel.branchIds).toEqual(['a', 'b']);
      expect(sel.branchIds).not.toEqual(['a']);
    }
  });

  it('single-outlet accounts still stay null (aggregate of one), not a substitution', () => {
    const sel = resolveMenuBranchSelection(undefined, null, { role: 'branch_owner', branchIds: ['only'] });
    expect(sel.branchId).toBeNull();
    expect(sel.branchIds).toEqual(['only']);
  });

  it('a specific selection (or override) wins; explicit null override stays All', () => {
    expect(resolveMenuBranchSelection(undefined, 'b', scoped).branchId).toBe('b');
    expect(resolveMenuBranchSelection('a', null, scoped).branchId).toBe('a');
    const overriddenNull = resolveMenuBranchSelection(null, 'b', scoped);
    expect(overriddenNull.branchId).toBeNull();
    expect(overriddenNull.isAllOutlets).toBe(true);
  });

  it('true global roles read brand-wide; no-access sessions read nothing', () => {
    for (const role of ['brand_owner', 'developer', 'support'] as const) {
      const sel = resolveMenuBranchSelection(undefined, null, { role, branchIds: [] });
      expect(sel.branchId).toBeNull();
      expect(sel.isBrandWide).toBe(true);
    }
    expect(resolveMenuBranchSelection(undefined, null, null).branchIds).toEqual([]);
    expect(resolveMenuBranchSelection(undefined, null, { role: 'branch_staff', branchIds: [] }).branchIds).toEqual([]);
    expect(ALL_OUTLETS_SYNC_DISABLED_COPY).toMatch(/single outlet/i);
  });
});
