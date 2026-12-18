// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W12-R3-F10: the "Live" pause control was decorative — the onSnapshot
 * listener applied every update regardless. Pausing now really holds updates
 * (the latest snapshot waits in a ref) and resuming applies it, so the control
 * does what its label says.
 */

const listener = vi.hoisted(() => ({
  onUpdate: null as null | ((rows: any[], coverage: any) => void),
  onError: null as null | ((err: Error) => void),
}));

vi.mock("@/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/core/config/firebase", () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: "usr_01", name: "Operator", role: "developer" } }),
}));
vi.mock("../hooks/useAdmin", () => ({
  useAdmin: () => ({
    role: "brand_owner",
    admin: { email: "owner@burgonomics.com", name: "Brand Owner" },
    assignedStoreIds: [],
  }),
}));
vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useStores: () => ({ data: [] }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("../services/adminPaymentsService", () => ({
  deriveAggregateRefundStatus: () => "UNKNOWN",
  adminPaymentsService: {
    listenLiveTransactions: (
      onUpdate: (rows: any[], coverage: any) => void,
      onError: (err: Error) => void,
    ) => {
      listener.onUpdate = onUpdate;
      listener.onError = onError;
      return () => undefined;
    },
    ledgerCoverage: () => ({
      source: "orders",
      bounded: true,
      limit: 200,
      capped: false,
      statement: "Bounded ledger for this test.",
    }),
  },
}));

import { AdminPaymentsPage } from "./AdminPaymentsPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

const row = (id: string, customer: string) => ({
  id,
  orderId: `ORD_${id}`,
  amountPaise: 10000,
  currency: "INR",
  gateway: "Razorpay UPI",
  gatewayPaymentId: `pay_${id}`,
  status: "CAPTURED",
  verificationStatus: "VERIFIED",
  createdAt: "2026-01-01T10:00:00.000Z",
  capturedAt: null,
  customer: { name: customer, email: "a@example.test", phone: "9000000000" },
  store: { id: "str_001", name: "Burgonomics Test" },
  timeline: [],
  metadata: {},
  signature: "",
  webhookEvents: [],
  refunds: [],
  auditLogs: [],
});

const coverage = {
  source: "orders",
  bounded: true,
  limit: 200,
  capped: false,
  statement: "Bounded ledger for this test.",
};

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function deliver(rows: any[]) {
  await act(async () => {
    listener.onUpdate?.(rows, coverage);
  });
  await flush();
}

function clickButton(label: string) {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.getAttribute("aria-label") === label,
  ) as HTMLButtonElement | undefined;
  if (!button) throw new Error(`button "${label}" not found`);
  return button;
}

beforeEach(() => {
  listener.onUpdate = null;
  listener.onError = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("AdminPaymentsPage live pause", () => {
  it("holds incoming updates while paused and applies the latest on resume", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminPaymentsPage />
        </MemoryRouter>,
      );
    });
    await flush();

    await deliver([row("pay_1", "First Customer")]);
    expect(container.textContent).toContain("First Customer");

    // Pause: the control now says Paused and stops applying updates.
    await act(async () => {
      clickButton("Pause live updates").click();
    });
    expect(container.textContent).toContain("Paused");

    await deliver([row("pay_1", "First Customer"), row("pay_2", "Held Customer")]);
    expect(container.textContent).not.toContain("Held Customer");
    expect(container.textContent).toContain("First Customer");

    // Resume: the snapshot received while paused is applied.
    await act(async () => {
      clickButton("Resume live updates").click();
    });
    expect(container.textContent).toContain("Held Customer");
    expect(container.textContent).toContain("Live");
  });

  it("keeps applying updates while live", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminPaymentsPage />
        </MemoryRouter>,
      );
    });
    await flush();

    await deliver([row("pay_1", "First Customer")]);
    await deliver([row("pay_2", "Second Customer")]);

    expect(container.textContent).toContain("Second Customer");
  });
});
