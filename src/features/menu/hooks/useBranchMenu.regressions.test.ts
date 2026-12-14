import { describe, it, expect } from 'vitest';
import {
  resolveBranchMenuWriteTarget,
  resolveRetryPosPush,
  rollbackOptimisticAvailability,
  type AvailabilityRow,
} from './useBranchMenu';

describe("resolveBranchMenuWriteTarget ('all' never reaches a write)", () => {
  const multiOwner = { role: 'branch_owner' as const, branchIds: ['branch_a', 'branch_b'] };
  const singleStaff = { role: 'branch_staff' as const, branchIds: ['branch_a'] };
  const brandOwner = { role: 'brand_owner' as const, branchIds: [] };

  it("treats 'all' as the aggregate: null for multi-outlet, the only outlet otherwise", () => {
    expect(resolveBranchMenuWriteTarget(undefined, 'all', multiOwner)).toBeNull();
    expect(resolveBranchMenuWriteTarget(undefined, 'all', singleStaff)).toBe('branch_a');
    expect(resolveBranchMenuWriteTarget(undefined, 'all', brandOwner)).toBeNull();
  });

  it('treats null/blank as the aggregate too', () => {
    expect(resolveBranchMenuWriteTarget(undefined, null, multiOwner)).toBeNull();
    expect(resolveBranchMenuWriteTarget('', null, multiOwner)).toBeNull();
  });

  it('clamps a forged stored selection to the scoped registry', () => {
    expect(resolveBranchMenuWriteTarget(undefined, 'branch_z', multiOwner)).toBeNull();
    expect(resolveBranchMenuWriteTarget(undefined, 'branch_z', singleStaff)).toBe('branch_a');
  });

  it('keeps a valid explicit selection and a brand-wide explicit outlet', () => {
    expect(resolveBranchMenuWriteTarget(undefined, 'branch_b', multiOwner)).toBe('branch_b');
    expect(resolveBranchMenuWriteTarget(undefined, 'branch_z', brandOwner)).toBe('branch_z');
  });

  it('an explicit override wins over the stored aggregate, still scope-validated', () => {
    expect(resolveBranchMenuWriteTarget('branch_b', 'all', multiOwner)).toBe('branch_b');
    expect(resolveBranchMenuWriteTarget('branch_z', 'branch_a', multiOwner)).toBeNull();
    expect(resolveBranchMenuWriteTarget(null, 'branch_a', multiOwner)).toBeNull();
  });
});

const entry = { branchId: 'branch_1', itemId: 'pp_1', wantInStock: false };

describe('resolveRetryPosPush outlet gate (fail closed)', () => {
  it('drops when branchId is missing, even though a POS id is present', () => {
    expect(
      resolveRetryPosPush(entry, { petpoojaItemId: 'pp_1', inStock: false }),
    ).toEqual({ kind: 'drop' });
  });

  it('drops when branchId is non-string', () => {
    expect(
      resolveRetryPosPush(entry, {
        branchId: 42,
        petpoojaItemId: 'pp_1',
        inStock: false,
      }),
    ).toEqual({ kind: 'drop' });
  });

  it('still pushes when branchId matches the entry outlet', () => {
    const d = resolveRetryPosPush(entry, {
      branchId: 'branch_1',
      petpoojaItemId: 'pp_1',
      inStock: false,
    });
    expect(d.kind).toBe('push');
  });
});

describe('rollbackOptimisticAvailability (no whole-array restore)', () => {
  const row = (id: string, inStock: boolean): AvailabilityRow => ({
    id,
    inStock,
    isAvailable: inStock,
    available: inStock,
  });

  it('reverts only the failed item when nothing else changed', () => {
    const previous = [row('a', true), row('b', true)];
    const current = [row('a', false), row('b', true)]; // a: optimistic 86
    expect(rollbackOptimisticAvailability(current, previous, 'a', false)).toEqual([
      row('a', true),
      row('b', true),
    ]);
  });

  it('preserves a concurrent toggle of another item', () => {
    const previous = [row('a', true), row('b', true)];
    // b was 86'd by a newer toggle while a's mutation was in flight.
    const current = [row('a', false), row('b', false)];
    expect(rollbackOptimisticAvailability(current, previous, 'a', false)).toEqual([
      row('a', true),
      row('b', false),
    ]);
  });

  it('does not stomp a newer toggle of the same item', () => {
    // Legacy previous flags disagree; a newer same-item toggle set all false.
    const previous: AvailabilityRow[] = [
      { id: 'a', inStock: false, isAvailable: false, available: true },
    ];
    const current = [row('a', false)]; // newer value, not this mutation's `true`
    expect(rollbackOptimisticAvailability(current, previous, 'a', true)).toEqual([
      row('a', false),
    ]);
  });

  it('leaves the cache untouched without a previous snapshot', () => {
    const current = [row('a', false)];
    expect(rollbackOptimisticAvailability(current, undefined, 'a', false)).toBe(current);
  });
});
