import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The auth profile's `name` is the chat identity the partner app sends. It
 * must come from a stored admins/users display field, or from the exact role
 * fallback — never from an email prefix, a token display name or free text.
 */

const { docSnapshots } = vi.hoisted(() => ({ docSnapshots: {} as Record<string, unknown> }));

vi.mock('@/config/firebase', () => ({ auth: {}, db: {} }));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: unknown, col: string, id: string) => ({ col, id })),
  getDoc: vi.fn(async (ref: { col: string; id: string }) => {
    const data = docSnapshots[`${ref.col}/${ref.id}`];
    return { exists: () => data !== undefined, data: () => data };
  }),
  Timestamp: { now: () => 'MOCK_NOW' },
}));

import { resolveUserProfile } from '../src/stores/authStore';

const firebaseUser = (uid: string, claims: Record<string, unknown> = {}) =>
  ({
    uid,
    email: `${uid}@example.com`,
    displayName: 'Firebase Auth Display Name',
    getIdTokenResult: async () => ({ claims }),
  }) as any;

beforeEach(() => {
  for (const key of Object.keys(docSnapshots)) delete docSnapshots[key];
});

describe('auth profile name is a valid chat sender identity', () => {
  it('uses the stored admins fullName ahead of the users name', async () => {
    docSnapshots['admins/uid_a'] = { role: 'branch_owner', fullName: '  Ravi Shah  ' };
    docSnapshots['users/uid_a'] = { active: true, name: 'Other Display Name' };

    const profile = await resolveUserProfile(firebaseUser('uid_a'));

    expect(profile?.name).toBe('Ravi Shah');
    expect(profile?.name).not.toContain('@');
  });

  it('accepts name and displayName from the admins registry', async () => {
    docSnapshots['admins/uid_b'] = { role: 'developer', name: 'Ada Lovelace' };
    expect((await resolveUserProfile(firebaseUser('uid_b')))?.name).toBe('Ada Lovelace');

    docSnapshots['admins/uid_c'] = { role: 'support', displayName: 'Meera Iyer' };
    expect((await resolveUserProfile(firebaseUser('uid_c')))?.name).toBe('Meera Iyer');
  });

  it('falls back to the stored users fullName when the admin has no name', async () => {
    docSnapshots['admins/uid_d'] = { role: 'branch_staff' };
    docSnapshots['users/uid_d'] = { active: true, fullName: 'Kitchen Lead' };

    expect((await resolveUserProfile(firebaseUser('uid_d')))?.name).toBe('Kitchen Lead');
  });

  it('caps a stored name at 120 characters', async () => {
    docSnapshots['admins/uid_long'] = { role: 'brand_owner', fullName: 'X'.repeat(200) };
    expect((await resolveUserProfile(firebaseUser('uid_long')))?.name).toBe('X'.repeat(120));
  });

  it.each([
    ['support', 'Support'],
    ['brand_owner', 'Administrator'],
    ['developer', 'Administrator'],
    ['branch_owner', 'Staff Member'],
    ['branch_staff', 'Staff Member'],
    ['regional_manager', 'Staff Member'],
  ])('uses the exact %s role label when no stored name exists', async (role, expected) => {
    docSnapshots[`admins/uid_${role}`] = { role };
    docSnapshots[`users/uid_${role}`] = { active: true };

    const profile = await resolveUserProfile(firebaseUser(`uid_${role}`));

    expect(profile?.name).toBe(expected);
    expect(profile?.name).not.toContain('@');
    expect(profile?.name).not.toContain('Operator');
  });

  it('never uses an email prefix or the Firebase display name as a fallback', async () => {
    docSnapshots['admins/uid_email'] = { role: 'branch_owner' };

    const profile = await resolveUserProfile(firebaseUser('uid_email'));

    expect(profile?.name).toBe('Staff Member');
    expect(profile?.name).not.toBe('uid_email');
    expect(profile?.name).not.toBe('Firebase Auth Display Name');
  });

  it('uses the stored users name for a token-claim operator with no admins doc', async () => {
    docSnapshots['users/uid_claim_named'] = { active: true, name: 'Token Operator Name' };

    const profile = await resolveUserProfile(
      firebaseUser('uid_claim_named', { role: 'support', branchIds: [] })
    );

    expect(profile?.role).toBe('support');
    expect(profile?.name).toBe('Token Operator Name');
  });

  it('uses the role label for a token-claim operator with no stored name', async () => {
    const profile = await resolveUserProfile(
      firebaseUser('uid_claim_noname', { role: 'branch_staff', branchIds: [] })
    );

    expect(profile?.name).toBe('Staff Member');
    expect(profile?.name).not.toContain('@');
  });
});
