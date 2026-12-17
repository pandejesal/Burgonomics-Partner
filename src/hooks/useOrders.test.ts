// Tests for the demo-seed honesty contract in useOrders (vitest env is
// 'node': the hook's fetch path cannot run without a DOM/react provider, so
// this file pins the extracted seed contract; source-level wiring guards for
// the same fix live in tests/partner-orders-seed-honesty-guard.test.ts).

import { describe, it, expect } from 'vitest';
import { demoSeedOrders, filterOrdersToAssignedBranches } from './useOrders';
import type { Order } from '@/types';

const row = (id: string, branchId: string): Order =>
  ({ id, branchId }) as unknown as Order;

describe('filterOrdersToAssignedBranches (multi-outlet scoping)', () => {
  const rows = [row('o1', 'branch_y'), row('o2', 'branch_z'), row('o3', 'branch_other')];

  it('branch_owner assigned [y, z] sees BOTH outlets, not just branchIds[0]', () => {
    const kept = filterOrdersToAssignedBranches(rows, 'branch_owner', ['branch_y', 'branch_z']);
    expect(kept.map((o) => o.id)).toEqual(['o1', 'o2']);
  });

  it('branch_staff assigned [y, z] sees both outlets too', () => {
    const kept = filterOrdersToAssignedBranches(rows, 'branch_staff', ['branch_z', 'branch_y']);
    expect(kept.map((o) => o.id).sort()).toEqual(['o1', 'o2']);
  });

  it('rows with no branchId never leak into a scoped board', () => {
    const kept = filterOrdersToAssignedBranches(
      [row('o0', ''), row('o1', 'branch_y')],
      'branch_owner',
      ['branch_y', 'branch_z'],
    );
    expect(kept.map((o) => o.id)).toEqual(['o1']);
  });

  it('global roles pass through untouched (query-level scope owns them)', () => {
    expect(filterOrdersToAssignedBranches(rows, 'brand_owner', ['branch_y'])).toBe(rows);
    expect(filterOrdersToAssignedBranches(rows, 'developer', undefined)).toBe(rows);
  });
});

describe('demoSeedOrders (dev-only empty-store seeds) honor Runbook §8 honesty markers', () => {
  const seeds = demoSeedOrders();

  it('plural non-empty array used for the dev empty-store demo flow', () => {
    expect(Array.isArray(seeds)).toBe(true);
    expect(seeds.length).toBeGreaterThan(0);
  });

  it('every fabricated order is visibly marked [DEMO] — never priest-style real-looking names', () => {
    for (const order of seeds) {
      expect(order.customerName.startsWith('[DEMO]')).toBe(true);
    }
  });

  it('no invented backend-state claims: POS sync is "pending", nothing is kotPrinted, payments not completed', () => {
    for (const order of seeds) {
      expect(order.petpoojaSyncStatus).toBe('pending');
      expect(order.kotPrinted).toBe(false);
      expect(order.paymentStatus).toBe('pending');
    }
  });

  it('every seed carries the isDemoSeed fixture flag so the KDS alarm path can exclude it', () => {
    for (const order of seeds) {
      expect(order.isDemoSeed).toBe(true);
    }
  });
});

