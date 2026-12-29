/**
 * PorterDispatchCard courier cancellation: cancel controls stay disabled while
 * a rebook or cancel is in flight, and a double-tap on Confirm cannot dispatch
 * two cancellation requests before parent busy state propagates.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '@/types';
import { PorterDispatchCard } from './PorterDispatchCard';

vi.mock('@/utils/kdsAudio', () => ({ playKDSChime: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

function dispatchedOrder(): Order {
  return {
    id: 'ord_cancel_1',
    customerName: 'Asha',
    customerPhone: '+91 98765 43210',
    branchId: 'b1',
    items: [],
    subtotal: 100,
    tax: 5,
    deliveryFee: 20,
    total: 125,
    orderType: 'delivery',
    status: 'out_for_delivery',
    deliveryStatus: 'dispatched',
    dispatchProvider: 'borzo',
    dispatchOrderId: 'BZ-1001',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    createdAt: {} as never,
    updatedAt: {} as never,
  } as unknown as Order;
}

function cardProps(
  overrides: Partial<React.ComponentProps<typeof PorterDispatchCard>> = {},
): React.ComponentProps<typeof PorterDispatchCard> {
  return {
    order: dispatchedOrder(),
    onFetchQuote: vi.fn(),
    onDispatchPorter: vi.fn(),
    onOpenAssignModal: vi.fn(),
    onCancelPorter: vi.fn(),
    ...overrides,
  };
}

async function renderCard(props: React.ComponentProps<typeof PorterDispatchCard>) {
  await act(async () => root.render(<PorterDispatchCard {...props} />));
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe('PorterDispatchCard cancel concurrency guards', () => {
  it('calls onCancelPorter at most once for a rapid double-confirm and closes after completion', async () => {
    let resolveCancel!: () => void;
    const cancelDone = new Promise<void>((resolve) => {
      resolveCancel = resolve;
    });
    const onCancelPorter = vi.fn(() => cancelDone);
    await renderCard(cardProps({ onCancelPorter }));

    await act(async () => {
      buttonByText('Cancel Borzo / Re-assign')?.click();
    });
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    const confirm = buttonByText('Cancel Booking');
    expect(confirm).not.toBeUndefined();
    await act(async () => {
      // Both clicks land in the same tick, before isCancelling can round-trip
      // through the parent and back down as props.
      confirm!.click();
      confirm!.click();
    });

    expect(onCancelPorter).toHaveBeenCalledTimes(1);
    expect(onCancelPorter).toHaveBeenCalledWith('ord_cancel_1');

    await act(async () => {
      resolveCancel();
      await cancelDone;
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it('disables the Cancel trigger during rebook, dispatch or cancel, then re-enables it', async () => {
    const props = cardProps();
    await renderCard(props);

    const trigger = () => buttonByText('Cancel Borzo / Re-assign');
    expect(trigger()?.disabled).toBe(false);

    for (const flag of ['isRebooking', 'isDispatching', 'isCancelling'] as const) {
      await renderCard(cardProps({ [flag]: true }));
      expect(trigger()?.disabled).toBe(true);
      await act(async () => trigger()!.click());
      expect(host.querySelector('[role="dialog"]')).toBeNull();

      await renderCard(cardProps({ [flag]: false }));
      expect(trigger()?.disabled).toBe(false);
    }
  });

  it('does not confirm a cancel if a rebook started while the confirm dialog was open', async () => {
    const onCancelPorter = vi.fn();
    await renderCard(cardProps({ onCancelPorter }));
    await act(async () => {
      buttonByText('Cancel Borzo / Re-assign')?.click();
    });
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    await renderCard(cardProps({ onCancelPorter, isRebooking: true }));
    await act(async () => {
      buttonByText('Cancel Booking')?.click();
    });

    expect(onCancelPorter).not.toHaveBeenCalled();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});
