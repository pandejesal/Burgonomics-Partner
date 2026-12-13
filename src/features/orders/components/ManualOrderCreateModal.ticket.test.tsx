/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole } from '@/test/a11yQueries';
import { ManualOrderCreateModal } from './ManualOrderCreateModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const totals = {
  foodSubtotal: 100, packagingFee: 0, deliveryFee: 0, gst: 5, cgst: 2.5, sgst: 2.5,
  discount: 0, loyaltyDiscount: 0, grandTotal: 105, pricingDegraded: false,
  split: { courierFeePaise: 0, branchTransferPaise: 0, totalAmountPaise: 10500 },
};

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: { getIdToken: async () => 'id-token' } },
  db: {}, getAppCheckToken: async () => 'appcheck-token',
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'staff_1', role: 'branch_staff', branchIds: ['branch_test'] } }),
}));
vi.mock('@/stores/appStore', () => ({ useAppStore: () => ({ selectedBranchId: 'branch_test' }) }));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: [{ id: 'branch_test', name: 'Test Outlet' }] }),
}));
vi.mock('@/hooks/useMenu', () => ({
  useStrictWalkInMenu: () => ({
    eligibleItems: [{ id: 'prod_1', name: 'Burger', price: 100 }],
    ineligibleItems: [], allItems: [{ id: 'prod_1', name: 'Burger', price: 100 }],
    isLoading: false, error: null,
  }),
}));
vi.mock('@/features/orders/hooks/useWalkInQuote', () => ({
  useWalkInQuote: () => ({
    quote: { branchId: 'branch_test', branchName: 'Test Outlet', totals },
    isLoading: false, error: null, retry: () => {},
  }),
}));

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let closeCount = 0;
let created: unknown[] = [];

async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}
function buttonNamed(label: string): Element {
  return getByRole(host, 'button', { name: new RegExp(label) });
}
function submitButton(): HTMLButtonElement {
  return [...host.querySelectorAll('button')].find((b) => b.type === 'submit') as HTMLButtonElement;
}
function pressed(label: string): string | null {
  return buttonNamed(label).getAttribute('aria-pressed');
}

function TillHarness() {
  const [open, setOpen] = React.useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Reopen till</button>
      <ManualOrderCreateModal
        isOpen={open}
        onClose={() => { closeCount += 1; setOpen(false); }}
        onOrderCreated={(receipt) => { created.push(receipt); }}
      />
    </>
  );
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  fetchMock = vi.fn();
  closeCount = 0;
  created = [];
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

describe('ManualOrderCreateModal ticket reset', () => {
  it('resets orderType to takeaway after a dine-in ticket closes and reopens', async () => {
    await click(buttonNamed('Dine-In'));
    expect(pressed('Dine-In')).toBe('true');
    expect(host.textContent).toContain('Table number');

    await click(getByRole(host, 'button', { name: 'Close' }));
    await click(getByRole(host, 'button', { name: 'Reopen till' }));

    expect(pressed('Takeaway')).toBe('true');
    expect(pressed('Dine-In')).toBe('false');
    expect(host.textContent).not.toContain('Table number');
  });

  it('ignores a stale success resolving after close/reopen', async () => {
    const pending = deferred<Response>();
    fetchMock.mockImplementationOnce(() => pending.promise);

    await click(buttonNamed('Burger'));
    await click(submitButton());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await click(getByRole(host, 'button', { name: 'Close' }));
    await click(getByRole(host, 'button', { name: 'Reopen till' }));
    await click(buttonNamed('Burger'));
    expect(host.textContent).toContain('Burger × 1');
    const closesBefore = closeCount;

    await act(async () => {
      pending.resolve({
        ok: true, status: 200,
        json: async () => ({ orderId: 'ord_stale', replayed: false, totals }),
      } as unknown as Response);
      await Promise.resolve();
    });

    expect(host.textContent).toContain('New walk-in order');
    expect(host.textContent).toContain('Burger × 1');
    expect(submitButton().disabled).toBe(false);
    expect(closeCount).toBe(closesBefore);
    expect(created).toHaveLength(0);
  });

  it('ignores a stale failure resolving after close/reopen', async () => {
    const pending = deferred<Response>();
    fetchMock.mockImplementationOnce(() => pending.promise);

    await click(buttonNamed('Burger'));
    await click(submitButton());
    await click(getByRole(host, 'button', { name: 'Close' }));
    await click(getByRole(host, 'button', { name: 'Reopen till' }));
    await click(buttonNamed('Burger'));

    await act(async () => {
      pending.resolve({
        ok: false, status: 400,
        json: async () => ({ code: 'BAD', error: 'Stale failure' }),
      } as unknown as Response);
      await Promise.resolve();
    });

    expect(host.textContent).toContain('Burger × 1');
    expect(host.textContent).not.toContain('Stale failure');
    expect(submitButton().disabled).toBe(false);
  });
});
