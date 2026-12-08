import { describe, expect, it } from 'vitest';
import type { UserRole } from '@/types';
import {
  CHAT_SENDER_NAME_MAX_LENGTH,
  CHAT_ROLE_FALLBACK_NAMES,
  resolveChatDisplayName,
  type ChatDisplayNameInput,
} from './chatSenderName';

describe('resolveChatDisplayName', () => {
  it('uses the stored admins name for staff, ahead of the users name', () => {
    expect(
      resolveChatDisplayName({
        role: 'branch_owner',
        adminsDoc: { fullName: 'Outlet Owner' },
        usersDoc: { name: 'Other Name' },
      })
    ).toBe('Outlet Owner');
  });

  it('accepts fullName, name and displayName from the admin registry', () => {
    expect(
      resolveChatDisplayName({ role: 'developer', adminsDoc: { name: '  Ada Lovelace  ' } })
    ).toBe('Ada Lovelace');
    expect(
      resolveChatDisplayName({ role: 'support', adminsDoc: { displayName: 'Support Agent' } })
    ).toBe('Support Agent');
    expect(
      resolveChatDisplayName({ role: 'regional_manager', adminsDoc: { fullName: 'Regional Lead' } })
    ).toBe('Regional Lead');
  });

  it('uses the stored users name for customers and never an admin name', () => {
    expect(
      resolveChatDisplayName({
        role: 'customer',
        usersDoc: { name: 'Asha' },
        adminsDoc: { fullName: 'Staff Identity' },
      })
    ).toBe('Asha');
  });

  it('falls back to the stored users display fields for staff with no admins name', () => {
    expect(
      resolveChatDisplayName({ role: 'branch_staff', usersDoc: { displayName: 'Kitchen Lead' } })
    ).toBe('Kitchen Lead');
  });

  it('uses the exact role label when no stored name exists', () => {
    const roles: UserRole[] = [
      'customer',
      'support',
      'brand_owner',
      'developer',
      'regional_manager',
      'branch_owner',
      'branch_staff',
    ];
    for (const role of roles) {
      expect(resolveChatDisplayName({ role })).toBe(CHAT_ROLE_FALLBACK_NAMES[role]);
    }
    expect(resolveChatDisplayName({ role: 'support' })).toBe('Support');
    expect(resolveChatDisplayName({ role: 'brand_owner' })).toBe('Administrator');
    expect(resolveChatDisplayName({ role: 'developer' })).toBe('Administrator');
    expect(resolveChatDisplayName({ role: 'branch_staff' })).toBe('Staff Member');
    expect(resolveChatDisplayName({ role: 'branch_owner' })).toBe('Staff Member');
    expect(resolveChatDisplayName({ role: 'regional_manager' })).toBe('Staff Member');
    expect(resolveChatDisplayName({ role: 'customer' })).toBe('Customer');
  });

  it('ignores whitespace-only and non-string stored values', () => {
    expect(
      resolveChatDisplayName({
        role: 'support',
        adminsDoc: { fullName: '   ' },
        usersDoc: { name: 42 },
      })
    ).toBe('Support');
    expect(resolveChatDisplayName({ role: 'customer', usersDoc: { name: '' } })).toBe('Customer');
    expect(resolveChatDisplayName({ role: 'branch_staff', adminsDoc: { name: null } })).toBe(
      'Staff Member'
    );
  });

  it('never derives a name from the Auth user email or display name', () => {
    const profile = {
      role: 'branch_owner',
      firebaseUser: { email: 'operator@example.com', displayName: 'Auth Display' },
    } as unknown as ChatDisplayNameInput;
    expect(resolveChatDisplayName(profile)).toBe('Staff Member');
    expect(resolveChatDisplayName(profile)).not.toContain('@');
  });

  it('trims and caps a stored name at 120 characters', () => {
    const longName = `  ${'A'.repeat(CHAT_SENDER_NAME_MAX_LENGTH + 40)}  `;
    const resolved = resolveChatDisplayName({ role: 'developer', adminsDoc: { fullName: longName } });
    expect(resolved).toHaveLength(CHAT_SENDER_NAME_MAX_LENGTH);
    expect(resolved).toBe('A'.repeat(CHAT_SENDER_NAME_MAX_LENGTH));
  });

  it('trims and caps an already-resolved profile name', () => {
    const resolved = resolveChatDisplayName({
      role: 'branch_staff',
      name: `  ${'B'.repeat(CHAT_SENDER_NAME_MAX_LENGTH + 10)}  `,
    });
    expect(resolved).toBe('B'.repeat(CHAT_SENDER_NAME_MAX_LENGTH));
  });
});
