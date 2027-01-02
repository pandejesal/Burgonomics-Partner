/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  user: { id: 'u1', role: 'regional_manager', branchIds: ['branch_1'] } as {
    id: string;
    role: string;
    branchIds: string[];
  },
  applyStaffStoreStatus: vi.fn(),
  updateBranchSettings: vi.fn(async () => ({})),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector?: (s: { user: typeof h.user }) => unknown) =>
    selector ? selector({ user: h.user }) : { user: h.user },
}));

vi.mock('@/features/stores/services/storeOperatingStatus', () => ({
  applyStaffStoreStatus: h.applyStaffStoreStatus,
  refreshBranchCache: vi.fn(async () => undefined),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: [],
    isLoading: false,
    updateBranchSettings: {
      mutateAsync: h.updateBranchSettings,
      isPending: false,
    },
  }),
}));

import { StoreOperatingToggle } from './StoreOperatingToggle';

const branch = {
  id: 'branch_1',
  name: 'HL Road',
  city: 'Ahmedabad',
  address: 'HL Road',
  phone: '+919820011223',
  active: true,
  acceptingOrdersStatus: 'open' as const,
  prepTimeMinutes: 20,
  coordinates: { lat: 23.05, lng: 72.51 },
};

describe('StoreOperatingToggle role gating', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    h.applyStaffStoreStatus.mockReset();
    h.updateBranchSettings.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container.remove();
  });

  it.each(['support', 'regional_manager'])(
    'disables operating status controls and blocks mutations for %s',
    async (role) => {
      h.user = { id: `u_${role}`, role, branchIds: ['branch_1'] };
      await act(async () => {
        root!.render(<StoreOperatingToggle branch={branch as any} />);
      });

      expect(container.querySelector('[data-testid="store-toggle-readonly-notice"]')).not.toBeNull();

      const buttons = Array.from(container.querySelectorAll('button'));
      for (const btn of buttons) {
        expect(btn.disabled).toBe(true);
      }
      const slider = container.querySelector('#prepTimeSlider') as HTMLInputElement;
      expect(slider.disabled).toBe(true);

      await act(async () => {
        buttons.forEach((b) => b.click());
      });

      expect(h.applyStaffStoreStatus).not.toHaveBeenCalled();
      expect(h.updateBranchSettings).not.toHaveBeenCalled();
    },
  );
});
