/// <reference types="node" />
// P2 regressions: (1) useStrictWalkInMenu trusted the user-writable stored
// branchId with no session/scope check; (2) useMenu lastSyncedAt took the
// first stamped item, overstating freshness. Hook wiring is pinned by a
// source guard; the pure reductions are pinned directly.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { oldestLastSyncedAt, resolveMenuBranchSelection } from './useMenu';
import type { MenuItem, User } from '@/types';

type Stamp = MenuItem['lastSyncedAt'];
const stamp = (ms: number): Stamp => ({ toMillis: () => ms }) as unknown as Stamp;
const item = (lastSyncedAt?: Stamp) => ({ lastSyncedAt });

// Mirrors the hook's gate: a session user is required, then the scoped resolver.
const strictBranchId = (
  override: string | null | undefined,
  selected: string | null | undefined,
  user: Pick<User, 'role' | 'branchIds'> | null | undefined,
): string | null =>
  user ? resolveMenuBranchSelection(override, selected, user).branchId : null;

describe('strict walk-in branch (session + scope required)', () => {
  const scoped = { role: 'branch_owner' as const, branchIds: ['a', 'b'] };

  it('reads nothing without a session user, even for an assigned-looking id', () => {
    expect(strictBranchId(undefined, 'a', null)).toBeNull();
    expect(strictBranchId('a', null, undefined)).toBeNull();
  });

  it('rejects forged/unassigned selections; All Outlets stays null', () => {
    expect(strictBranchId(undefined, 'c', scoped)).toBeNull();
    expect(strictBranchId('c', null, scoped)).toBeNull();
    expect(strictBranchId(undefined, 'c', { role: 'regional_manager', branchIds: ['a', 'b'] })).toBeNull();
    expect(strictBranchId(undefined, null, scoped)).toBeNull();
    expect(strictBranchId(undefined, 'all', scoped)).toBeNull();
  });

  it('controls: assigned specific, and true-global specific anywhere, win', () => {
    expect(strictBranchId(undefined, 'b', scoped)).toBe('b');
    expect(strictBranchId('a', null, scoped)).toBe('a');
    expect(strictBranchId(undefined, 'z', { role: 'brand_owner', branchIds: [] })).toBe('z');
  });

  it('useStrictWalkInMenu routes through resolveMenuBranchSelection with the user gate', () => {
    const source = readFileSync(new URL('./useMenu.ts', import.meta.url), 'utf8');
    const hook = source.slice(source.indexOf('export function useStrictWalkInMenu'));
    expect(hook).toContain('resolveMenuBranchSelection(overrideBranchId, selectedBranchId, user)');
    expect(hook).toContain('user');
    expect(hook).not.toContain('void user');
  });
});

describe('oldestLastSyncedAt (reduced, not first-stamped)', () => {
  it('returns the oldest stamp even when a fresher item comes first', () => {
    const fresh = stamp(2_000);
    const stale = stamp(1_000);
    expect(oldestLastSyncedAt([item(fresh), item(stale)])).toBe(stale);
    expect(oldestLastSyncedAt([item(stale), item(fresh)])).toBe(stale);
  });

  it('ignores missing/corrupt stamps instead of trusting them', () => {
    const good = stamp(5_000);
    const corrupt = [
      item(undefined),
      item({} as Stamp),
      item({ toMillis: () => NaN } as unknown as Stamp),
      item('2026-01-01' as unknown as Stamp),
    ];
    expect(oldestLastSyncedAt([...corrupt, item(good)])).toBe(good);
  });

  it('is null when empty or no valid stamp exists; a single stamp returns itself', () => {
    const only = stamp(42);
    expect(oldestLastSyncedAt([])).toBeNull();
    expect(oldestLastSyncedAt([item(), item({} as Stamp)])).toBeNull();
    expect(oldestLastSyncedAt([item(only)])).toBe(only);
  });

  it('useMenu derives lastSyncedAt from the oldest reduction', () => {
    const source = readFileSync(new URL('./useMenu.ts', import.meta.url), 'utf8');
    expect(source).toContain('oldestLastSyncedAt(items)');
    expect(source).not.toContain('items.find((i) => i.lastSyncedAt)');
  });
});

