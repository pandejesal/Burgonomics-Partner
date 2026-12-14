import { describe, expect, it } from 'vitest';
import type { UserRole } from '@/types';
import { canAccessRoute, rolesForRoute } from './routePolicy';

/**
 * Contract for branch_staff ticket access: the server and firestore.rules
 * already treat branch_staff as branch-scoped ticket staff, so the client
 * policy must admit /tickets and /tickets/:id instead of bouncing a ticket
 * push to /kds. Everything else in the branch_staff scope stays denied.
 */
describe('routePolicy — branch_staff ticket access', () => {
  it.each(['/tickets', '/tickets/tkt_001', '/tickets/tkt_001/'])(
    'admits branch_staff to %s',
    (path) => {
      expect(canAccessRoute('branch_staff', path)).toBe(true);
    },
  );

  it('keeps branch_staff scoped: no customer PII, users, admin portal, settings or inbox', () => {
    for (const path of [
      '/customers',
      '/customers/cust_1',
      '/users',
      '/admin',
      '/admin/payments',
      '/settings',
      '/notifications',
    ]) {
      expect(canAccessRoute('branch_staff', path)).toBe(false);
    }
  });

  it('still admits the other ticket-console roles', () => {
    const roles: UserRole[] = [
      'branch_owner',
      'brand_owner',
      'developer',
      'support',
      'regional_manager',
    ];
    for (const role of roles) {
      expect(canAccessRoute(role, '/tickets')).toBe(true);
      expect(canAccessRoute(role, '/tickets/tkt_001')).toBe(true);
    }
  });

  it('derives branch_staff into the /tickets navigation and out of /notifications', () => {
    expect(rolesForRoute('/tickets')).toContain('branch_staff');
    expect(rolesForRoute('/tickets/tkt_001')).toContain('branch_staff');
    expect(rolesForRoute('/notifications')).not.toContain('branch_staff');
  });
});
