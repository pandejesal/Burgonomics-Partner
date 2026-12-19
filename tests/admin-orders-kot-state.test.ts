import { describe, expect, it } from 'vitest';
import { normalizeOrderDoc } from '../src/utils/orderContract';
import { toRichOrderForTest } from '../src/admin/services/adminOrdersService';
import { acceptConfirmLabel } from '../src/admin/pages/AdminOrdersPage';

/**
 * Item 3/4 on the admin surface: the order row must mark an ambiguous KOT as
 * "Unconfirmed", never "Pending", and expose the marker the drawer prompt uses.
 * `toRichPetpooja` used to fall through to "Pending" for every unknown value, so
 * a paid order whose KOT may never have printed looked like an unpushed one.
 */
function rawOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ord_admin_kot',
    customerId: 'cust_1',
    customerName: 'Aarav',
    branchId: 'branch_surat_01',
    items: [{ id: 'p1', name: 'Burger', price: 200, quantity: 1 }],
    totals: { subtotal: 200, taxes: 10, grandTotal: 210 },
    orderType: 'delivery',
    status: 'preparing',
    paymentMethod: 'razorpay',
    paymentStatus: 'completed',
    createdAt: { seconds: 1762099000, toMillis: () => 1762099000_000 },
    updatedAt: { seconds: 1762100000, toMillis: () => 1762100000_000 },
    ...overrides,
  } as any;
}

describe('admin order row — ambiguous KOT', () => {
  it('maps the accepted-unconfirmed state to Unconfirmed and flags it', () => {
    const normalized = normalizeOrderDoc(
      'ord_admin_kot',
      rawOrder({
        petpoojaStatus: 'accepted_unconfirmed',
        petpoojaSyncStatus: 'accepted_unconfirmed',
        petpoojaAcceptedNoId: true,
      })
    );
    const rich = toRichOrderForTest('ord_admin_kot', rawOrder({
      petpoojaStatus: 'accepted_unconfirmed',
      petpoojaSyncStatus: 'accepted_unconfirmed',
      petpoojaAcceptedNoId: true,
    }));

    expect(normalized.petpoojaSyncStatus).toBe('accepted_unconfirmed');
    expect(rich.petpoojaStatus).toBe('Unconfirmed');
    expect(rich.petpoojaKotUnconfirmed).toBe(true);
  });

  it('maps a dead-lettered KOT to Failed and flags the retry-or-print prompt', () => {
    const rich = toRichOrderForTest(
      'ord_admin_dead',
      rawOrder({ petpoojaStatus: 'failed', petpoojaSyncStatus: 'failed', kotSyncFailed: true })
    );
    expect(rich.petpoojaStatus).toBe('Failed');
    expect(rich.petpoojaKotFailed).toBe(true);
  });

  it('keeps a genuinely synced order Synced with no prompt', () => {
    const rich = toRichOrderForTest(
      'ord_admin_synced',
      rawOrder({ petpoojaStatus: 'synced', petpoojaSyncStatus: 'synced', petpoojaOrderId: 'pp_1' })
    );
    expect(rich.petpoojaStatus).toBe('Synced');
    expect(rich.petpoojaKotUnconfirmed).toBe(false);
  });

  it('stops prompting once staff answered or the ticket really printed', () => {
    for (const settled of [
      { petpoojaResolution: 'printed' },
      { petpoojaResolution: 'retry' },
      { kotPrinted: true },
    ]) {
      const rich = toRichOrderForTest(
        'ord_admin_settled',
        rawOrder({
          petpoojaStatus: 'accepted_unconfirmed',
          petpoojaSyncStatus: 'accepted_unconfirmed',
          petpoojaAcceptedNoId: true,
          ...settled,
        })
      );
      expect(rich.petpoojaKotUnconfirmed).toBe(false);
    }
  });

  it('treats a registered POS id as settled even with the ack flag', () => {
    const rich = toRichOrderForTest(
      'ord_admin_registered',
      rawOrder({ petpoojaAcceptedNoId: true, petpoojaOrderId: 'pp_kot_7' })
    );
    expect(rich.petpoojaKotUnconfirmed).toBe(false);
  });
});

