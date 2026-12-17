/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  listUnmatchedPetpooja: vi.fn(),
  reviewUnmatchedPetpoojaOrder: vi.fn(),
  reviewUnmatchedPetpoojaStock: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  state: { user: { role: 'brand_owner' } as { role: string } | null },
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: api,
  UNMATCHED_REVIEW_NOTE_MAX: 500,
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => auth.state }));
vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { PetpoojaUnmatchedPanel } from './PetpoojaUnmatchedPanel';
import { toast } from 'sonner';

const openOrderRow = {
  id: 'upo_open',
  data: {
    orderId: 'ord_1',
    posOrderId: 'pos_9',
    callbackOrderId: 'cb_3',
    rawStatus: 'DELIVERED',
    restId: 'rest_1',
    branchId: 'br_surat',
    status: 'needs_review',
    trusted: true,
    reason: 'no local order matched',
    receivedAtMs: 1765900000000,
    history: [
      { type: 'status_update', rawStatus: 'kitchen_delivered' },
      { type: 'status_update', rawStatus: 'delivered' },
    ],
  },
};

const openStockRow = {
  id: 'q_item',
  data: {
    itemId: 'item_55',
    inStock: false,
    restId: 'rest_1',
    branchId: 'br_surat',
    status: 'needs_review',
    reason: 'item not declared in any product',
  },
};

const reviewedOrderRow = {
  id: 'upo_done',
  data: {
    orderId: 'ord_2',
    status: 'reviewed',
    reviewedBy: 'uid_9',
    reviewNote: 'handled by support',
    reviewedAtMs: 1765900000001,
  },
};

function buttonsWithText(container: HTMLElement, label: string): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll('button')).filter(
    (button) => (button.textContent ?? '').trim() === label,
  ) as HTMLButtonElement[];
}

