/** @vitest-environment jsdom */
/**
 * Terminal orders are frozen server-side. Offering Rollback from a delivered
 * order (with confirm copy promising it would reopen delivery) produced a
 * guaranteed 409 and misled staff about what the control could do.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderStatusStepper } from './OrderStatusStepper';

const update = vi.fn();
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  update.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const hasButtonText = (text: string): boolean =>
  Array.from(container.querySelectorAll('button')).some((b) =>
    (b.textContent ?? '').includes(text),
  );

describe('OrderStatusStepper on a terminal order', () => {
  it('offers no Rollback control and no backward circle', async () => {
    await act(async () => {
      root.render(
        <OrderStatusStepper
          currentStatus="delivered"
          orderType="takeaway"
          onUpdateStatus={update}
        />,
      );
    });
    expect(hasButtonText('Rollback')).toBe(false);
    // The step BEFORE "Picked Up" must not be actionable.
    const previous = container.querySelector(
      'button[data-step="ready"]',
    ) as HTMLButtonElement | null;
    expect(previous).not.toBeNull();
    expect(previous?.disabled).toBe(true);
  });

  it('still offers a backward move from a non-terminal order', async () => {
    await act(async () => {
      root.render(
        <OrderStatusStepper
          currentStatus="preparing"
          orderType="takeaway"
          onUpdateStatus={update}
        />,
      );
    });
    expect(hasButtonText('Rollback')).toBe(true);
  });
});