describe('admin order row — undated docs stay undated', () => {
  /**
   * W17-R3-01: toRichOrder re-invented `createdAt`/`placedAt` as "now" when a
   * doc carried neither (Delivery docs may omit createdAt). The board then
   * claimed 0m elapsed for an old ticket, never marked it late, and the KOT
   * printed a fresh time. Absence must survive the mapping.
   */
  it('maps an order with no timestamps to no readable placedAt (never a fabricated now)', () => {
    const rich = toRichOrderForTest('ord_undated', { items: [] });
    expect(rich.placedAt ?? '').toBe('');
    expect(rich.placedAt ? new Date(rich.placedAt).getTime() : Number.NaN).toBeNaN();
  });

  it('keeps a dated order timestamp exactly as the doc recorded it', () => {
    const rich = toRichOrderForTest('ord_dated', rawOrder());
    expect(rich.placedAt).toBe(new Date(1762099000_000).toISOString());
  });

  it('does not stamp "now" onto a timeline entry that carried no timestamp', () => {
    const rich = toRichOrderForTest('ord_undated_timeline', {
      items: [],
      timeline: [{ title: 'Placed', actor: 'system' }],
    });
    expect(rich.timeline[0]?.timestamp ?? '').toBe('');
  });
});

/**
 * The accept button promises a print only where the server's cash-KOT lane
 * actually queues one: cash/pay-at-store AND paid counter-UPI walk-ins
 * (orderStatus.ts accept transaction → posSyncQueue.isPaidCounterUpiWalkIn).
 * An online prepaid order prints from the capture instead.
 */
describe('admin accept confirmation label — KOT lane parity', () => {
  it('prints on accept for a paid counter-UPI walk-in', () => {
    const walkIn = toRichOrderForTest(
      'ord_walkin_paid',
      rawOrder({
        customerId: 'cust_walkin',
        userId: 'cust_walkin',
        walkInActorUid: 'staff_actor_1',
        paymentMethod: 'upi',
        paymentStatus: 'completed',
        payment: { method: 'upi', status: 'paid', label: 'UPI' },
      })
    );
    expect(walkIn.customerId).toBe('cust_walkin');
    expect(walkIn.walkInActorUid).toBe('staff_actor_1');
    expect(acceptConfirmLabel(walkIn)).toBe('Print & Accept');
  });

  it('does not promise a print for an online prepaid order', () => {
    const online = toRichOrderForTest(
      'ord_online_paid',
      rawOrder({
        customerId: 'cust_1',
        paymentMethod: 'razorpay',
        paymentStatus: 'completed',
        payment: { method: 'razorpay', status: 'paid', label: 'Razorpay' },
      })
    );
    expect(acceptConfirmLabel(online)).toBe('Accept Order');
  });

  it('keeps the cash/pay-at-store lane printing', () => {
    expect(acceptConfirmLabel({ payment: { method: 'cod', label: 'COD', status: 'pending' } })).toBe(
      'Print & Accept'
    );
    expect(acceptConfirmLabel({ payment: { method: 'cash', label: 'Cash', status: 'pending' } })).toBe(
      'Print & Accept'
    );
  });

  it('a walk-in whose UPI is still pending waits for money (no print promise)', () => {
    expect(
      acceptConfirmLabel({
        payment: { method: 'upi', label: 'UPI', status: 'pending' },
        customerId: 'cust_walkin',
        paymentStatus: 'Pending',
        walkInActorUid: 'staff_actor_1',
      })
    ).toBe('Accept Order');
  });

  it('a paid walk-in UPI without a recorded actor is not promised a print', () => {
    expect(
      acceptConfirmLabel({
        payment: { method: 'upi', label: 'UPI', status: 'paid' },
        customerId: 'cust_walkin',
        paymentStatus: 'Paid',
      })
    ).toBe('Accept Order');
  });
});
