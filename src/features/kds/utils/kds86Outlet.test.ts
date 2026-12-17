import { describe, expect, it } from 'vitest';
import { kds86BranchName, resolveKds86BranchId } from './kds86Outlet';

describe("resolveKds86BranchId ('all' is a view, never a write target)", () => {
  it("treats 'all' as no selection and refuses for a multi-outlet user", () => {
    expect(resolveKds86BranchId('all', ['branch_a', 'branch_b'])).toBeNull();
  });

  it("treats 'all' as no selection and resolves the only authorised outlet", () => {
    expect(resolveKds86BranchId('all', ['branch_a'])).toBe('branch_a');
  });

  it("treats blank/whitespace selections as no selection", () => {
    expect(resolveKds86BranchId('', ['branch_a', 'branch_b'])).toBeNull();
    expect(resolveKds86BranchId('   ', ['branch_a'])).toBe('branch_a');
    expect(resolveKds86BranchId(undefined, ['branch_a'])).toBe('branch_a');
  });

  it('keeps a valid explicit selection', () => {
    expect(resolveKds86BranchId('branch_b', ['branch_a', 'branch_b'])).toBe('branch_b');
  });

  it('never writes to a foreign/forged selection', () => {
    // Multi-outlet scoped user: no safe fallback, refuse.
    expect(resolveKds86BranchId('branch_z', ['branch_a', 'branch_b'])).toBeNull();
    // Single-outlet scoped user: clamp to their own outlet.
    expect(resolveKds86BranchId('branch_z', ['branch_a'])).toBe('branch_a');
  });

  it('lets a brand-wide operator (empty registry) use an explicit outlet', () => {
    expect(resolveKds86BranchId('branch_z', [], 'brand_owner')).toBe('branch_z');
    expect(resolveKds86BranchId('branch_z', [], 'developer')).toBe('branch_z');
    expect(resolveKds86BranchId('all', [], 'brand_owner')).toBeNull();
  });

  it('refuses an empty registry for a scoped role (missing profile scope)', () => {
    // W2-R3-F2: branch staff whose assigned list failed to load must not be
    // treated as brand-wide. The old empty-registry branch resolved fail-open.
    expect(resolveKds86BranchId('branch_x', [], 'branch_staff')).toBeNull();
    expect(resolveKds86BranchId('branch_x', [], 'branch_owner')).toBeNull();
    expect(resolveKds86BranchId('branch_x', [], undefined)).toBeNull();
    expect(resolveKds86BranchId(undefined, [], 'branch_staff')).toBeNull();
  });

  it('still resolves a global role with an empty registry (control)', () => {
    expect(resolveKds86BranchId('branch_x', [], 'brand_owner')).toBe('branch_x');
  });

  it('ignores junk entries in the registry', () => {
    expect(resolveKds86BranchId(null, ['all', '', '  ', 'branch_a'])).toBe('branch_a');
    expect(resolveKds86BranchId(null, ['all', ''])).toBeNull();
  });
});

describe('kds86BranchName', () => {
  const orders = [{ branchId: 'branch_a', branchName: 'HSR Layout' }];

  it('resolves the name only for a real branch id', () => {
    expect(kds86BranchName('branch_a', orders)).toBe('HSR Layout');
    expect(kds86BranchName('branch_b', orders)).toBeNull();
    expect(kds86BranchName(null, orders)).toBeNull();
  });
});
