import { describe, it, expect } from 'vitest';
import {
  branchIdForDeliveryStore,
  deliveryStoreIdsForBranch,
  deliveryStoreIdsForBranches,
  isMappedDeliveryStore,
  outletSelectionIdsForLinks,
  outletSelectionMatchesStore,
  type StoreBranchLink,
} from './storeBranchRegistry';

describe('storeBranchRegistry', () => {
  it('returns null for unmapped delivery stores (never false-attributes)', () => {
    expect(branchIdForDeliveryStore('str_001')).toBeNull();
    expect(branchIdForDeliveryStore('str_012')).toBeNull();
    expect(branchIdForDeliveryStore('unknown')).toBeNull();
    expect(isMappedDeliveryStore('str_001')).toBe(false);
  });

  it('returns empty alias lists so scoped queries skip extra reads', () => {
    expect(deliveryStoreIdsForBranch('branch_surat_01')).toEqual([]);
    expect(deliveryStoreIdsForBranches(['branch_surat_01', 'branch_ahmedabad_01'])).toEqual([]);
  });
});

describe('outlet selection identity (one outlet under either id)', () => {
  const links: StoreBranchLink[] = [
    { deliveryStoreId: 'store_d', branchId: 'branch_b', verified: true, note: 'test link' },
    { deliveryStoreId: 'store_unverified', branchId: 'branch_b', verified: false, note: 'not live' },
  ];

  it('resolves a selection to itself plus the other side of a verified link', () => {
    expect(outletSelectionIdsForLinks('branch_b', links).sort()).toEqual(['branch_b', 'store_d']);
    expect(outletSelectionIdsForLinks('store_d', links).sort()).toEqual(['branch_b', 'store_d']);
    // An unverified link grants nothing.
    expect(outletSelectionIdsForLinks('store_unverified', links)).toEqual(['store_unverified']);
  });

  it('returns no identity for all/blank selections', () => {
    expect(outletSelectionIdsForLinks('all', links)).toEqual([]);
    expect(outletSelectionIdsForLinks('', links)).toEqual([]);
    expect(outletSelectionIdsForLinks(null, links)).toEqual([]);
  });

  it('accepts both ids of a linked outlet under either filter value', () => {
    expect(outletSelectionMatchesStore('store_d', 'branch_b', links)).toBe(true);
    expect(outletSelectionMatchesStore('branch_b', 'store_d', links)).toBe(true);
    expect(outletSelectionMatchesStore('branch_b', 'branch_b', links)).toBe(true);
    expect(outletSelectionMatchesStore('store_d', 'store_d', links)).toBe(true);
  });

  it('hides an unmapped store under a concrete selection, shows it only under All Outlets', () => {
    expect(outletSelectionMatchesStore('store_unmapped', 'branch_b', links)).toBe(false);
    expect(outletSelectionMatchesStore('store_unmapped', 'store_d', links)).toBe(false);
    expect(outletSelectionMatchesStore('store_unmapped', 'all', links)).toBe(true);
    expect(outletSelectionMatchesStore('store_unmapped', null, links)).toBe(true);
  });

  it('never matches a blank row store id to a concrete selection', () => {
    expect(outletSelectionMatchesStore('', 'branch_b', links)).toBe(false);
    expect(outletSelectionMatchesStore(undefined, 'branch_b', links)).toBe(false);
    expect(outletSelectionMatchesStore('', 'all', links)).toBe(true);
  });
});
