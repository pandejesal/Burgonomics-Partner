// @vitest-environment jsdom
/**
 * Review finding 4: this page called browser-local CRM history an "Audited"
 * ledger and claimed wallet passes were distributed via QR/push, although it
 * only writes a shared template to app_settings/loyalty_config.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/core/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  getDoc: vi.fn().mockResolvedValue({ exists: () => false }),
  setDoc: vi.fn().mockResolvedValue(undefined),
}));

import { AdminLoyaltyConfigPage } from './AdminLoyaltyConfigPage';

describe('AdminLoyaltyConfigPage truthfulness', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  const renderPage = () =>
    renderToStaticMarkup(
      <MemoryRouter>
        <AdminLoyaltyConfigPage />
      </MemoryRouter>,
    );

  it('labels local CRM events as a browser cache, not an audited ledger', () => {
    const html = renderPage();
    expect(html).toContain('Local CRM Points History (Browser Cache)');
    expect(html).toContain('not the authoritative audit log');
    expect(html).toContain('Local browser cache only');
    expect(html).not.toContain('Consolidated Points Modification Ledger (Audited)');
  });

  it('does not claim wallet passes are distributed', () => {
    const html = renderPage();
    expect(html).toContain('No pass is sent to customer phones');
    expect(html).toContain('template in app_settings/loyalty_config');
    expect(html).not.toContain('Distributed securely via QR link');
    expect(html).not.toContain('barcodes distributed to customer phones');
  });
});
