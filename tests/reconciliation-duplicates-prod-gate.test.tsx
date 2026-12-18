// @vitest-environment jsdom
/**
 * Review MEDIUM (E9 follow-up) — the duplicate-payment queue is a DEMO surface.
 *
 * The guard at the `useState` initialiser alone still allowed a production
 * build to render the queue EMPTY, which the subtitle and the "DUPLICATE
 * ALERTS" tile presented as "no duplicate alerts reported" — a reconciliation
 * result nobody measured. Worse, the demo store subscription re-seeded
 * `duplicates` on any store change, so fabricated rows could appear after mount
 * on a screen that had correctly started empty.
 *
 * The queue is now gated exactly like `/admin/payments/:id`: the demo store is
 * never consulted outside a dev build, and the section renders
 * `DemoSurfaceUnavailable` instead. The page's LIVE discrepancy queue (a real
 * server-parked ledger) is a different source and stays available.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  demoFixturesAllowed: vi.fn((_production: boolean | undefined) => true),
  getDuplicates: vi.fn(() => [
    {
      id: 'dup_1',
      orderId: 'ord_dup_1',
      customer: { name: 'Demo Customer' },
      timeDiff: '45s',
      amountPaise: 24900,
      gateway: 'Razorpay',
      probability: '98%',
      status: 'UNRESOLVED',
    },
  ]),
  subscribe: vi.fn(() => () => undefined),
  listenLiveDiscrepancies: vi.fn((onUpdate: (rows: any[]) => void) => {
    onUpdate([]);
    return () => undefined;
  }),
}));

vi.mock('@/admin/demoSurface', () => ({
  demoFixturesAllowed: (production: boolean | undefined) => h.demoFixturesAllowed(production),
}));

vi.mock('@/admin/pages/paymentsData', () => ({
  paymentStorage: {
    getDuplicates: () => h.getDuplicates(),
    subscribe: (cb: () => void) => h.subscribe(cb),
    resolveDuplicate: vi.fn(),
  },
}));

vi.mock('@/admin/services/adminPaymentsService', () => ({
  DISCREPANCY_PAGE_LIMIT: 100,
  adminPaymentsService: {
    listenLiveDiscrepancies: (onUpdate: (rows: any[]) => void, _onError: (e: Error) => void) =>
      h.listenLiveDiscrepancies(onUpdate),
  },
}));

vi.mock('@/admin/hooks/useAdmin', () => ({
  useAdmin: () => ({ role: 'brand_owner' }),
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { resolveDiscrepancy: vi.fn() },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn(), warning: vi.fn() } }));

import { AdminReconciliationPage } from '@/admin/pages/AdminReconciliationPage';

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const actFlagBefore = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');

function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <MemoryRouter>
        <AdminReconciliationPage />
      </MemoryRouter>,
    );
  });
  return container;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  h.getDuplicates.mockClear();
  h.subscribe.mockClear();
  h.listenLiveDiscrepancies.mockClear();
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
  if (actFlagBefore) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actFlagBefore);
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

describe('AdminReconciliationPage — duplicate queue is dev-only', () => {
  it('a production bundle shows the unavailable notice and never reads the demo store', () => {
    h.demoFixturesAllowed.mockReturnValue(false);

    const view = mount();

    expect(view.textContent).toContain('Duplicate-checkout queue is not available');
    // "No duplicate alerts reported" would be a reconciliation claim the screen
    // never made; it must not appear at all outside a dev build.
    expect(view.textContent).not.toContain('No duplicate alerts reported');
    // The demo store is not consulted for the initial state NOR the live
    // subscription that used to re-seed fabricated rows after mount.
    expect(h.getDuplicates).not.toHaveBeenCalled();
    expect(h.subscribe).not.toHaveBeenCalled();
    // The tile must not read 0 either — it says the number was not measured.
    expect(view.textContent).toContain('Not measured');
  });

  it('keeps the LIVE discrepancy queue available in production', () => {
    h.demoFixturesAllowed.mockReturnValue(false);

    const view = mount();

    expect(h.listenLiveDiscrepancies).toHaveBeenCalledTimes(1);
    // A bounded, genuinely empty live queue still states exactly that.
    expect(view.textContent).toContain('No discrepancies in the loaded queue snapshot');
  });

  it('a dev build still renders the demo duplicate queue', () => {
    h.demoFixturesAllowed.mockReturnValue(true);

    const view = mount();

    expect(h.getDuplicates).toHaveBeenCalledTimes(1);
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(view.textContent).toContain('ord_dup_1');
    expect(view.textContent).not.toContain('Duplicate-checkout queue is not available');
  });
});
