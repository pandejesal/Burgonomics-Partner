import { describe, expect, it } from 'vitest';
import { resolveSettingsBranch } from './branchSelection';

const branches = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }];
const multiOutletOwner = { role: 'branch_owner' as const, branchIds: ['b1', 'b2'] };
const singleOutletOwner = { role: 'branch_owner' as const, branchIds: ['b1'] };

describe('resolveSettingsBranch', () => {
  it('honours a selection inside the assigned branches', () => {
    expect(resolveSettingsBranch(branches, multiOutletOwner, 'b2')?.id).toBe('b2');
  });

  it('rejects a forged/stale selection outside the assigned branches', () => {
    expect(resolveSettingsBranch(branches, multiOutletOwner, 'b3')).toBeNull();
  });

  it('falls back to the sole assigned outlet for a single-outlet account', () => {
    expect(resolveSettingsBranch(branches, singleOutletOwner, 'b3')?.id).toBe('b1');
    expect(resolveSettingsBranch(branches, singleOutletOwner, null)?.id).toBe('b1');
  });

  it('does not default a multi-outlet account to an arbitrary outlet', () => {
    expect(resolveSettingsBranch(branches, multiOutletOwner, null)).toBeNull();
    expect(resolveSettingsBranch(branches, multiOutletOwner, 'all')).toBeNull();
  });

  it('allows a global role its explicit selection, but not brand-wide binding', () => {
    const globalUser = { role: 'brand_owner' as const, branchIds: [] };
    expect(resolveSettingsBranch(branches, globalUser, 'b3')?.id).toBe('b3');
    expect(resolveSettingsBranch(branches, globalUser, 'all')).toBeNull();
    expect(resolveSettingsBranch(branches, globalUser, null)).toBeNull();
  });

  it('fails closed when signed out', () => {
    expect(resolveSettingsBranch(branches, null, 'b1')).toBeNull();
    expect(resolveSettingsBranch(branches, undefined, 'b1')).toBeNull();
  });
});
