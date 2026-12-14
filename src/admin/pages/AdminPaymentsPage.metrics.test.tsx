// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  useStores: () => ({
    data: [
      { id: "str_001", name: "Navrangpura Store" },
      { id: "str_002", name: "Nehrunagar Store" },
    ],
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import {
  AdminPaymentsPage,
  computePaymentMetrics,
} from "./AdminPaymentsPage";
import type { TransactionDetails } from "./paymentsData";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const row = (overrides: Partial<TransactionDetails>): TransactionDetails => ({
  id: "pay_1",
  orderId: "ORD_1",
  amountPaise: 10000,
  currency: "INR",
  gateway: "Razorpay UPI",
  gatewayPaymentId: "pay_gw_1",
  status: "CAPTURED",
  verificationStatus: "VERIFIED",
  createdAt: "2026-01-01T10:00:00.000Z",
  capturedAt: null,
  customer: { name: "Alice", email: "alice@example.test", phone: "9000000000" },
  store: { id: "str_001", name: "Burgonomics Test" },
  timeline: [],
  metadata: {},
  signature: "",
  webhookEvents: [],
  refunds: [],
  auditLogs: [],
  ...overrides,
});

const dayKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const now = new Date();
const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
const today = dayKey(todayDate);
const yesterday = dayKey(yesterdayDate);
const at = (date: Date) => date.toISOString();

describe("computePaymentMetrics revenue basis", () => {
  it("counts partially and fully refunded captures as gross captured revenue", () => {
    const metrics = computePaymentMetrics(
      [
        row({ id: "cap", amountPaise: 10000, status: "CAPTURED", createdAt: at(todayDate) }),
        row({ id: "part", amountPaise: 20000, status: "PARTIALLY_REFUNDED", createdAt: at(todayDate) }),
        row({ id: "full", amountPaise: 30000, status: "REFUNDED", createdAt: at(todayDate) }),
        row({ id: "failed", amountPaise: 40000, status: "FAILED", createdAt: at(todayDate) }),
        row({ id: "pending", amountPaise: 50000, status: "PENDING", createdAt: at(todayDate) }),
      ],
      { today, yesterday },
    );

    // ₹100 + ₹200 + ₹300; the failed and pending attempts are not captures.
    expect(metrics.todayRevenue).toBe(600);
    expect(metrics.successfulCount).toBe(3);
  });

  it("uses the same captured set for the count and the success-rate numerator", () => {
    const metrics = computePaymentMetrics(
      [
        row({ id: "cap", status: "CAPTURED" }),
        row({ id: "part", status: "PARTIALLY_REFUNDED" }),
        row({ id: "full", status: "REFUNDED" }),
        row({ id: "failed", status: "FAILED" }),
        row({ id: "pending", status: "PENDING" }),
      ],
      { today, yesterday },
    );

    expect(metrics.totalAttempts).toBe(5);
    expect(metrics.successfulCount).toBe(3);
    expect(metrics.gatewaySuccessRate).toBe(
      ((metrics.successfulCount / metrics.totalAttempts) * 100).toFixed(1),
    );
  });

  it("computes the day-over-day delta from the same gross captured basis", () => {
    const metrics = computePaymentMetrics(
      [
        row({ id: "today_part", amountPaise: 20000, status: "PARTIALLY_REFUNDED", createdAt: at(todayDate) }),
        row({ id: "yesterday_cap", amountPaise: 10000, status: "CAPTURED", createdAt: at(yesterdayDate) }),
        row({ id: "yesterday_failed", amountPaise: 99900, status: "FAILED", createdAt: at(yesterdayDate) }),
      ],
      { today, yesterday },
    );

    expect(metrics.todayRevenue).toBe(200);
    expect(metrics.yesterdayRevenue).toBe(100);
    expect(metrics.revenueDeltaPct).toBe("100.0");
  });

  it("reports no delta when there is no prior-day capture", () => {
    const metrics = computePaymentMetrics(
      [row({ id: "today", status: "CAPTURED", createdAt: at(todayDate) })],
      { today, yesterday },
    );
    expect(metrics.revenueDeltaPct).toBeNull();
  });
});

let container: HTMLDivElement;
let root: Root;

async function flush(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.restoreAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("AdminPaymentsPage KPI labelling", () => {
  it("labels the KPI cards as a filtered view once a filter is active", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminPaymentsPage initialTxns={[row({ id: "pay_today" })]} />
        </MemoryRouter>,
      );
    });
    await flush();

    expect(container.textContent).not.toContain("FILTERED VIEW");

    const statusSelect = Array.from(container.querySelectorAll("select")).find(
      (select) => Array.from(select.options).some((option) => option.value === "CAPTURED"),
    );
    if (!statusSelect) throw new Error("Status filter select not found");

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value",
      )?.set;
      setter?.call(statusSelect, "CAPTURED");
      statusSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();

    // Every KPI card now says its figure is for the filtered view.
    const titles = Array.from(container.querySelectorAll("span"))
      .map((span) => span.textContent ?? "")
      .filter((text) => text.includes("FILTERED VIEW"));
    expect(titles.length).toBe(4);
  });
});
