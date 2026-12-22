/**
 * BranchSettingsModal must show a staff-closed outlet as Temporarily Closed
 * even when the cached acceptingOrdersStatus says 'open'; selecting Accepting
 * Orders then submits an explicit reopen patch (which
 * splitOperatingStatusChange turns into the server gate call).
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Branch } from '@/types';
import { BranchSettingsModal } from './BranchSettingsModal';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'usr_1', role: 'brand_owner' } }),
}));
vi.mock('@/utils/branchSecrets', () => ({
  canReadBranchSecrets: () => false,
  readBranchSecrets: async () => null,
}));
vi.mock('@/core/query/queryClient', () => ({
  queryClient: { invalidateQueries: vi.fn(async () => undefined) },
}));
vi.mock('@/components/ui/useDialogFocusTrap', () => ({
  useDialogFocusTrap: () => ({ current: null }),
}));

const STALE_CLOSED_BRANCH = {
  id: 'branch_1',
  name: 'Indiranagar Flagship',
  city: 'Bengaluru',
  address: '100 Feet Road',
  phone: '080-1111',
  active: true,
  // Stale mirrors under a staff close override.
  acceptingOrdersStatus: 'open',
  storeStatusOverride: true,
  storeStatusSource: 'manual',
  operatingHours: { open: '11:00 AM', close: '11:30 PM' },
  prepTimeMinutes: 20,
  deliveryRadiusKm: 7,
  announcementBanner: '',
} as unknown as Branch;

let container: HTMLDivElement;
let root: Root;

function buttonByText(text: string): HTMLButtonElement {
  const btn = [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(text),
  );
  if (!btn) throw new Error(`button "${text}" not rendered`);
  return btn as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('BranchSettingsModal staff-close override', () => {
  it('shows effective closed and selecting open emits an explicit reopen payload', async () => {
    const onSave = vi.fn(async () => undefined);
    await act(async () => {
      root.render(
        <BranchSettingsModal
          isOpen
          branch={STALE_CLOSED_BRANCH}
          onSave={onSave}
          onClose={vi.fn()}
        />,
      );
    });

    expect(buttonByText('Temporarily Closed').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('Accepting Orders').getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      buttonByText('Accepting Orders').dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    });
    expect(buttonByText('Accepting Orders').getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      container.querySelector('form')!.dispatchEvent(
        new MouseEvent('submit', { bubbles: true, cancelable: true }),
      );
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    const payload = (onSave.mock.calls[0] as unknown as [string, Partial<Branch>])[1];
    expect(payload.acceptingOrdersStatus).toBe('open');
    expect(payload.active).toBe(true);
  });
});
