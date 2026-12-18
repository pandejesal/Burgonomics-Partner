// @vitest-environment jsdom
/**
 * Reconciliation board → payment detail link.
 *
 * The discrepancy queue is LIVE server data, but `/admin/payments/:id` is a
 * demo fixture board with no live source. A production build must not send an
 * operator from a real discrepancy into fabricated payment rows; the action now
 * states the limitation instead. DEV keeps the fixture inspection link.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const liveRow = {
  id: "disc_1",
  orderId: "BUR-9001",
  razorpayPaymentId: "pay_REAL_gateway_id",
  reason: "AMOUNT_MISMATCH",
  expectedPaise: 42000,
  actualPaise: 41000,
  status: "needs_review",
};

const h = vi.hoisted(() => ({
  demoFixturesAllowed: vi.fn((_production: boolean | undefined) => true),
  toastInfo: vi.fn(),
  listenLiveDiscrepancies: vi.fn(),
  getDuplicates: vi.fn(() => []),
  subscribe: vi.fn(() => () => undefined),
}));

vi.mock("@/admin/demoSurface", () => ({
  demoFixturesAllowed: (production: boolean | undefined) => h.demoFixturesAllowed(production),
}));

vi.mock("@/admin/pages/paymentsData", () => ({
  paymentStorage: {
    getDuplicates: () => h.getDuplicates(),
    subscribe: (cb: () => void) => h.subscribe(cb),
    resolveDuplicate: vi.fn(),
  },
}));

vi.mock("@/admin/services/adminPaymentsService", () => ({
  DISCREPANCY_PAGE_LIMIT: 100,
  adminPaymentsService: {
    listenLiveDiscrepancies: (onUpdate: (rows: any[]) => void, _onError: (e: Error) => void) =>
      h.listenLiveDiscrepancies(onUpdate),
  },
}));

vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner" }),
}));

vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: { resolveDiscrepancy: vi.fn() },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: (...args: unknown[]) => h.toastInfo(...args),
    warning: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

import { AdminReconciliationPage } from "@/admin/pages/AdminReconciliationPage";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const actFlagBefore = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");

function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <MemoryRouter initialEntries={["/admin/reconciliation"]}>
        <LocationProbe />
        <Routes>
          <Route path="/admin/reconciliation" element={<AdminReconciliationPage />} />
          <Route path="/admin/payments/:id" element={<div>PAYMENT DETAIL ROUTE</div>} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return container;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  h.demoFixturesAllowed.mockReturnValue(true);
  h.toastInfo.mockClear();
  h.getDuplicates.mockClear();
  h.subscribe.mockClear();
  h.listenLiveDiscrepancies.mockReset();
  h.listenLiveDiscrepancies.mockImplementation((onUpdate: (rows: any[]) => void) => {
    onUpdate([liveRow]);
    return () => undefined;
  });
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
  if (actFlagBefore) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", actFlagBefore);
  else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

describe("AdminReconciliationPage — payment-detail link is fixture-only", () => {
  it("a production bundle shows a notice instead of navigating into the fixture page", () => {
    h.demoFixturesAllowed.mockReturnValue(false);

    const view = mount();
    expect(view.querySelector('a[href="/admin/payments/pay_REAL_gateway_id"]')).toBeNull();

    const action = Array.from(view.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Audit Payment Flow"),
    );
    expect(action).toBeDefined();

    act(() => {
      action!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(h.toastInfo).toHaveBeenCalledTimes(1);
    expect(String(h.toastInfo.mock.calls[0][0])).toContain("Payment detail is disabled");
    expect(view.textContent).not.toContain("PAYMENT DETAIL ROUTE");
    expect(view.querySelector('[data-testid="location"]')!.textContent).toBe("/admin/reconciliation");
  });

  it("a dev build keeps the fixture inspection link", () => {
    h.demoFixturesAllowed.mockReturnValue(true);

    const view = mount();

    const link = view.querySelector('a[href="/admin/payments/pay_REAL_gateway_id"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toContain("Audit Payment Flow");
  });
});
