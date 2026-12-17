import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomerProfile } from '../src/admin/pages/customersData';

/**
 * W1-R3-F3 — `adjustLoyaltyPoints` was the only demo mutator on the CRM store
 * without the production gate that its sibling `toggleBlockStatus` already had.
 *
 * No server action accepts a partner loyalty-point adjustment (the programme is
 * retired), so the method only edits a localStorage record and toasts a
 * success. In a production bundle that is a fake write: the record changes on
 * this device, the customer's real balance does not, and staff are told the
 * adjustment happened. Both mutators must fail closed.
 */

const CUSTOMERS_KEY = 'burg_crm_customers';

function makeSeedCustomer(): CustomerProfile {
  return {
    id: `cust_prod_gate_${Date.now()}`,
    fullName: 'Prod Gate Probe',
    phone: '+919000000002',
    email: 'prod.gate.probe@burgonomics.test',
    avatar: '',
    city: 'Surat',
    preferredStore: '',
    ordersCount: 3,
    totalSpent: 640,
    loyaltyTier: 'Bronze',
    lastOrderDate: '2026-01-05',
    status: 'Active',
    joinedAt: '2026-01-01',
    gender: 'Prefer not to say',
    birthday: '',
    preferredLanguage: 'English',
    notes: '',
    addresses: [],
    loyalty: {
      currentPoints: 10,
      lifetimePoints: 10,
      pointsExpiring: 0,
      expiringDate: '',
      tierProgress: 0,
      history: [],
    },
    coupons: [],
    notifications: [],
    supportHistory: [],
    auditLogs: [],
  };
}

function stubBrowserStorage(seed: CustomerProfile) {
  const backing = new Map<string, string>([[CUSTOMERS_KEY, JSON.stringify([seed])]]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (backing.has(k) ? (backing.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
    removeItem: (k: string) => {
      backing.delete(k);
    },
  });
  // loadFromStorage() only reads when a window exists (browser contract).
  vi.stubGlobal('window', {});
  return backing;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('CRM demo mutators fail closed in a production bundle', () => {
  it('adjustLoyaltyPoints refuses the local write and reports why', async () => {
    const seed = makeSeedCustomer();
    stubBrowserStorage(seed);
    const { customerStorage } = await import('../src/admin/pages/customersData');

    vi.stubEnv('PROD', true as unknown as string);
    const ok = customerStorage.adjustLoyaltyPoints(
      seed.id,
      'ADD',
      500,
      'Compensation for a late order',
      'prod-gate-probe',
    );

    expect(ok).toBe(false);
    const fresh = customerStorage.getCustomerById(seed.id);
    expect(fresh?.loyalty.currentPoints).toBe(10);
    expect(fresh?.loyalty.lifetimePoints).toBe(10);
    expect(fresh?.loyalty.history).toHaveLength(0);
    // Nothing may claim an audited adjustment either.
    expect(fresh?.auditLogs ?? []).toHaveLength(0);
  });

  it('adjustLoyaltyPoints still works outside a production bundle (dev/test)', async () => {
    const seed = makeSeedCustomer();
    stubBrowserStorage(seed);
    const { customerStorage } = await import('../src/admin/pages/customersData');

    vi.stubEnv('PROD', false as unknown as string);
    const ok = customerStorage.adjustLoyaltyPoints(
      seed.id,
      'ADD',
      25,
      'Dev adjustment',
      'dev-probe',
    );

    expect(ok).toBe(true);
    expect(customerStorage.getCustomerById(seed.id)?.loyalty.currentPoints).toBe(35);
  });

  it('toggleBlockStatus (the sibling guard) keeps the same production shape', async () => {
    const seed = makeSeedCustomer();
    stubBrowserStorage(seed);
    const { customerStorage } = await import('../src/admin/pages/customersData');

    vi.stubEnv('PROD', true as unknown as string);
    expect(customerStorage.toggleBlockStatus(seed.id, 'prod-gate-probe')).toBe(false);
    expect(customerStorage.getCustomerById(seed.id)?.status).toBe('Active');
  });

  it('both mutators consult the shared demo guard in source', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/admin/pages/customersData.ts'),
      'utf8',
    );
    const guardUses = src.match(/demoFixturesAllowed\(import\.meta\.env\.PROD\)/g) ?? [];
    expect(guardUses.length).toBeGreaterThanOrEqual(2);
    // The loyalty method itself is gated (not just the block one).
    const loyaltyStart = src.indexOf('adjustLoyaltyPoints(');
    const blockStart = src.indexOf('toggleBlockStatus(');
    expect(loyaltyStart).toBeGreaterThan(-1);
    expect(blockStart).toBeGreaterThan(-1);
    const between = src.slice(Math.min(loyaltyStart, blockStart), Math.max(loyaltyStart, blockStart));
    expect(between).toContain('demoFixturesAllowed(import.meta.env.PROD)');
  });
});
