import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { KOTPrintPreview } from './KOTPrintPreview';
import type { Order } from '@/types';

const baseOrder = {
  id: 'ord_ambiguous_1',
  customerId: 'cust_1',
  customerName: 'Test Customer',
  branchId: 'branch_surat_01',
  branchName: 'Surat Adajan',
  city: 'Surat',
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

/**
 * LOW — print preview vs ambiguity banner.
 *
 * A local print sets nothing on the order, so on an `accepted_unconfirmed`
 * order the preview must direct staff to the resolver decision instead of
 * leaving a bare stale banner that nudges a re-send (double cook). The POS
 * ticket must NEVER be locally marked printed.
 */
describe('KOTPrintPreview resolver guidance', () => {
  it('ambiguous order: directs staff to the resolver decision', () => {
    const order = {
      ...baseOrder,
      petpoojaStatus: 'accepted_unconfirmed',
      petpoojaSyncStatus: 'accepted_unconfirmed',
    } as unknown as Order;
    const html = renderToStaticMarkup(
      <KOTPrintPreview order={order} isOpen onClose={() => {}} />
    );
    expect(html).toContain('data-testid="kot-print-resolver-guidance"');
    expect(html).toMatch(/Did the kitchen receive this order/i);
    expect(html).not.toMatch(/POS confirmed/i);
  });

  it('confirmed order: no resolver guidance', () => {
    const order = {
      ...baseOrder,
      petpoojaOrderId: 'PP-ORD-1',
      petpoojaSyncStatus: 'synced',
      kotPrinted: true,
    } as unknown as Order;
    const html = renderToStaticMarkup(
      <KOTPrintPreview order={order} isOpen onClose={() => {}} />
    );
    expect(html).not.toContain('data-testid="kot-print-resolver-guidance"');
  });
});
