import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

// The mapping is pure; the module around it wires Firebase and auth. Keep the
// test hermetic so it never needs a project id.
vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ user: null }) }));

import { mapFranchiseLead } from './useFranchiseLeads';

/**
 * The customer form and the Partner pipeline used different collections and
 * different field names, so every live lead was invisible to staff. These
 * tests pin the one mapping and the one collection the hook must use.
 */
describe('franchise lead mapping', () => {
  it('maps the customer-form shape (name / message) onto the pipeline shape', () => {
    const lead = mapFranchiseLead('lead_1', {
      name: 'Asha Patel',
      phone: '+919876543210',
      city: 'Pune',
      message: 'Interested in a franchise',
      createdAt: '2026-12-26T10:00:00.000Z',
    });
    expect(lead).toMatchObject({
      id: 'lead_1',
      applicantName: 'Asha Patel',
      phone: '+919876543210',
      city: 'Pune',
      notes: 'Interested in a franchise',
      status: 'new',
    });
    // An absent band stays absent — the pipeline prints "Not provided".
    expect(lead.investmentBudget).toBeUndefined();
    expect(lead.commercialSpace).toBeUndefined();
    expect(lead.email).toBeUndefined();
  });

  it('keeps the legacy inquiry shape and rejects an unknown status/band', () => {
    const lead = mapFranchiseLead('lead_2', {
      applicantName: 'Vikram Singhania',
      phone: '+919820155432',
      email: 'vikram@example.test',
      city: 'Mumbai',
      investmentBudget: '50L-1Cr',
      commercialSpace: 'owned',
      notes: 'Ready for fit-out',
      status: 'approved',
    });
    expect(lead.investmentBudget).toBe('50L-1Cr');
    expect(lead.commercialSpace).toBe('owned');
    expect(lead.email).toBe('vikram@example.test');
    expect(lead.status).toBe('approved');

    const unknown = mapFranchiseLead('lead_3', {
      name: 'Nobody',
      phone: '123456',
      city: 'Surat',
      status: 'decided-by-nobody',
      investmentBudget: '10Cr+',
      commercialSpace: 'rooftop',
    });
    expect(unknown.status).toBe('new');
    expect(unknown.investmentBudget).toBeUndefined();
    expect(unknown.commercialSpace).toBeUndefined();
  });

  it('reads and updates the same collection the customer form writes', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./useFranchiseLeads.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain("collection(db, 'franchise_leads')");
    expect(source).toContain("doc(db, 'franchise_leads', leadId)");
    expect(source).not.toContain("collection(db, 'franchise_inquiries')");
    expect(source).not.toContain("doc(db, 'franchise_inquiries', leadId)");
  });
});
