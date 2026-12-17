import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assessChurnRisk } from '../src/admin/pages/customerChurn';

/**
 * W1-R3-F4 — the customer dossier summary is computed from record fields only.
 *
 * It used to claim "Standard support risk index is healthy" (no such metric
 * exists) and showed a "CHURN INDEX: STABLE/MONITOR" chip derived from loyalty
 * tier, so a record with a 90+ day-old last order read "Critically At-Risk" in
 * the sentence and "STABLE" in the chip. One derivation now feeds both.
 */

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0); // 17 Dec 2026, 12:00 UTC
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

describe('assessChurnRisk — one source for the sentence and the chip', () => {
  it('flags a 90+ day gap as critical in both outputs', () => {
    const churn = assessChurnRisk({ ordersCount: 4, lastOrderDate: daysAgo(120) }, NOW);
    expect(churn.level).toBe('critical');
    expect(churn.chip).toBe('CRITICAL');
    expect(churn.sentence).toMatch(/critically at risk/i);
  });

  it('flags a 46-90 day gap as medium', () => {
    const churn = assessChurnRisk({ ordersCount: 4, lastOrderDate: daysAgo(60) }, NOW);
    expect(churn.chip).toBe('MEDIUM');
    expect(churn.sentence).toMatch(/medium churn risk/i);
  });

  it('flags a recent order as low', () => {
    const churn = assessChurnRisk({ ordersCount: 4, lastOrderDate: daysAgo(3) }, NOW);
    expect(churn.chip).toBe('LOW');
    expect(churn.sentence).toMatch(/low churn risk/i);
  });

  it('never invents a reading for a customer with no orders', () => {
    const churn = assessChurnRisk({ ordersCount: 0, lastOrderDate: daysAgo(500) }, NOW);
    expect(churn.level).toBe('none');
    expect(churn.chip).toBe('NO HISTORY');
    expect(churn.sentence).toMatch(/cannot be measured/i);
  });

  it('never invents a reading from an unusable date', () => {
    const churn = assessChurnRisk({ ordersCount: 2, lastOrderDate: 'not-a-date' }, NOW);
    expect(churn.level).toBe('unknown');
    expect(churn.chip).toBe('UNKNOWN');
    expect(churn.sentence).toMatch(/cannot be measured/i);
  });

  it('a future last-order date reads as low, not negative days', () => {
    const churn = assessChurnRisk(
      { ordersCount: 1, lastOrderDate: new Date(NOW + 86_400_000).toISOString() },
      NOW,
    );
    expect(churn.level).toBe('low');
  });

  it('the chip is derived from the same assessment, never loyalty tier', () => {
    // Two records with identical order recency but different spend/tier read
    // the same churn chip — tier must not move it.
    const a = assessChurnRisk({ ordersCount: 2, lastOrderDate: daysAgo(120) }, NOW);
    const b = assessChurnRisk({ ordersCount: 40, lastOrderDate: daysAgo(120) }, NOW);
    expect(a).toEqual(b);
  });

  it('the dossier source carries no invented support-risk index claim', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/admin/pages/AdminCustomerProfilePage.tsx'),
      'utf8',
    );
    expect(src).not.toMatch(/support risk index/i);
    expect(src).not.toContain('CHURN INDEX');
    expect(src).toContain('assessChurnRisk');
  });
});
