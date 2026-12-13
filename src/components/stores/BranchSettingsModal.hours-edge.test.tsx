/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Branch } from '@/types';
import {
  BranchSettingsModal,
  assessOperatingHours,
  parseOperatingTime,
} from './BranchSettingsModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMocks }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'usr_1', role: 'brand_admin' } }),
}));
vi.mock('@/utils/branchSecrets', () => ({
  canReadBranchSecrets: () => true,
  readBranchSecrets: async () => null,
}));
vi.mock('@/core/query/queryClient', () => ({
  queryClient: { invalidateQueries: vi.fn(async () => undefined) },
}));
vi.mock('@/components/ui/useDialogFocusTrap', () => ({
  useDialogFocusTrap: () => ({ current: null }),
}));

const BRANCH = {
  id: 'branch_1',
  name: 'Indiranagar Flagship',
  city: 'Bengaluru',
  address: '100 Feet Road',
  phone: '080-1111',
  active: true,
  acceptingOrdersStatus: 'open',
  operatingHours: { open: '11:00 AM', close: '11:30 PM' },
  prepTimeMinutes: 20,
  deliveryRadiusKm: 7,
  announcementBanner: '',
} as unknown as Branch;

let container: HTMLDivElement;
let root: Root;

function buttonByText(text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').includes(text)
  );
  if (!btn) throw new Error(`button "${text}" not rendered`);
  return btn as HTMLButtonElement;
}

