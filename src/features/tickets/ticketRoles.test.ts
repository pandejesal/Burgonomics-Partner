import { describe, expect, it } from 'vitest';
import {
  TICKET_ESCALATE_ROLES,
  TICKET_RESOLVE_ROLES,
  canEscalateTicketRole,
  canResolveTicketRole,
} from './ticketRoles';

describe('ticket role matrices mirror the server gates', () => {
  it('resolve/resolveNote admits brand_owner, developer, support, branch_owner only', () => {
    expect([...TICKET_RESOLVE_ROLES].sort()).toEqual([
      'branch_owner',
      'brand_owner',
      'developer',
      'support',
    ]);
    for (const role of ['brand_owner', 'developer', 'support', 'branch_owner']) {
      expect(canResolveTicketRole(role), role).toBe(true);
    }
    for (const role of ['branch_staff', 'regional_manager', 'customer', 'superadmin', '', null, undefined]) {
      expect(canResolveTicketRole(role), String(role)).toBe(false);
    }
  });

  it('escalate also admits branch_staff and excludes regional_manager', () => {
    expect([...TICKET_ESCALATE_ROLES].sort()).toEqual([
      'branch_owner',
      'branch_staff',
      'brand_owner',
      'developer',
      'support',
    ]);
    for (const role of ['brand_owner', 'developer', 'support', 'branch_owner', 'branch_staff']) {
      expect(canEscalateTicketRole(role), role).toBe(true);
    }
    for (const role of ['regional_manager', 'customer', 'superadmin', '', null, undefined]) {
      expect(canEscalateTicketRole(role), String(role)).toBe(false);
    }
  });
});