function buttonWithText(container: HTMLElement, label: string, index = 0): HTMLButtonElement {
  const found = buttonsWithText(container, label)[index];
  if (!found) throw new Error(`button "${label}" (${index}) not rendered`);
  return found;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function flush(times = 4) {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

describe('PetpoojaUnmatchedPanel', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  const renderPanel = async () => {
    await act(async () => {
      root?.render(
        <MemoryRouter>
          <PetpoojaUnmatchedPanel />
        </MemoryRouter>,
      );
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    api.listUnmatchedPetpooja.mockReset();
    api.reviewUnmatchedPetpoojaOrder.mockReset();
    api.reviewUnmatchedPetpoojaStock.mockReset();
    auth.state = { user: { role: 'brand_owner' } };
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
    }
    container.remove();
    root = null;
  });

  it('shows a loading state before the queue read resolves', async () => {
    let resolveList: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      resolveList = resolve;
    });
    api.listUnmatchedPetpooja.mockReturnValueOnce(pending);

    await renderPanel();
    expect(container.textContent).toContain('Loading the Petpooja review queue');

    await act(async () => {
      resolveList({ orders: [], stock: [] });
      await flush();
    });
    expect(container.textContent).not.toContain('Loading the Petpooja review queue');
    expect(container.textContent).toContain('No open parked order events');
    expect(container.textContent).toContain('No open parked stock events');
  });

  it('a failed read is an alert with Retry, never an empty queue; Retry recovers', async () => {
    api.listUnmatchedPetpooja.mockRejectedValueOnce(new Error('queue read failed'));
    await renderPanel();

    expect(container.textContent).toContain('Could not load the Petpooja review queue');
    expect(container.textContent).toContain('queue read failed');
    expect(container.textContent).toContain('this is not an empty queue');
    expect(container.textContent).not.toContain('No open parked order events');

    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [], stock: [] });
    await act(async () => {
      buttonWithText(container, 'Retry').click();
      await flush();
    });

    expect(api.listUnmatchedPetpooja).toHaveBeenCalledTimes(2);
    expect(api.listUnmatchedPetpooja).toHaveBeenLastCalledWith('open');
    expect(container.textContent).toContain('No open parked order events');
    expect(container.textContent).not.toContain('Could not load the Petpooja review queue');
  });

  it('switches to the all filter and renders reviewed rows read-only', async () => {
    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [openOrderRow], stock: [] });
    await renderPanel();
    expect(api.listUnmatchedPetpooja).toHaveBeenCalledWith('open');
    expect(container.textContent).toContain('no local order matched');

    api.listUnmatchedPetpooja.mockResolvedValueOnce({
      orders: [openOrderRow, reviewedOrderRow],
      stock: [],
    });
    await act(async () => {
      buttonWithText(container, 'All').click();
      await flush();
    });

    expect(api.listUnmatchedPetpooja).toHaveBeenLastCalledWith('all');
    expect(container.textContent).toContain('uid_9');
    expect(container.textContent).toContain('handled by support');
    // Terminal rows carry no decision controls at all.
    expect(buttonsWithText(container, 'Mark reviewed')).toHaveLength(1);
    expect(buttonsWithText(container, 'Ignore')).toHaveLength(1);
    // The one remaining action pair belongs to the still-open row.
    expect(container.textContent).toContain('Park ID: upo_open');
  });

  it('renders order and stock evidence, the order link and history', async () => {
    api.listUnmatchedPetpooja.mockResolvedValueOnce({
      orders: [openOrderRow],
      stock: [openStockRow],
    });
    await renderPanel();

    const text = container.textContent ?? '';
    // Order evidence
    expect(text).toContain('ord_1');
    expect(text).toContain('pos_9');
    expect(text).toContain('cb_3');
    expect(text).toContain('DELIVERED');
    expect(text).toContain('rest_1');
    expect(text).toContain('br_surat');
    expect(text).toContain('no local order matched');
    expect(text).toContain('Signature trusted');
    expect(text).toContain('2 event(s)');
    expect(text).toContain('latest status_update · delivered');
    // Stock evidence; this legacy row has no receivedAt, so it reads Unknown.
    expect(text).toContain('item_55');
    expect(text).toContain('Off (out of stock)');
    expect(text).toContain('item not declared in any product');
    expect(text).toContain('Unknown');

    const link = container.querySelector('a[href="/orders/ord_1"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toBe('ord_1');
  });

  it('marking reviewed posts the decision with a note, toasts success and reloads', async () => {
    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [openOrderRow], stock: [] });
    await renderPanel();

    const noteInput = container.querySelector('input[aria-label^="Review note"]') as HTMLInputElement;
    // The input is capped at the server's 500-char limit.
    expect(noteInput.maxLength).toBe(500);
    await act(async () => {
      setInputValue(noteInput, 'verified with kitchen');
      await flush();
    });

    api.reviewUnmatchedPetpoojaOrder.mockResolvedValueOnce({
      kind: 'order',
      id: 'upo_open',
      status: 'reviewed',
      alreadyReviewed: false,
    });
    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [], stock: [] });

    await act(async () => {
      buttonWithText(container, 'Mark reviewed').click();
      await flush(8);
    });

    expect(api.reviewUnmatchedPetpoojaOrder).toHaveBeenCalledWith('upo_open', {
      status: 'reviewed',
      note: 'verified with kitchen',
    });
    expect(toast.success).toHaveBeenCalledWith('Parked event marked reviewed.');
    expect(api.listUnmatchedPetpooja).toHaveBeenCalledTimes(2);
    expect(api.listUnmatchedPetpooja).toHaveBeenLastCalledWith('open');
    expect(container.textContent).toContain('No open parked order events');
  });

  it('a stock row posts to the stock review route', async () => {
    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [], stock: [openStockRow] });
    await renderPanel();

    api.reviewUnmatchedPetpoojaStock.mockResolvedValueOnce({
      kind: 'stock',
      id: 'q_item',
      status: 'reviewed',
      alreadyReviewed: false,
    });
    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [], stock: [] });

    await act(async () => {
      buttonWithText(container, 'Mark reviewed').click();
      await flush(8);
    });

    expect(api.reviewUnmatchedPetpoojaStock).toHaveBeenCalledWith('q_item', {
      status: 'reviewed',
    });
    expect(api.reviewUnmatchedPetpoojaOrder).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Parked event marked reviewed.');
  });

  it('reports an already-reviewed decision honestly and still reloads', async () => {
    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [openOrderRow], stock: [] });
    await renderPanel();
    api.listUnmatchedPetpooja.mockResolvedValueOnce({
      orders: [openOrderRow, reviewedOrderRow],
      stock: [],
    });
    await act(async () => {
      buttonWithText(container, 'All').click();
      await flush();
    });

    api.reviewUnmatchedPetpoojaOrder.mockResolvedValueOnce({
      id: 'upo_open',
      status: 'reviewed',
      alreadyReviewed: true,
    });
    api.listUnmatchedPetpooja.mockResolvedValueOnce({
      orders: [reviewedOrderRow],
      stock: [],
    });

    await act(async () => {
      buttonWithText(container, 'Mark reviewed').click();
      await flush(8);
    });

    expect(toast.info).toHaveBeenCalledWith('Already reviewed — the earlier decision was kept.');
    expect(toast.success).not.toHaveBeenCalled();
    expect(api.listUnmatchedPetpooja).toHaveBeenLastCalledWith('all');
    expect(api.listUnmatchedPetpooja).toHaveBeenCalledTimes(3);
  });

  it('a failed decision is an error toast, never a success, and keeps the row', async () => {
    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [openOrderRow], stock: [] });
    await renderPanel();

    api.reviewUnmatchedPetpoojaOrder.mockRejectedValueOnce(new Error('Server error 503'));
    await act(async () => {
      buttonWithText(container, 'Ignore').click();
      await flush(8);
    });

    expect(toast.error).toHaveBeenCalledWith(
      'Could not record the decision: Server error 503',
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(api.listUnmatchedPetpooja).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Park ID: upo_open');
  });

  it('hides decision controls (but keeps the evidence) for a role the server refuses', async () => {
    auth.state = { user: { role: 'regional_manager' } };
    api.listUnmatchedPetpooja.mockResolvedValueOnce({ orders: [openOrderRow], stock: [] });
    await renderPanel();

    expect(container.textContent).toContain('no local order matched');
    expect(container.textContent).toContain('reserved for brand owners, developers and support');
    expect(buttonsWithText(container, 'Mark reviewed')).toHaveLength(0);
    expect(buttonsWithText(container, 'Ignore')).toHaveLength(0);
    expect(container.querySelector('input[aria-label^="Review note"]')).toBeNull();
  });
});
