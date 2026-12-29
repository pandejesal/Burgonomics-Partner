/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Stage 06 launch policy (`stages/06_customers/CONTEXT.md`): "Customer CSV export
 * and marketing sync are not authorised launch operations." CustomersPage must
 * never render a CRM CSV export control or trigger a CSV download.
 */
const h = vi.hoisted(() => ({
  exportToCsv: vi.fn(),
}));

vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: 'brand_owner' } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedCity: 'all', selectedBranchId: 'all' }),
}));
vi.mock('@/hooks/useCustomers', async (original) => {
  const actual = await original<typeof import('@/hooks/useCustomers')>();
  return {
    ...actual,
    useCustomers: () => ({
      data: [
        {
          id: 'cust_1',
          name: 'Aarav Shah',
          phone: '+91 98250 11223',
          email: 'aarav@example.com',
          segment: 'VIP',
          totalOrders: 6,
          totalSpend: 4500,
          favoriteBranchName: 'Surat',
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
      lifetimeDegraded: false,
    }),
  };
});
vi.mock('@/features/customers', () => ({ CustomerTable: () => null }));
vi.mock('@/utils/exportCsv', () => ({ exportToCsv: h.exportToCsv }));

import { CustomersPage } from './CustomersPage';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('CustomersPage Stage 06 CSV export policy', () => {
  let container: HTMLDivElement;
  let root: Root;
  let anchorClickSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    h.exportToCsv.mockClear();
    anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    anchorClickSpy.mockRestore();
  });

  it('renders the loaded CRM directory without any CSV export button', () => {
    act(() => root.render(<CustomersPage />));

    expect(container.textContent).toContain('Customer 360 & CRM');
    expect(container.textContent).not.toMatch(/Export\s+CRM/i);
    expect(container.textContent).not.toMatch(/\.csv/i);

    const buttons = Array.from(container.querySelectorAll('button'));
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.textContent ?? '').not.toMatch(/csv|export/i);
    }
    expect(container.querySelector('a[download]')).toBeNull();
  });

  it('never calls the CSV exporter or triggers a download from any rendered control', () => {
    act(() => root.render(<CustomersPage />));

    const buttons = Array.from(container.querySelectorAll('button'));
    for (const button of buttons) {
      act(() => button.click());
    }

    expect(h.exportToCsv).not.toHaveBeenCalled();
    expect(anchorClickSpy).not.toHaveBeenCalled();
  });
});
