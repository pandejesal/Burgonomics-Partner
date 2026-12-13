// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ role: 'branch_staff' as string }));
const firestore = vi.hoisted(() => ({ collection: vi.fn(() => ({})), onSnapshot: vi.fn(() => () => {}) }));

vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock('@/core/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    collection: firestore.collection,
    query: vi.fn(() => ({})),
    where: vi.fn(() => ({})),
    orderBy: vi.fn(() => ({})),
    limit: vi.fn(() => ({})),
    getDocs: vi.fn(async () => ({ docs: [], forEach: () => {} })),
    onSnapshot: firestore.onSnapshot,
  };
});
vi.mock('../hooks/useAdmin', () => ({
  useAdmin: () => ({
    role: session.role,
    adminUser: { email: 'operator@example.invalid', name: 'Operator' },
  }),
}));

import { AdminRefundsPage } from './AdminRefundsPage';
import { partnerFunctionsApi, type ListedRefundRow } from '@/services/partnerFunctionsApi';
import { canAccessRoute, REFUND_CONSOLE_ROLES } from '@/core/auth/routePolicy';
import { getRefundRowActions } from './refundsView';
import { mapListedRefund } from './refundsData';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const row = (overrides: Partial<ListedRefundRow> = {}): ListedRefundRow => ({
  id: 'refund_cancel_BUR_UPI_9001',
  orderId: 'BUR_UPI_9001',
  branchId: 'br_surat',
  status: 'PENDING',
  amountPaise: 35000,
  channel: 'counter_upi',
  settlementMethod: 'counter_upi',
  gatewayStatus: '',
  reason: 'ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT',
  createdAt: '2026-08-01T10:00:00.000Z',
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;

async function flush(times = 5) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderPage() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminRefundsPage />
      </MemoryRouter>,
    );
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

async function chooseMethod(method: 'upi' | 'cash') {
  const radio = container.querySelector<HTMLInputElement>(`input[type="radio"][value="${method}"]`);
  if (!radio) throw new Error(`Tender choice not found: ${method}`);
  await click(radio);
}

function button(text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((candidate) =>
    candidate.textContent?.includes(text),
  );
  if (!found) throw new Error(`Button not found: ${text}`);
  return found as HTMLButtonElement;
}

beforeEach(() => {
  session.role = 'branch_staff';
  firestore.collection.mockClear();
  firestore.onSnapshot.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('AdminRefundsPage — server ledger is the only read path', () => {
  it('shows the branch rows returned by /refunds/list to branch_staff with no Firestore read', async () => {
    const list = vi.spyOn(partnerFunctionsApi, 'listRefunds').mockResolvedValue({
      refunds: [
        row(),
        row({ id: 'refund_cancel_BUR_UPI_9002', orderId: 'BUR_UPI_9002', branchId: 'br_surat' }),
      ],
    });

    await renderPage();

    expect(list).toHaveBeenCalledWith({ limit: 200 });
    expect(container.textContent).toContain('refund_cancel_BUR_UPI_9001');
    expect(container.textContent).toContain('refund_cancel_BUR_UPI_9002');
    expect(firestore.collection).not.toHaveBeenCalledWith(expect.anything(), 'refunds');
    expect(firestore.onSnapshot).not.toHaveBeenCalled();
  });

  it('lets branch_staff close a counter-UPI return from a server row', async () => {
    // The console re-reads the server ledger after a confirmed return; the
    // second read carries the server's own counter-return receipt.
    vi.spyOn(partnerFunctionsApi, 'listRefunds')
      .mockResolvedValueOnce({ refunds: [row()] })
      .mockResolvedValue({
        refunds: [
          row({
            counterReturn: {
              outstandingBeforePaise: 35000,
              returnedPaise: 35000,
              outstandingPaise: 0,
              fullyReturned: true,
              returnMethod: 'cash',
            },
          }),
        ],
      });
    const mark = vi.spyOn(partnerFunctionsApi, 'markCounterReturn').mockResolvedValue({
      success: true,
      refundId: 'refund_cancel_BUR_UPI_9001',
      orderId: 'BUR_UPI_9001',
      returnedPaise: 35000,
      outstandingBeforePaise: 35000,
      outstandingPaise: 0,
      fullyReturned: true,
      returnMethod: 'cash',
    });

    await renderPage();

    expect(container.textContent).toContain('Return at counter (UPI) — manual disposition');
    await chooseMethod('cash');
    await click(button('Mark returned at counter'));

    expect(mark).toHaveBeenCalledWith({
      refundId: 'refund_cancel_BUR_UPI_9001',
      outstandingBeforePaise: 35000,
      returnedPaise: 35000,
      method: 'cash',
    });
    expect(container.textContent).toContain('Counter return recorded — fully returned');
    expect(container.textContent).toContain('Returned as cash');
    expect(container.textContent).not.toContain('Approve Payout');
  });

  it('renders no transaction link and no gateway control for a row without a gateway id', async () => {
    vi.spyOn(partnerFunctionsApi, 'listRefunds').mockResolvedValue({
      refunds: [row({ channel: null, settlementMethod: null, reason: 'Customer changed mind' })],
    });

    await renderPage();

    expect(container.textContent).toContain('No Gateway Txn ID');
    expect(container.querySelector('a[href^="/admin/payments/"]')).toBeNull();
    expect(container.textContent).not.toContain('Approve Payout');
    expect(container.textContent).not.toContain('Retry Release');
    expect(getRefundRowActions(mapListedRefund(row({ channel: null }))).canApprove).toBe(false);
  });

  it('keeps the gateway role predicates brand-only while the till route admits branch roles', async () => {
    expect(REFUND_CONSOLE_ROLES).toEqual(
      expect.arrayContaining(['brand_owner', 'developer', 'branch_owner', 'branch_staff']),
    );
    expect(REFUND_CONSOLE_ROLES).not.toContain('regional_manager');
    expect(canAccessRoute('branch_staff', '/admin/refunds')).toBe(true);
    expect(canAccessRoute('branch_staff', '/admin')).toBe(false);
    expect(canAccessRoute('branch_staff', '/admin/payments')).toBe(false);
    expect(canAccessRoute('customer', '/admin/refunds')).toBe(false);
    expect(canAccessRoute(undefined, '/admin/refunds')).toBe(false);

    // A failed gateway row still offers no retry from the server projection:
    // the endpoint never sends a gateway id the retry needs.
    vi.spyOn(partnerFunctionsApi, 'listRefunds').mockResolvedValue({
      refunds: [row({ status: 'FAILED', channel: null, gatewayStatus: 'gateway_declined' })],
    });
    session.role = 'brand_owner';
    await renderPage();

    expect(container.textContent).not.toContain('Retry Release');
    expect(container.textContent).toContain('No Gateway Txn ID');
  });

  it('requests further pages via nextCursor instead of stopping at page one', async () => {
    const list = vi.spyOn(partnerFunctionsApi, 'listRefunds')
      .mockResolvedValueOnce({
        refunds: [row({ id: 'refund_page_1', orderId: 'ord_page_1' })],
        nextCursor: 'refund_page_1',
      })
      .mockResolvedValueOnce({
        refunds: [row({ id: 'refund_page_2', orderId: 'ord_page_2' })],
        nextCursor: null,
      });

    await renderPage();

    expect(list).toHaveBeenCalledWith({ limit: 200 });
    expect(list).toHaveBeenCalledWith({ limit: 200, cursor: 'refund_page_1' });
    expect(container.textContent).toContain('refund_page_1');
    expect(container.textContent).toContain('refund_page_2');
    expect(container.textContent).not.toContain('Refund ledger truncated');
  });

  it('discloses truncation with a Load more affordance rather than presenting a partial ledger as complete', async () => {
    vi.spyOn(partnerFunctionsApi, 'listRefunds').mockResolvedValue({
      refunds: [row()],
      nextCursor: 'refund_cancel_BUR_UPI_9001',
    });

    await renderPage();

    expect(container.textContent).toContain('Refund ledger truncated');
    expect(container.textContent).toContain('Load more refunds');
  });
});
