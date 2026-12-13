import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  name: '   ' as string | undefined,
  email: 'very.long.operator.email.address@burgonomics.example.test',
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: {
      id: 'usr_1',
      name: state.name,
      role: 'branch_owner',
      email: state.email,
      branchIds: ['branch_flagship_01'],
    },
    signOut: vi.fn(),
  }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: (selector: (s: { selectedBranchId: string | null }) => unknown) =>
    selector({ selectedBranchId: null }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [{ id: 'branch_flagship_01', name: 'Indiranagar Flagship Outlet With A Very Long Name' }],
    isLoading: false,
  }),
}));
vi.mock('@/features/settings', () => ({
  ThermalPrinterSettings: () => null,
  AudioNotificationTester: () => null,
  StoreOperatingToggle: () => null,
}));
vi.mock('@/components/LegalLinks', () => ({ LegalLinks: () => null }));
vi.mock('@/components/admin/DevDiagnosticsModal', () => ({ DevDiagnosticsModal: () => null }));

import { SettingsPage } from './SettingsPage';

beforeEach(() => {
  state.name = '   ';
  state.email = 'very.long.operator.email.address@burgonomics.example.test';
});

describe('SettingsPage edge cases', () => {
  it('whitespace-only operator name falls back to a visible heading and avatar initial', () => {
    const html = renderToStaticMarkup(<SettingsPage />);
    expect(html).toContain('>Store Operator</h3>');
    expect(html).toMatch(/w-11 h-11[^>]*>B<\/div>/);
  });

  it('trims surrounding whitespace from a real operator name', () => {
    state.name = '  Chef Mario  ';
    const html = renderToStaticMarkup(<SettingsPage />);
    expect(html).toContain('>Chef Mario</h3>');
    expect(html).toMatch(/w-11 h-11[^>]*>C<\/div>/);
  });

  it('exposes the full truncated email via title', () => {
    const html = renderToStaticMarkup(<SettingsPage />);
    expect(html).toContain(`title="${state.email}"`);
    expect(html).toContain(`>${state.email}</p>`);
  });

  it('exposes the full truncated outlet name via title', () => {
    const html = renderToStaticMarkup(<SettingsPage />);
    expect(html).toContain('title="Indiranagar Flagship Outlet With A Very Long Name"');
  });
});
