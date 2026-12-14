// @vitest-environment jsdom
/**
 * Refunds board → payment detail link.
 *
 * `/admin/payments/:id` is a demo fixture board with no live source. In a
 * production build it renders an unavailable notice, so the "View Original Txn
 * ID" link on a real refund row must not navigate there. It now surfaces the
 * same limitation notice the payments list uses, while DEV keeps the link for
 * fixture inspection.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  demoFixturesAllowed: vi.fn((_production: boolean | undefined) => true),
  toastInfo: vi.fn(),
}));

vi.mock("@/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));

vi.mock("@/core/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));

vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    collection: vi.fn(() => ({})),
    query: vi.fn(() => ({})),
    where: vi.fn(() => ({})),
    orderBy: vi.fn(() => ({})),
    limit: vi.fn(() => ({})),
    getDocs: vi.fn(async () => ({ docs: [], forEach: () => {} })),
    onSnapshot: vi.fn(),
  };
});

vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner" }),
}));

vi.mock("@/admin/demoSurface", () => ({
  demoFixturesAllowed: (production: boolean | undefined) => h.demoFixturesAllowed(production),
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

import { AdminRefundsPage } from "@/admin/pages/AdminRefundsPage";
import type { RefundDetails } from "@/admin/pages/paymentsData";

const refund: RefundDetails = {
  id: "rf_1",
  paymentId: "pay_REAL_gateway_id",
  orderId: "BUR-9001",
  customerName: "Real Customer",
  storeName: "Burgonomics Test Store",
  amountPaise: 42000,
  reason: "Customer request",
  status: "PENDING",
  processedBy: "Server",
  gatewayStatus: "pending",
  createdAt: "2026-12-01 10:00:00",
  completedAt: null,
};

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
      <MemoryRouter initialEntries={["/admin/refunds"]}>
        <LocationProbe />
        <Routes>
          <Route path="/admin/refunds" element={<AdminRefundsPage initialRefunds={[refund]} />} />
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

describe("AdminRefundsPage — payment-detail link is fixture-only", () => {
  it("a production bundle shows a notice instead of navigating into the fixture page", () => {
    h.demoFixturesAllowed.mockReturnValue(false);

    const view = mount();
    expect(view.querySelector('a[href="/admin/payments/pay_REAL_gateway_id"]')).toBeNull();

    const action = Array.from(view.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("View Original Txn ID"),
    );
    expect(action).toBeDefined();

    act(() => {
      action!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(h.toastInfo).toHaveBeenCalledTimes(1);
    expect(String(h.toastInfo.mock.calls[0][0])).toContain("Payment detail is disabled");
    expect(view.textContent).not.toContain("PAYMENT DETAIL ROUTE");
    expect(view.querySelector('[data-testid="location"]')!.textContent).toBe("/admin/refunds");
  });

  it("a dev build keeps the fixture inspection link", () => {
    h.demoFixturesAllowed.mockReturnValue(true);

    const view = mount();

    const link = view.querySelector('a[href="/admin/payments/pay_REAL_gateway_id"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toContain("View Original Txn ID");
  });
});
