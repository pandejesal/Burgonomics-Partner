/**
 * The launch Broadcast action was REMOVED for every role (audit fix 3): it
 * fanned out to `upcoming_<branchId>`, which the server rejects and no
 * customer subscribes to. A coming_soon outlet now shows the honest
 * "Launch push unavailable" state instead of a button that can only fail —
 * for brand_owner/developer/support exactly as for regional_manager (this
 * file previously pinned the old per-role Broadcast visibility).
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'brand_owner' as string }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { role: auth.role, branchIds: ['branch_1'] } }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [
      {
        id: 'branch_1',
        name: 'Surat Adajan',
        city: 'Surat',
        address: 'Adajan',
        phone: '+91 90000 00000',
        active: false,
        status: 'coming_soon',
        coordinates: { lat: 21.19, lng: 72.79 },
      },
    ],
    isLoading: false,
    createBranch: {},
    activateStore: {},
    updateBranchSettings: {},
    toggleBranchStatus: {},
  }),
}));
vi.mock('@/features/branches/components/BranchConfigModal', () => ({
  BranchConfigModal: () => null,
}));
vi.mock('@/components/stores/BranchSettingsModal', () => ({ BranchSettingsModal: () => null }));
vi.mock('@/components/stores/FranchiseLeadsPipeline', () => ({ FranchiseLeadsPipeline: () => null }));

import { BranchesPage } from '../src/pages/BranchesPage';

const render = () =>
  renderToStaticMarkup(
    <MemoryRouter>
      <BranchesPage />
    </MemoryRouter>
  );

beforeEach(() => {
  auth.role = 'brand_owner';
});

describe('coming-soon launch push — honest unavailable for every role', () => {
  it.each(['brand_owner', 'developer', 'support', 'regional_manager'])(
    '%s sees "Launch push unavailable" and no Broadcast action',
    (role) => {
      auth.role = role;
      const html = render();
      expect(html).toContain('Launch push unavailable');
      expect(html).not.toContain('Broadcast');
    },
  );
});
