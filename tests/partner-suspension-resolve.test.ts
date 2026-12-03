import { describe, it, expect, vi, beforeEach } from 'vitest';

// Suspension + role-authority contract for the REAL resolveUserProfile.
//
// - A suspended operator (admins/{uid}.active === false, or the users/{uid}
//   suspension mirror === false) resolves to null: no session, no UI.
// - Operator role comes ONLY from admins/{uid} (token claims as a last
//   resort when no admins doc exists). users/{uid}.role is brand-writable
//   and is never trusted for the operator UI.
// - Missing `active` reads as legacy-active: the flag postdates existing
//   docs, so only an explicit false suspends.

const { docSnapshots } = vi.hoisted(() => {
  const docSnapshots: Record<string, any> = {};
  return { docSnapshots };
});

vi.mock('@/config/firebase', () => ({
  auth: {},
  db: {},
}));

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
    getIdTokenResult: async () => ({ claims }),
  }) as any;

describe('Partner suspension + role-authority contract (real resolveUserProfile)', () => {
  beforeEach(() => {
    for (const key of Object.keys(docSnapshots)) delete docSnapshots[key];
  });

  it('refuses a suspended admins doc (active === false) even with a valid role', async () => {
    docSnapshots['admins/uid_suspended'] = {
      role: 'branch_staff',
      branchIds: ['branch_surat_01'],
      active: false,
    };
    await expect(resolveUserProfile(firebaseUser('uid_suspended'))).resolves.toBeNull();
  });

  it('refuses when the users/{uid} suspension mirror is false even if the admins doc is silent', async () => {
    docSnapshots['admins/uid_mirror'] = { role: 'branch_staff', branchIds: ['branch_surat_01'] };
    docSnapshots['users/uid_mirror'] = { active: false };
    await expect(resolveUserProfile(firebaseUser('uid_mirror'))).resolves.toBeNull();
  });

  it('refuses a users profile suspended with no admins doc, before reaching token claims', async () => {
    docSnapshots['users/uid_nosuch_admin'] = { active: false };
    const profile = await resolveUserProfile(
      firebaseUser('uid_nosuch_admin', { role: 'branch_staff', branchIds: ['branch_surat_01'] })
    );
    expect(profile).toBeNull();
  });

  it('takes the displayed role from the admins doc, never from a forged users/{uid}.role', async () => {
    docSnapshots['admins/uid_forged'] = { role: 'branch_staff', branchIds: ['branch_surat_01'] };
    docSnapshots['users/uid_forged'] = { role: 'brand_owner', active: true };
    const profile = await resolveUserProfile(firebaseUser('uid_forged'));
    expect(profile?.role).toBe('branch_staff');
  });

  it('grants nothing on a users-doc role alone (no admins doc, no token claim)', async () => {
    docSnapshots['users/uid_roleonly'] = { role: 'branch_owner', branchIds: ['branch_surat_01'] };
    await expect(resolveUserProfile(firebaseUser('uid_roleonly'))).resolves.toBeNull();
  });

  it('keeps the token claim as a last resort when no admins doc exists', async () => {
    const profile = await resolveUserProfile(
      firebaseUser('uid_claims', { role: 'support', branchIds: ['branch_surat_01'] })
    );
    expect(profile?.role).toBe('support');
  });

  it('admits an explicitly active admin unaffected', async () => {
    docSnapshots['admins/uid_active'] = {
      role: 'branch_owner',
      branchIds: ['branch_surat_01'],
      active: true,
    };
    const profile = await resolveUserProfile(firebaseUser('uid_active'));
    expect(profile?.role).toBe('branch_owner');
  });

  it('treats a legacy admins doc without active as active (explicit false suspends)', async () => {
    docSnapshots['admins/uid_legacy'] = { role: 'branch_staff', branchIds: ['branch_surat_01'] };
    const profile = await resolveUserProfile(firebaseUser('uid_legacy'));
    expect(profile?.role).toBe('branch_staff');
  });
});
