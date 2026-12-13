/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KOTPrintPreview } from './KOTPrintPreview';
import type { Order } from '@/types';

const validOrder = {
  id: 'ord_copy_width_1',
  customerId: 'cust_1',
  branchId: 'branch_surat_01',
  branchName: 'Surat Adajan',
  items: [{ itemId: 'itm_1', name: 'Paneer Burger', quantity: 1, price: 199 }],
  subtotal: 199,
  tax: 10,
  deliveryFee: 0,
  total: 209,
  orderType: 'delivery',
  status: 'preparing',
  paymentMethod: 'razorpay',
  paymentStatus: 'completed',
  specialInstructions: '',
  createdAt: { toDate: () => new Date('2026-08-31T20:30:00Z') },
  updatedAt: { toDate: () => new Date('2026-08-31T20:30:00Z') },
} as unknown as Order;

let container: HTMLDivElement;
let root: Root;
const writeText = vi.fn(() => Promise.resolve());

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

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('KOTPrintPreview copy guard + paper-width aria-pressed', () => {
  it('format failure: Copy is disabled and never writes empty text or claims Copied', async () => {
    // A null doc throws inside formatOrderForKOT, leaving asciiKOT === ''.
    const broken = null as unknown as Order;
    await act(async () => {
      root.render(<KOTPrintPreview order={broken} isOpen onClose={() => {}} />);
    });
    const copyBtn = buttonByText('Copy ASCII');
    expect(copyBtn.disabled).toBe(true);
    await tap(copyBtn);
    expect(writeText).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('Copied');
  });

  it('valid order: Copy enabled, writes the ASCII slip', async () => {
    await act(async () => {
      root.render(<KOTPrintPreview order={validOrder} isOpen onClose={() => {}} />);
    });
    const copyBtn = buttonByText('Copy ASCII');
    expect(copyBtn.disabled).toBe(false);
    await tap(copyBtn);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String((writeText.mock.calls as unknown[][])[0]?.[0])).toContain('BURGONOMICS');
  });

  it('width toggle conveys selection via aria-pressed and flips on click', async () => {
    await act(async () => {
      root.render(<KOTPrintPreview order={validOrder} isOpen onClose={() => {}} />);
    });
    const btn80 = buttonByText('80mm');
    const btn58 = buttonByText('58mm');
    expect(btn80.getAttribute('aria-pressed')).toBe('true');
    expect(btn58.getAttribute('aria-pressed')).toBe('false');
    await tap(btn58);
    expect(btn80.getAttribute('aria-pressed')).toBe('false');
    expect(btn58.getAttribute('aria-pressed')).toBe('true');
  });
});
