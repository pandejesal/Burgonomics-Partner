import { describe, it, expect } from 'vitest';
import {
  resolveRetryPosPush,
  rollbackOptimisticAvailability,
  type AvailabilityRow,
} from './useBranchMenu';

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
