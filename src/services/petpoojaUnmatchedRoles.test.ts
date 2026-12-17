import { describe, it, expect } from 'vitest';
import type { UserRole } from '@/types';
import {
  canReviewPetpoojaUnmatched,
  PETPOOJA_UNMATCHED_REVIEW_ROLES,
} from './petpoojaUnmatchedRoles';

/**
 * Client copy of functions/src/index.ts:2183
 * (`requireRole(["brand_owner","developer","support"])`). It only decides
 * whether to OFFER the decision controls; the server remains the gate.
 */
describe('canReviewPetpoojaUnmatched', () => {
  it('mirrors the server role list exactly', () => {
    expect([...PETPOOJA_UNMATCHED_REVIEW_ROLES]).toEqual([
      'brand_owner',
      'developer',
      'support',
    ]);
  });

  it('grants brand_owner, developer and support', () => {
    for (const role of ['brand_owner', 'developer', 'support'] as UserRole[]) {
      expect(canReviewPetpoojaUnmatched(role)).toBe(true);
    }
  });

  it('fails closed for every other or absent role', () => {
    for (const role of [
      'regional_manager',
      'branch_owner',
      'branch_staff',
      'customer',
      'admin',
      '',
      null,
      undefined,
    ] as Array<UserRole | '' | null | undefined>) {
      expect(canReviewPetpoojaUnmatched(role)).toBe(false);
    }
  });
});
