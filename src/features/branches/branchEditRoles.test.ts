import { describe, expect, it } from 'vitest';
import { canEditBranchOutlet } from './branchEditRoles';

describe('canEditBranchOutlet mirrors server branch write roles', () => {
  it('admits brand_owner and developer for every outlet', () => {
    expect(canEditBranchOutlet('brand_owner', 'b1', [])).toBe(true);
    expect(canEditBranchOutlet('developer', 'b1', [])).toBe(true);
  });

  it('preserves branch_owner own-outlet scope only', () => {
    expect(canEditBranchOutlet('branch_owner', 'b1', ['b1'])).toBe(true);
    expect(canEditBranchOutlet('branch_owner', 'b2', ['b1'])).toBe(false);
    expect(canEditBranchOutlet('branch_owner', 'b1', [])).toBe(false);
    expect(canEditBranchOutlet('branch_owner', '', ['b1'])).toBe(false);
  });

  it('denies support, regional_manager, branch_staff and unknown roles', () => {
    expect(canEditBranchOutlet('support', 'b1', ['b1'])).toBe(false);
    expect(canEditBranchOutlet('regional_manager', 'b1', ['b1'])).toBe(false);
    expect(canEditBranchOutlet('branch_staff', 'b1', ['b1'])).toBe(false);
    expect(canEditBranchOutlet('customer', 'b1', ['b1'])).toBe(false);
    expect(canEditBranchOutlet(null, 'b1', ['b1'])).toBe(false);
    expect(canEditBranchOutlet(undefined, 'b1', ['b1'])).toBe(false);
  });
});
