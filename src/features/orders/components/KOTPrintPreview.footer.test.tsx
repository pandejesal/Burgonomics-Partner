/**
 * KOTPrintPreview footer parity with the printer (W1-R3-F5).
 *
 * `generateASCIIReceipt` prints the handover footer when ANY of customer name,
 * phone, delivery address or table number exists. The React preview gated the
 * same block on name|phone only, so a table-only (dine-in) ticket showed no
 * table in the preview while the printer printed one — and an address-only
 * ticket hid its address entirely.
 */
/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KOTPrintPreview } from './KOTPrintPreview';
import type { Order } from '@/types';

function makeOrder(overrides: Record<string, unknown>): Order {
  return {
    id: 'ord_footer_1',
    branchId: 'branch_surat_01',
    branchName: 'Surat Adajan',
    items: [{ itemId: 'itm_1', name: 'Paneer Burger', quantity: 1, price: 199 }],
    subtotal: 199,
    tax: 10,
    deliveryFee: 0,
    total: 209,
    orderType: 'dinein',
    status: 'preparing',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    specialInstructions: '',
    createdAt: { toDate: () => new Date('2026-08-31T20:30:00Z') },
    updatedAt: { toDate: () => new Date('2026-08-31T20:30:00Z') },
    ...overrides,
  } as unknown as Order;
}

let container: HTMLDivElement;
let root: Root;

async function renderPreview(order: Order) {
  await act(async () => {
    root.render(<KOTPrintPreview order={order} isOpen onClose={() => {}} />);
  });
}

beforeEach(() => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
});

describe('KOTPrintPreview footer — same condition as the printed slip', () => {
  it('shows the table for a table-only (dine-in) ticket', async () => {
    await renderPreview(makeOrder({ orderType: 'dinein', tableNumber: 'T-07' }));
    expect(container.textContent).toContain('Table:');
    expect(container.textContent).toContain('T-07');
    // No customer data: the printer omits the "Customer: —" line, so must the
    // preview.
    expect(container.textContent).not.toContain('Customer: —');
  });

  it('shows the address for an address-only delivery ticket', async () => {
    await renderPreview(
      makeOrder({
        orderType: 'delivery',
        deliveryAddress: { full: 'B-402 Silver Heights, Adajan Gam, Surat 395009' },
      }),
    );
    expect(container.textContent).toContain('Address:');
    expect(container.textContent).toContain('B-402 Silver Heights');
    expect(container.textContent).not.toContain('Customer: —');
  });

  it('still shows contact details when a name exists', async () => {
    await renderPreview(
      makeOrder({ orderType: 'delivery', customerName: 'Aarav Patel', customerPhone: '+919876543210' }),
    );
    expect(container.textContent).toContain('Customer: Aarav Patel');
    expect(container.textContent).toContain('+919876543210');
  });
});