async function tap(btn: HTMLButtonElement) {
  await act(async () => {
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submitForm() {
  const form = container.querySelector('form');
  if (!form) throw new Error('form not rendered');
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

async function renderModal(
  onSave: (branchId: string, settings: Partial<Branch>) => Promise<void>,
  onClose: () => void = vi.fn()
) {
  await act(async () => {
    root.render(
      <BranchSettingsModal isOpen branch={BRANCH} onSave={onSave} onClose={onClose} />
    );
  });
  return onClose;
}

function inputById(id: string): HTMLInputElement {
  const el = container.querySelector<HTMLInputElement>(`#${id}`);
  if (!el) throw new Error(`input #${id} not rendered`);
  return el;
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
  vi.restoreAllMocks();
});

describe('parseOperatingTime', () => {
  it('accepts 12-hour, 24-hour and meridiem boundaries', () => {
    expect(parseOperatingTime('11:00 AM')).toBe(660);
    expect(parseOperatingTime('11:30 PM')).toBe(1410);
    expect(parseOperatingTime('23:30')).toBe(1410);
    expect(parseOperatingTime('12:00 AM')).toBe(0);
    expect(parseOperatingTime('12:00 PM')).toBe(720);
    expect(parseOperatingTime(' 2:00 am ')).toBe(120);
  });

  it('rejects garbage the customer resolver also fail-closes', () => {
    expect(parseOperatingTime('banana')).toBeNull();
    expect(parseOperatingTime('')).toBeNull();
    expect(parseOperatingTime('11:60 AM')).toBeNull();
    expect(parseOperatingTime('24:00')).toBeNull();
    expect(parseOperatingTime('13:00 PM')).toBeNull();
    expect(parseOperatingTime('0:30 AM')).toBeNull();
  });
});

describe('assessOperatingHours', () => {
  it('allows same-day and overnight windows for an open outlet', () => {
    expect(
      assessOperatingHours({ open: '11:00 AM', close: '11:30 PM', outletClosed: false })
    ).toEqual({ ok: true, includeHours: true, overnight: false });
    // The customer resolver supports closes past midnight.
    expect(
      assessOperatingHours({ open: '6:00 PM', close: '2:00 AM', outletClosed: false })
    ).toEqual({ ok: true, includeHours: true, overnight: true });
  });

  it('refuses invalid or equal hours for an open outlet', () => {
    expect(
      assessOperatingHours({ open: 'banana', close: '11:30 PM', outletClosed: false })
    ).toMatchObject({ ok: false, field: 'open' });
    expect(
      assessOperatingHours({ open: '11:00 AM', close: 'nope', outletClosed: false })
    ).toMatchObject({ ok: false, field: 'close' });
    expect(
      assessOperatingHours({ open: '11:00 AM', close: '11:00 AM', outletClosed: false })
    ).toMatchObject({ ok: false, field: 'both' });
  });

  it('never lets bad hours block a staff close: the edit is dropped, not saved', () => {
    expect(
      assessOperatingHours({ open: 'banana', close: '11:30 PM', outletClosed: true })
    ).toEqual({ ok: true, includeHours: false, overnight: false });
    expect(
      assessOperatingHours({ open: '11:00 AM', close: '11:00 AM', outletClosed: true })
    ).toEqual({ ok: true, includeHours: false, overnight: false });
    // Valid hours typed alongside the close still ride along.
    expect(
      assessOperatingHours({ open: '10:00 AM', close: '11:00 PM', outletClosed: true })
    ).toEqual({ ok: true, includeHours: true, overnight: false });
  });
});

describe('BranchSettingsModal hours edge cases', () => {
  it('associates hours labels with their inputs and exposes toggle state', async () => {
    await renderModal(vi.fn(async () => undefined));

    const openLabel = container.querySelector('label[for="branch-open-time"]');
    const closeLabel = container.querySelector('label[for="branch-close-time"]');
    expect(openLabel?.textContent).toContain('Opening Time');
    expect(closeLabel?.textContent).toContain('Closing Time');

    // HTMLLabelElement.control is the association assistive tech resolves;
    // jsdom does not implement label-click focus forwarding.
    expect((openLabel as HTMLLabelElement)?.control).toBe(inputById('branch-open-time'));
    expect((closeLabel as HTMLLabelElement)?.control).toBe(inputById('branch-close-time'));

    expect(buttonByText('Accepting Orders').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('Temporarily Closed').getAttribute('aria-pressed')).toBe('false');
  });

  it('blocks an open-outlet save with invalid hours: inline alert, aria-invalid, focus, no write', async () => {
    const onSave = vi.fn(async (_branchId: string, _patch: Partial<Branch>) => undefined);
    await renderModal(onSave);

    await setInputValue(inputById('branch-open-time'), 'banana');
    await submitForm();

    expect(onSave).not.toHaveBeenCalled();
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toMatch(/must be valid/i);
    expect(inputById('branch-open-time').getAttribute('aria-invalid')).toBe('true');
    expect(inputById('branch-open-time').getAttribute('aria-describedby')).toBe(
      'branch-hours-error'
    );
    expect(document.activeElement).toBe(inputById('branch-open-time'));
    expect(toastMocks.error).toHaveBeenCalled();
  });

  it('closes the outlet even when the hours fields hold garbage, and does not write the garbage', async () => {
    const onSave = vi.fn(async (_branchId: string, _patch: Partial<Branch>) => undefined);
    const onClose = await renderModal(onSave);

    await setInputValue(inputById('branch-open-time'), 'banana');
    await tap(buttonByText('Temporarily Closed'));
    await submitForm();

    expect(onSave).toHaveBeenCalledTimes(1);
    const payload = onSave.mock.calls[0]?.[1] as Partial<Branch>;
    expect(payload.acceptingOrdersStatus).toBe('closed');
    expect(payload.active).toBe(false);
    expect(payload.operatingHours).toBeUndefined();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('saves an overnight window verbatim for an open outlet', async () => {
    const onSave = vi.fn(async (_branchId: string, _patch: Partial<Branch>) => undefined);
    await renderModal(onSave);

    await setInputValue(inputById('branch-open-time'), '6:00 PM');
    await setInputValue(inputById('branch-close-time'), '2:00 AM');
    await submitForm();

    expect(onSave).toHaveBeenCalledTimes(1);
    const payload = onSave.mock.calls[0]?.[1] as Partial<Branch>;
    expect(payload.operatingHours).toEqual({ open: '6:00 PM', close: '2:00 AM' });
  });

  it('ignores a second submit while the save is in flight', async () => {
    let resolveSave: () => void = () => undefined;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        })
    );
    const onClose = await renderModal(onSave);

    await submitForm();
    const submit = buttonByText('Broadcasting...');
    expect(submit.getAttribute('aria-busy')).toBe('true');
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    await submitForm();
    expect(onSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSave();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the modal open and re-enables retry after a refused save', async () => {
    const onSave = vi.fn(async () => {
      throw new Error('gate refused: server 500');
    });
    const onClose = await renderModal(onSave);

    await submitForm();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(String(toastMocks.error.mock.calls[0]?.[0])).toMatch(/nothing was applied/i);
    expect(buttonByText('Save & Sync').disabled).toBe(false);
  });
});
