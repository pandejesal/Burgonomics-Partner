/** @vitest-environment jsdom */
/**
 * The cancel/refund dialog stays mounted while it is closed (OrderDetailPage
 * renders it permanently and it returns null), so its form state outlives the
 * order it was initialized from. Navigating order A -> order B used to keep
 * A's `shouldRefund` and submit it for B even though B has no captured gateway
 * payment (the checkbox is hidden, but the submit value was not rechecked).
 *
 * Contract under test:
 *  - rerendering with another order resets reason/notes/refund choice, and the
 *    callback receives `shouldRefund: false` for an order with no capture;
 *  - closing and reopening the dialog (same order) starts from defaults.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1', role: 'brand_owner' } }),
}));

import { OrderCancelRefundModal } from './OrderCancelRefundModal';

type OnConfirm = (reason: string, notes: string, shouldRefund: boolean) => Promise<void> | void;

const gatewayPaid = {
  id: 'ord_A_gateway',
  status: 'pending',
  paymentStatus: 'completed',
  paymentChannel: 'razorpay',
  total: 499,
} as unknown as Order;

const noGatewayCapture = {
  id: 'ord_B_cash',
  status: 'pending',
  paymentStatus: 'completed',
  paymentChannel: 'cash',
  total: 249,
} as unknown as Order;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function renderModal(
  order: Order,
  isOpen: boolean,
  onConfirmCancel: OnConfirm,
): Promise<void> {
  await act(async () => {
    root.render(
      <OrderCancelRefundModal
        order={order}
        isOpen={isOpen}
        onClose={() => {}}
        onConfirmCancel={onConfirmCancel}
      />,
    );
  });
}

function refundCheckbox(): HTMLInputElement | null {
  return container.querySelector('input[type="checkbox"]');
}

async function selectReason(value: string): Promise<void> {
  const select = container.querySelector('#cancel-reason') as HTMLSelectElement;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function typeNotes(value: string): Promise<void> {
  const notes = container.querySelector('#cancel-notes') as HTMLTextAreaElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )?.set;
    setter?.call(notes, value);
    notes.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submitForm(): Promise<void> {
  const form = container.querySelector('form');
  if (!form) throw new Error('cancel form did not render');
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

describe('OrderCancelRefundModal order-bound form state', () => {
  it('resets A->B and never submits A’s refund choice for an order with no capture', async () => {
    const onConfirm = vi.fn();
    await renderModal(gatewayPaid, true, onConfirm);
    expect(refundCheckbox()?.checked).toBe(true);

    await selectReason('OTHER');
    await typeNotes('stale note from order A');
    expect((container.querySelector('#cancel-reason') as HTMLSelectElement).value).toBe('OTHER');

    // Same mounted component instance, different order (route navigation).
    await renderModal(noGatewayCapture, true, onConfirm);

    expect(refundCheckbox()).toBeNull();
    expect((container.querySelector('#cancel-reason') as HTMLSelectElement).value).toBe(
      'CUSTOMER_REQUEST',
    );
    expect((container.querySelector('#cancel-notes') as HTMLTextAreaElement).value).toBe('');

    await submitForm();

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith('CUSTOMER_REQUEST', '', false);
  });

  it('starts from defaults when the same order is closed and reopened', async () => {
    const onConfirm = vi.fn();
    await renderModal(gatewayPaid, true, onConfirm);

    const checkbox = refundCheckbox();
    if (!checkbox) throw new Error('refund checkbox did not render');
    await act(async () => {
      checkbox.click();
    });
    expect(refundCheckbox()?.checked).toBe(false);
    await selectReason('OTHER');
    await typeNotes('half-typed note');

    await renderModal(gatewayPaid, false, onConfirm);
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    await renderModal(gatewayPaid, true, onConfirm);
    expect(refundCheckbox()?.checked).toBe(true);
    expect((container.querySelector('#cancel-reason') as HTMLSelectElement).value).toBe(
      'CUSTOMER_REQUEST',
    );
    expect((container.querySelector('#cancel-notes') as HTMLTextAreaElement).value).toBe('');
  });
});
