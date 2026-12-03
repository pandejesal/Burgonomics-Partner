/** @vitest-environment jsdom */
/**
 * Handover OTP dialog contract (audit finding 2 — HIGH).
 *
 * `DeliveryOtpModal` is the only path to `delivered` for delivery orders and
 * was a bare `<div>`: no dialog semantics, the OTP field had no accessible
 * name (placeholder only) and the error line had no role or association.
 *
 * Asserted here:
 *  - role=dialog with an accessible name, focus entry and Escape close with
 *    focus restored to the control that opened it;
 *  - the OTP field resolves by its `<label>`;
 *  - an invalid code is announced: the field reports `aria-invalid` and points
 *    `aria-describedby` at a `role="alert"` message.
 *
 * Verification behaviour is covered by DeliveryOtpModal.test.tsx; nothing here
 * lets a handover be reported without the server.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/porterDelivery', () => ({
  verifyDeliveryOtp: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { user: { name: string } | null }) => unknown) =>
    selector({ user: { name: 'Fixture Operator' } }),
}));

import { getByRole, labelsFor, queryByRole } from '@/test/a11yQueries';
import { DeliveryOtpModal } from './DeliveryOtpModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

function OtpHarness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Mark Delivered
      </button>
      {open && (
        <DeliveryOtpModal
          orderId="ord_fixture_a11y_0001"
          customerName="Fixture Customer"
          onVerified={() => {}}
          onClose={() => {
            setOpen(false);
            onClose();
          }}
        />
      )}
    </div>
  );
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

async function pressEscape() {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
}

async function typeOtp(value: string) {
  const input = getByRole(document.body, 'textbox', { name: 'Handover OTP' }) as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('DeliveryOtpModal dialog contract', () => {
  it('exposes role=dialog named by its heading and opens inside it', async () => {
    await act(async () => root.render(<OtpHarness onClose={vi.fn()} />));
    await click(getByRole(document.body, 'button', { name: 'Mark Delivered' }));

    const dialog = getByRole(document.body, 'dialog', { name: 'Verify Handover OTP' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('gives the OTP field a real label, not just a placeholder', async () => {
    await act(async () => root.render(<OtpHarness onClose={vi.fn()} />));
    await click(getByRole(document.body, 'button', { name: 'Mark Delivered' }));

    const input = getByRole(document.body, 'textbox', { name: 'Handover OTP' });
    const labels = labelsFor(input);
    expect(labels).toHaveLength(1);
    expect(labels[0].tagName).toBe('LABEL');
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('announces an invalid code through role=alert and aria-describedby', async () => {
    await act(async () => root.render(<OtpHarness onClose={vi.fn()} />));
    await click(getByRole(document.body, 'button', { name: 'Mark Delivered' }));

    await typeOtp('12');
    await click(getByRole(document.body, 'button', { name: 'Verify & Deliver' }));

    const alert = getByRole(document.body, 'alert');
    expect(alert.textContent).toContain('Enter the 4-digit OTP from the customer screen.');

    const input = getByRole(document.body, 'textbox', { name: 'Handover OTP' });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(alert.id).not.toBe('');
  });

  it('closes on Escape and returns focus to the Mark Delivered trigger', async () => {
    const onClose = vi.fn();
    await act(async () => root.render(<OtpHarness onClose={onClose} />));

    const trigger = getByRole(document.body, 'button', { name: 'Mark Delivered' });
    await act(async () => (trigger as HTMLElement).focus());
    await click(trigger);
    expect(queryByRole(document.body, 'dialog')).not.toBeNull();

    await pressEscape();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
