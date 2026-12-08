/** @vitest-environment jsdom */
/**
 * Till tender contract: a real radio group (not a toggle), truthful UPI copy,
 * cash-only calculator, and a request fingerprint that includes the tender.
 * The server hashes tender into order identity, so a cash->UPI resubmit must
 * carry a different idempotency key instead of being replayed as the same order.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole } from '@/test/a11yQueries';
import { ManualOrderCreateModal } from './ManualOrderCreateModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const totals = {
  foodSubtotal: 100,
  packagingFee: 0,
  deliveryFee: 0,
  gst: 5,
  cgst: 2.5,
  sgst: 2.5,
  discount: 0,
  loyaltyDiscount: 0,
  grandTotal: 105,
  pricingDegraded: false,
  split: { courierFeePaise: 0, branchTransferPaise: 0, totalAmountPaise: 10500 },
};

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: { getIdToken: async () => 'id-token' } },
  db: {},
  getAppCheckToken: async () => 'appcheck-token',
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'staff_1', role: 'branch_staff', branchIds: ['branch_test'] } }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'branch_test' }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [{ id: 'branch_test', name: 'Test Outlet' }] }),
}));
vi.mock('@/hooks/useMenu', () => ({
  useStrictWalkInMenu: () => ({
    eligibleItems: [{ id: 'prod_1', name: 'Burger', price: 100 }],
    ineligibleItems: [],
    allItems: [{ id: 'prod_1', name: 'Burger', price: 100 }],
    isLoading: false,
    error: null,
  }),
}));
vi.mock('@/features/orders/hooks/useWalkInQuote', () => ({
  useWalkInQuote: () => ({
    quote: { branchId: 'branch_test', branchName: 'Test Outlet', totals },
    isLoading: false,
    error: null,
    retry: () => {},
  }),
}));

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

function buttonNamed(label: string): Element {
  return getByRole(host, 'button', { name: new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
}

function submitButton(): HTMLButtonElement {
  return [...host.querySelectorAll('button')].find(
    (button) => button.type === 'submit',
  ) as HTMLButtonElement;
}

function postedBodies(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

function TillHarness() {
  const [open, setOpen] = React.useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Reopen till</button>
      <ManualOrderCreateModal isOpen={open} onClose={() => setOpen(false)} />
    </>
  );
}

beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<TillHarness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('ManualOrderCreateModal tender selection', () => {
  it('defaults to an accessible Cash radio and shows cash-only copy', () => {
    const group = getByRole(host, 'group', { name: 'Tender' });
    const cash = getByRole(group, 'radio', { name: 'Cash' }) as HTMLInputElement;
    const upi = getByRole(group, 'radio', { name: 'Counter UPI' }) as HTMLInputElement;
    expect(cash.checked).toBe(true);
    expect(upi.checked).toBe(false);

    expect(host.querySelector('[data-testid="walk-in-tender-hint"]')?.textContent).toContain('Cash tender');
    expect(host.querySelector('[data-testid="walk-in-cash-calculator"]')).not.toBeNull();
    expect(submitButton().textContent).toContain('payment pending');
  });

  it('switches to Counter UPI with the truthful copy and no cash handover label', async () => {
    await click(getByRole(host, 'radio', { name: 'Counter UPI' }));

    expect((getByRole(host, 'radio', { name: 'Counter UPI' }) as HTMLInputElement).checked).toBe(true);
    expect((getByRole(host, 'radio', { name: 'Cash' }) as HTMLInputElement).checked).toBe(false);
    expect(host.querySelector('[data-testid="walk-in-tender-hint"]')?.textContent).toBe(
      'Payment collected at the till — confirm the UPI transfer before ringing the order',
    );
    expect(host.querySelector('[data-testid="walk-in-cash-calculator"]')).toBeNull();
    expect(submitButton().textContent).toContain('UPI collected at till');
    expect(submitButton().textContent).not.toContain('payment pending');
  });

  it('resets to Cash after a UPI ticket is closed and the till reopens', async () => {
    await click(getByRole(host, 'radio', { name: 'Counter UPI' }));
    expect((getByRole(host, 'radio', { name: 'Counter UPI' }) as HTMLInputElement).checked).toBe(true);

    await click(getByRole(host, 'button', { name: 'Close' }));
    expect(host.querySelector('[data-testid="walk-in-tender-hint"]')).toBeNull();

    await click(getByRole(host, 'button', { name: 'Reopen till' }));
    expect((getByRole(host, 'radio', { name: 'Cash' }) as HTMLInputElement).checked).toBe(true);
    expect((getByRole(host, 'radio', { name: 'Counter UPI' }) as HTMLInputElement).checked).toBe(false);
    expect(host.querySelector('[data-testid="walk-in-cash-calculator"]')).not.toBeNull();
  });

  it('rotates the request id when the tender changes on the same cart', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({
        code: 'PRICE_CHANGED',
        error: 'The order price changed; please reconfirm.',
        totals: { grandTotal: 120, split: { totalAmountPaise: 12000 } },
      }),
    } as unknown as Response);

    await click(buttonNamed('Burger'));
    await click(submitButton());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await click(getByRole(host, 'radio', { name: 'Counter UPI' }));
    await click(submitButton());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [cashBody, upiBody] = postedBodies();
    expect(cashBody.tender).toBe('cash');
    expect(upiBody.tender).toBe('upi');
    expect(cashBody.items).toEqual(upiBody.items);
    expect(upiBody.requestId).not.toBe(cashBody.requestId);
    expect(fetchMock.mock.calls[1][1].headers['X-Idempotency-Key']).toBe(upiBody.requestId);
  });
});
