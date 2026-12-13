/**
 * RiderAssignmentModal second-pass defects:
 * 1. Stale rider: errors cleared on order change, but typed rider fields
 *    survived into the next order (one tap assigned the wrong rider).
 * 2. A11y: aria-modal dialog had no Escape handler, despite
 *    hardwareBackButton's dismissOpenOverlay assuming every modal has one.
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';
import { RiderAssignmentModal } from './RiderAssignmentModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const orderA = { id: 'order-aaaa11' } as unknown as Order;
const orderB = { id: 'order-bbbb22' } as unknown as Order;

let host: HTMLDivElement;
let root: Root;
let onClose: any;
let onConfirmAssign: any;

function field(id: string): HTMLInputElement {
  const el = host.querySelector<HTMLInputElement>(`#${id}`);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

async function render(order: Order, isOpen = true) {
  await act(async () =>
    root.render(
      <RiderAssignmentModal order={order} isOpen={isOpen} onClose={onClose} onConfirmAssign={onConfirmAssign} />,
    ),
  );
}

async function type(id: string, value: string) {
  const el = field(id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pressEscape() {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  onClose = vi.fn();
  onConfirmAssign = vi.fn().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe('RiderAssignmentModal second pass', () => {
  it('clears typed rider when the order changes, but keeps it on same-order reopen', async () => {
    await render(orderA);
    await type('rider-name', 'Rahul Dave');
    await type('rider-phone', '+91 9876543210');
    await type('rider-vehicle', 'GJ-01-XX-1234');

    // Same order, close + reopen: retry retention is intentional.
    await render(orderA, false);
    await render(orderA, true);
    expect(field('rider-name').value).toBe('Rahul Dave');

    // Different order while mounted: previous rider must not carry over.
    await render(orderB, true);
    expect(field('rider-name').value).toBe('');
    expect(field('rider-phone').value).toBe('+91 ');
    expect(field('rider-vehicle').value).toBe('');
  });

  it('closes on Escape when open and idle', async () => {
    await render(orderA);
    await pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close on Escape while a submission is in flight', async () => {
    let resolveAssign!: () => void;
    onConfirmAssign.mockImplementation(() => new Promise<void>((resolve) => { resolveAssign = resolve; }));
    await render(orderA);
    await type('rider-name', 'Rahul Dave');
    await type('rider-phone', '+91 9876543210');

    await act(async () => {
      host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onConfirmAssign).toHaveBeenCalledTimes(1);

    await pressEscape();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => resolveAssign());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
