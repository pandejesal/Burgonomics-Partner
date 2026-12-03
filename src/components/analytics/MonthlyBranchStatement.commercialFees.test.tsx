import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MonthlyBranchStatement } from './MonthlyBranchStatement';
import type { MonthlyStatementRow } from '@/hooks/useAnalytics';

/**
 * The statement fee columns (Fee / Collected / Due) are commercial terms:
 * roles that may not view them get a neutral placeholder, never a value —
 * and never the value smuggled into a tooltip/title.
 */
const row = (over: Partial<MonthlyStatementRow> = {}): MonthlyStatementRow => ({
  branchId: 'branch_surat_01',
  branchName: 'Surat Adajan Outlet',
  city: 'Surat',
  linkedAccountId: 'unlinked',
  linkedStatus: 'retired',
  razorpayEarnings: 50000,
  cashEarnings: 12000,
  courierOnCash: 800,
  fee: 2500,
  collected: 2000,
  due: 500,
  ...over,
});

const month = (rows: MonthlyStatementRow[]) => ({
  monthKey: '2026-11',
  label: 'November 2026',
  rows,
  available: true as const,
});

describe('MonthlyBranchStatement — commercial fee visibility', () => {
  it('shows no fee value to roles that may not view commercial terms', () => {
    const html = renderToStaticMarkup(
      <MonthlyBranchStatement current={month([row()])} previous={month([])} canViewFees={false} />,
    );

    // Operational money stays visible; commercial terms do not.
    expect(html).toContain('50,000');
    expect(html).not.toContain('2,500');
    expect(html).not.toContain('500');
    expect(html).not.toMatch(/title="[^"]*2,500/);
    expect(html).not.toMatch(/title="[^"]*500/);
  });

  it('shows the fee columns to brand roles', () => {
    const html = renderToStaticMarkup(
      <MonthlyBranchStatement current={month([row()])} previous={month([])} canViewFees />,
    );

    expect(html).toContain('2,500');
    expect(html).toContain('2,000');
  });

  it('hides fee values by default (fail closed when the caller forgets the role)', () => {
    const html = renderToStaticMarkup(
      <MonthlyBranchStatement current={month([row()])} previous={month([])} />,
    );

    expect(html).not.toContain('2,500');
  });
});
