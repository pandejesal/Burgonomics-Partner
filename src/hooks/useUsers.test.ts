// Honesty-contract tests for the staff-hook demo seeds (Runbook §8).
// Vitest env is 'node': hooks cannot run without a DOM/react provider, so
// this file pins the EXTRACTED seed contract + isPermissionDenied; source
// wiring guards live in tests/partner-staff-hook-honesty-guard.test.ts.

import { describe, it, expect } from 'vitest';
import {
  demoSeedRoster,
  isPermissionDenied,
  mergeStaffRegistryRow,
  normalizeTeamUserDoc,
} from './useUsers';

describe('demoSeedRoster (dev-only roster, Runbook §8)', () => {
  const roster = demoSeedRoster();

  it('is a non-empty demo roster, every row visibly prefixed [DEMO]', () => {
    expect(roster.length).toBeGreaterThan(0);
    for (const u of roster) expect(u.name.startsWith('[DEMO]')).toBe(true);
  });

  it('carries NO invented presence/session claims (no "Live in KDS", no "Just now")', () => {
    for (const u of roster) expect(u.lastActiveAt).toBeUndefined();
    for (const u of roster) {
      const row = JSON.stringify(u);
      expect(row.includes('"Live in KDS"')).toBe(false);
      expect(row.includes('"Just now"')).toBe(false);
    }
  });

  it('keeps the demo login fixtures (hashed PINs exist for demo purposes only)', () => {
    expect(roster.every((u) => !!u.hashedPin)).toBe(true);
  });

  // W7-R4 owner constraint: the support seat is a role desk on the owner's
  // domain — never a named person's mailbox at a different domain.
  it('uses a role support desk on the owner domain, not a personal support address', () => {
    const support = roster.find((u) => u.role === 'support');
    expect(support).toBeDefined();
    expect(support!.email).toBe('support@burgonomics.com');
    expect(support!.name).toBe('[DEMO] Support Desk');
    for (const user of roster) {
      expect(user.email.toLowerCase()).not.toContain('priya.support');
    }
  });
});

describe('isPermissionDenied', () => {
  it('recognizes FirestoreError code permission-denied (an honest empty)', () => {
    expect(isPermissionDenied({ code: 'permission-denied' })).toBe(true);
  });

  it('never treats other errors as permission-denied (they surfacing, not seeding)', () => {
    expect(isPermissionDenied({ code: 'unavailable' })).toBe(false);
    expect(isPermissionDenied(new Error('boom'))).toBe(false);
    expect(isPermissionDenied(null)).toBe(false);
    expect(isPermissionDenied(undefined)).toBe(false);
  });
});

describe('normalizeTeamUserDoc — lastActiveAt never aborts the roster', () => {
  it('keeps a real timestamp and a valid seconds object', () => {
    expect(normalizeTeamUserDoc('u1', { lastActiveAt: 1_700_000_000_000 }).lastActiveAt).toBe(
      new Date(1_700_000_000_000).toISOString(),
    );
    expect(normalizeTeamUserDoc('u1', { lastActiveAt: { seconds: 1_700_000_000 } }).lastActiveAt).toBe(
      new Date(1_700_000_000 * 1000).toISOString(),
    );
  });

  it('returns undefined for finite numbers outside the Date range instead of throwing', () => {
    // `new Date(1e20).toISOString()` throws RangeError: the old code aborted the
    // whole roster render on one malformed row.
    expect(() => normalizeTeamUserDoc('u1', { lastActiveAt: 1e20 })).not.toThrow();
    expect(normalizeTeamUserDoc('u1', { lastActiveAt: 1e20 }).lastActiveAt).toBeUndefined();
    expect(normalizeTeamUserDoc('u1', { lastActiveAt: Number.MAX_VALUE }).lastActiveAt).toBeUndefined();
    expect(normalizeTeamUserDoc('u1', { lastActiveAt: -1e20 }).lastActiveAt).toBeUndefined();
  });

  it('returns undefined for an out-of-range seconds object instead of throwing', () => {
    expect(() => normalizeTeamUserDoc('u1', { lastActiveAt: { seconds: 1e20 } })).not.toThrow();
    expect(normalizeTeamUserDoc('u1', { lastActiveAt: { seconds: 1e20 } }).lastActiveAt).toBeUndefined();
    expect(
      normalizeTeamUserDoc('u1', { lastActiveAt: { seconds: Number.MAX_VALUE } }).lastActiveAt,
    ).toBeUndefined();
  });

  it('one malformed roster row does not fail the others', () => {
    const raw = [
      { name: 'Bad Time', lastActiveAt: 1e20 },
      { name: 'Good Time', lastActiveAt: 1_700_000_000_000 },
      { name: 'Bad Seconds', lastActiveAt: { seconds: 1e20 } },
      { name: 'No Time' },
    ];
    const roster = raw.map((doc, index) => normalizeTeamUserDoc(`u${index}`, doc));

    expect(roster.map((row) => row.name)).toEqual(['Bad Time', 'Good Time', 'Bad Seconds', 'No Time']);
    expect(roster[0].lastActiveAt).toBeUndefined();
    expect(roster[1].lastActiveAt).toBe(new Date(1_700_000_000_000).toISOString());
    expect(roster[2].lastActiveAt).toBeUndefined();
    expect(roster[3].lastActiveAt).toBeUndefined();
  });
});

describe('mergeStaffRegistryRow (admins authority + users profile)', () => {
  it('keeps the registry role and scope even when the profile claims a stronger role', () => {
    const row = mergeStaffRegistryRow(
      'u1',
      { role: 'branch_staff', branchIds: ['b1'], cityIds: ['Surat'], active: true },
      {
        role: 'brand_owner',
        branchIds: ['b2'],
        cityIds: [],
        name: 'Asha Patel',
        email: 'asha@example.in',
        active: true,
        pinSet: false,
      },
    );

    expect(row.role).toBe('branch_staff');
    expect(row.branchIds).toEqual(['b1']);
    expect(row.cityIds).toEqual(['Surat']);
    expect(row.name).toBe('Asha Patel');
    expect(row.email).toBe('asha@example.in');
    expect(row.active).toBe(true);
  });

  it('lets an explicit suspension on either row win', () => {
    expect(
      mergeStaffRegistryRow('u1', { role: 'branch_owner', active: true }, { active: false }).active,
    ).toBe(false);
    expect(
      mergeStaffRegistryRow('u1', { role: 'branch_owner', active: false }, { active: true }).active,
    ).toBe(false);
  });

  it('keeps a registry row with no profile and claims no PIN or activation', () => {
    const row = mergeStaffRegistryRow('u1', { role: 'branch_owner' }, null);
    expect(row.id).toBe('u1');
    expect(row.role).toBe('branch_owner');
    expect(row.pinSet).toBe(false);
    // Fail-closed: the server denies a profile without `active === true`.
    expect(row.active).toBe(false);
  });

  it('a profile with a missing active flag is NOT shown active', () => {
    const row = mergeStaffRegistryRow('u1', { role: 'branch_staff' }, { name: 'Asha' });
    expect(row.active).toBe(false);
    const provisioned = mergeStaffRegistryRow(
      'u1',
      { role: 'branch_staff' },
      { name: 'Asha', active: true },
    );
    expect(provisioned.active).toBe(true);
  });
});
