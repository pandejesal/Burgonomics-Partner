// @vitest-environment jsdom
/**
 * Payment-detail route: the demo guard must run before the fixture lookup is
 * interpreted.
 *
 * The page resolves its record from the DEV-only in-memory fixture ledger. In a
 * production bundle that ledger is `[]`, so a REAL gateway payment id always hit
 * the "Transaction Not Found" return before the demo guard — telling a brand
 * admin during reconciliation that a real transaction does not exist. The guard
 * now runs first: production renders one honest unavailable surface, never
 * fixture customer/payment data, and never a false "not found".
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  demoFixturesAllowed: vi.fn((_production: boolean | undefined) => true),
  getTransactionById: vi.fn(),
  subscribe: vi.fn(() => () => undefined),
}));

vi.mock("@/admin/demoSurface", () => ({
  demoFixturesAllowed: (production: boolean | undefined) => h.demoFixturesAllowed(production),
}));

vi.mock("@/admin/pages/paymentsData", () => ({
  paymentStorage: {
    getTransactionById: (id: string) => h.getTransactionById(id),
    subscribe: (cb: () => void) => h.subscribe(cb),
  },
}));

vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner" }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));

import { AdminPaymentDetailsPage } from "@/admin/pages/AdminPaymentDetailsPage";
import type { PaymentTransaction } from "@/admin/pages/paymentsData";

const fixtureTxn: PaymentTransaction = {
  id: "pay_fixture_1",
  orderId: "BUR-8201",
  amountPaise: 42000,
  currency: "INR",
  gateway: "Razorpay UPI",
  gatewayPaymentId: "pay_gateway_fixture_1",
  status: "CAPTURED",
  verificationStatus: "VERIFIED",
  createdAt: "2026-07-19 14:12:05",
  capturedAt: "2026-07-19 14:12:12",
  customer: {
    name: "Aarav Mehta",
    email: "aarav.mehta@gmail.com",
    phone: "+91 98765 43210",
  },
  store: { id: "str_001", name: "Burgonomics Navrangpura" },
  timeline: [],
  metadata: {},
  signature: "sig_fixture",
  webhookEvents: [],
  refunds: [],
  auditLogs: [],
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const actFlagBefore = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");

function mount(id: string) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <MemoryRouter initialEntries={[`/admin/payments/${id}`]}>
        <Routes>
          <Route path="/admin/payments/:id" element={<AdminPaymentDetailsPage />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return container;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  h.demoFixturesAllowed.mockReturnValue(true);
  h.getTransactionById.mockReset();
  h.subscribe.mockClear();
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

describe("AdminPaymentDetailsPage — demo guard runs before the lookup", () => {
  it("a production bundle never says 'Transaction Not Found' for a real id", () => {
    h.demoFixturesAllowed.mockReturnValue(false);
    // Exactly the production fixture store: the id is not in it.
    h.getTransactionById.mockReturnValue(undefined);

    const view = mount("pay_REAL_gateway_id");

    expect(view.textContent).toContain("Payment detail is not available");
    expect(view.textContent).not.toContain("Transaction Not Found");
    // The DEV-only fixture store is never consulted in production.
    expect(h.getTransactionById).not.toHaveBeenCalled();
    expect(h.subscribe).not.toHaveBeenCalled();
    // One honest surface with a working way back.
    const back = view.querySelector('a[href="/admin/payments"]');
    expect(back).not.toBeNull();
    expect(back!.textContent).toContain("Return to Payments");
  });

  it("a production bundle never renders fixture customer/payment data", () => {
    h.demoFixturesAllowed.mockReturnValue(false);
    // Even if the store could return a row, the guard must render nothing.
    h.getTransactionById.mockReturnValue(fixtureTxn);

    const view = mount(fixtureTxn.id);

    expect(view.textContent).not.toContain("Aarav Mehta");
    expect(view.textContent).not.toContain("aarav.mehta@gmail.com");
    expect(view.textContent).not.toContain("+91 98765 43210");
    expect(view.textContent).not.toContain("Transaction Details");
    expect(view.textContent).toContain("Payment detail is not available");
    expect(h.getTransactionById).not.toHaveBeenCalled();
  });

  it("a dev build still renders the fixture detail for inspection", () => {
    h.demoFixturesAllowed.mockReturnValue(true);
    h.getTransactionById.mockReturnValue(fixtureTxn);

    const view = mount(fixtureTxn.id);

    expect(h.getTransactionById).toHaveBeenCalledWith(fixtureTxn.id);
    expect(h.subscribe).toHaveBeenCalledTimes(1);
    expect(view.textContent).toContain(`Transaction Details: ${fixtureTxn.id}`);
    expect(view.textContent).toContain("Aarav Mehta");
    expect(view.textContent).not.toContain("Payment detail is not available");
  });

  it("a dev build still reports an unknown fixture id as not found", () => {
    h.demoFixturesAllowed.mockReturnValue(true);
    h.getTransactionById.mockReturnValue(undefined);

    const view = mount("pay_not_a_fixture");

    expect(view.textContent).toContain("Transaction Not Found");
    expect(view.textContent).not.toContain("Payment detail is not available");
  });
});
