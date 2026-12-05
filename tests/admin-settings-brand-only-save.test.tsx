import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * app_settings is publicly readable (the customer app reads it) but its WRITE
 * is brand-only (`allow write: if isBrandOwner()`). regional_manager holds
 * admin.settings.manage, so the page is legitimately reachable — but offering
 * a save that Firestore always denies is the defect. The page must render the
 * values read-only with an explicit brand-only notice, and keep full editing
 * for brand roles.
 */
const state = vi.hoisted(() => ({ role: 'regional_manager' }));

vi.mock('@/admin/hooks/useAdmin', () => ({
  useAdmin: () => ({
    role: state.role,
    hasPermission: (permission: string) =>
      permission === 'admin.developer' &&
      (state.role === 'brand_owner' || state.role === 'developer'),
  }),
}));
vi.mock('@/core/config/firebase', () => ({ db: { id: 'fake-db' } }));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
}));

import { AdminSettingsPage } from '../src/admin/pages/AdminSettingsPage';

const renderSettings = () =>
  renderToStaticMarkup(
    <MemoryRouter>
      <AdminSettingsPage />
    </MemoryRouter>,
  );

const notice = 'Read-only for your role';

beforeEach(() => {
  state.role = 'regional_manager';
});

describe('partner settings save is brand-only', () => {
  it('regional_manager gets a read-only page with an honest brand-only notice', () => {
    const html = renderSettings();
    expect(html).toContain(notice);
    expect(html).toContain('brand-only');
    // The form fieldset is disabled, so the submit can never reach Firestore.
    expect(html).toContain('<fieldset disabled=""');
  });

  it('support is not brand either — same read-only state', () => {
    state.role = 'support';
    const html = renderSettings();
    expect(html).toContain(notice);
    expect(html).toContain('<fieldset disabled=""');
  });

  it('brand_owner keeps an enabled save', () => {
    state.role = 'brand_owner';
    const html = renderSettings();
    expect(html).not.toContain(notice);
    expect(html).toContain('<fieldset class=');
    expect(html).not.toContain('<fieldset disabled=""');
  });

  it('developer keeps an enabled save', () => {
    state.role = 'developer';
    const html = renderSettings();
    expect(html).not.toContain(notice);
    expect(html).not.toContain('<fieldset disabled=""');
  });
});
