import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * F9 (W15): the header said "the 500 most recent customer profiles" even on
 * the outlet/city-filtered path, where each server query is capped BEFORE the
 * in-memory newest-first sort. The unfiltered brand-wide claim may only render
 * where it is true.
 */
const h = vi.hoisted(() => ({
  selectedCity: 'all' as string | null,
  selectedBranchId: 'all' as string | null,
  role: 'brand_owner',
  isLoading: false,
  isError: false,
}));

vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: h.role } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedCity: h.selectedCity, selectedBranchId: h.selectedBranchId }),
}));
vi.mock('@/hooks/useCustomers', async (original) => {
  const actual = await original<typeof import('@/hooks/useCustomers')>();
  return {
    ...actual,
    useCustomers: () => ({
      data: [],
      isLoading: h.isLoading,
      isError: h.isError,
      error: h.isError ? new Error('directory unavailable') : null,
      refetch: vi.fn(),
    }),
  };
});
vi.mock('@/features/customers', () => ({ CustomerTable: () => null }));

import { CustomersPage } from './CustomersPage';

describe('CustomersPage directory cap disclosure', () => {
  beforeEach(() => {
    h.isLoading = false;
    h.isError = false;
  });

  it('unfiltered brand-wide: claims the newest 500 only because the query orders first', () => {
    h.role = 'brand_owner';
    h.selectedCity = 'all';
    h.selectedBranchId = 'all';

    const html = renderToStaticMarkup(<CustomersPage />);

    expect(html).toContain('newest 500 customer profiles');
    expect(html).not.toContain('queried per outlet/city');
  });

  it('outlet-filtered: renders the honest per-query cap notice, never newest-500', () => {
    h.role = 'brand_owner';
    h.selectedCity = 'all';
    h.selectedBranchId = 'branch_1';

    const html = renderToStaticMarkup(<CustomersPage />);

    expect(html).toContain('queried per outlet/city');
    expect(html).not.toContain('newest 500 customer profiles');
  });

  it('branch-scoped role: the per-query notice even with no explicit filter', () => {
    h.role = 'branch_owner';
    h.selectedCity = 'all';
    h.selectedBranchId = 'all';

    const html = renderToStaticMarkup(<CustomersPage />);

    expect(html).toContain('queried per outlet/city');
    expect(html).not.toContain('newest 500 customer profiles');
  });

  it('loading: makes no cap claim before the directory arrives', () => {
    h.role = 'brand_owner';
    h.selectedCity = 'all';
    h.selectedBranchId = 'all';
    h.isLoading = true;

    const html = renderToStaticMarkup(<CustomersPage />);

    expect(html).toContain('Loading customer directory');
    expect(html).not.toContain('newest 500 customer profiles');
    expect(html).not.toContain('queried per outlet/city');
  });

  it('failed read: makes no cap claim after the directory errors', () => {
    h.role = 'brand_owner';
    h.selectedCity = 'all';
    h.selectedBranchId = 'all';
    h.isError = true;

    const html = renderToStaticMarkup(<CustomersPage />);

    expect(html).toContain('load the customer directory');
    expect(html).not.toContain('newest 500 customer profiles');
    expect(html).not.toContain('queried per outlet/city');
  });
});
