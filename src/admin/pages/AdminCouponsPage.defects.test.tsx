/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  listCoupons: vi.fn(),
  createCoupon: vi.fn(),
  setCouponActive: vi.fn(),
  couponUsage: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("../../services/partnerFunctionsApi", () => ({ partnerFunctionsApi: apiMocks }));
vi.mock("sonner", () => ({ toast: toastMocks }));

import { AdminCouponsPage } from "./AdminCouponsPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.listCoupons.mockResolvedValue({ coupons: [] });
  apiMocks.createCoupon.mockResolvedValue({ coupon: null });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

async function flush() {
  await act(async () => new Promise<void>((r) => setTimeout(r, 0)));
}

async function renderPage() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminCouponsPage />
      </MemoryRouter>,
    );
  });
  await flush();
}

function findButton(text: string): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll("button")).find((b) =>
    (b.textContent ?? "").includes(text),
  );
  if (!btn) throw new Error(`button "${text}" not found`);
  return btn as HTMLButtonElement;
}

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function setValue(field: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("no value setter");
  act(() => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function fieldByLabel(text: string): HTMLInputElement {
  const label = Array.from(document.querySelectorAll("label")).find((l) =>
    (l.textContent ?? "").includes(text),
  );
  const input = label?.querySelector("input");
  if (!input) throw new Error(`field "${text}" not found`);
  return input as HTMLInputElement;
}

/** A coupon row as the server list returns it, with per-test overrides. */
function coupon(overrides: Record<string, unknown> = {}) {
  return {
    code: "SAVE100",
    title: "Flat ₹100 off",
    discountType: "flat",
    value: 100,
    minOrder: 0,
    maxDiscount: null,
    totalCap: null,
    totalUsed: 2,
    committed: 2,
    reserved: 0,
    active: true,
    validToMs: null,
    ...overrides,
  };
}

describe("AdminCouponsPage defects", () => {
  it("exposes create-form toggle state to assistive tech", async () => {
    await renderPage();
    const toggle = findButton("Create coupon");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe("coupon-create-form");

    await click(toggle);
    expect(findButton("Close form").getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("coupon-create-form")).not.toBeNull();

    await click(findButton("Close form"));
    expect(findButton("Create coupon").getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("coupon-create-form")).toBeNull();
  });

  it("rejects a past valid-until date instead of saving an already-expired coupon", async () => {
    await renderPage();
    await click(findButton("Create coupon"));

    setValue(document.querySelector('input[placeholder="SAVE100"]') as HTMLInputElement, "SAVE100");
    setValue(fieldByLabel("Rupees off"), "100");
    setValue(document.querySelector('input[type="date"]') as HTMLInputElement, "2000-01-01");

    const form = document.getElementById("coupon-create-form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(apiMocks.createCoupon).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith(expect.stringMatching(/past/i));
  });

  it("discloses a truncated coupon list as a lower bound instead of a complete set", async () => {
    apiMocks.listCoupons.mockResolvedValue({
      coupons: [
        {
          code: "SAVE100",
          title: "Flat ₹100 off",
          discountType: "flat",
          value: 100,
          minOrder: 0,
          maxDiscount: null,
          totalCap: null,
          totalUsed: 2,
          committed: 2,
          reserved: 0,
          active: true,
          validToMs: null,
        },
      ],
      truncated: true,
    });
    await renderPage();

    const text = document.body.textContent ?? "";
    expect(text).toContain("Capped list");
    expect(text).toContain("lower bounds");
    // The counts are marked as lower bounds too.
    expect(text).toContain("1+ / 1+");
  });

  it("stays quiet when the server returns the complete list", async () => {
    apiMocks.listCoupons.mockResolvedValue({ coupons: [], truncated: false });
    await renderPage();

    expect(document.body.textContent).not.toContain("Capped list");
  });

  it("renders usage times on the IST clock, not the device clock", async () => {
    apiMocks.listCoupons.mockResolvedValue({
      coupons: [
        {
          code: "SAVE100",
          title: "Flat ₹100 off",
          discountType: "flat",
          value: 100,
          minOrder: 0,
          maxDiscount: null,
          totalCap: null,
          totalUsed: 1,
          committed: 1,
          reserved: 0,
          active: true,
          validToMs: null,
        },
      ],
      truncated: false,
    });
    apiMocks.couponUsage.mockResolvedValue({
      code: "SAVE100",
      committed: 1,
      reserved: 0,
      rows: [
        {
          orderId: "ord_1",
          customerId: "cust_1",
          branchId: null,
          discount: 100,
          status: "committed",
          // 18:29Z is 23:59 IST on the same day.
          reservedAtMs: Date.UTC(2030, 0, 31, 18, 29),
        },
      ],
    });
    await renderPage();

    const usageButton = document.querySelector('button[aria-label="View usage for SAVE100"]');
    expect(usageButton).not.toBeNull();
    await click(usageButton!);
    await flush();

    expect(document.body.textContent).toContain("31 Jan 2030, 23:59");
  });

  it("keeps the active/total counts exact when the server list is complete", async () => {
    apiMocks.listCoupons.mockResolvedValue({
      coupons: [
        coupon({ code: "SAVE100", active: true }),
        coupon({ code: "FLAT50", active: false }),
      ],
      truncated: false,
    });
    await renderPage();

    const text = document.body.textContent ?? "";
    expect(text).toContain("1 / 2");
    expect(text).not.toContain("1+ / 2+");
    expect(text).not.toContain("Capped list");
  });

  it("treats the server's 0 timestamp sentinel as no time, not 1 Jan 1970", async () => {
    apiMocks.listCoupons.mockResolvedValue({ coupons: [coupon()], truncated: false });
    apiMocks.couponUsage.mockResolvedValue({
      code: "SAVE100",
      committed: 1,
      reserved: 0,
      rows: [
        {
          orderId: "ord_2",
          customerId: "cust_2",
          branchId: null,
          discount: 100,
          status: "committed",
          // 0 is the server's "no timestamp" sentinel.
          reservedAtMs: 0,
        },
      ],
    });
    await renderPage();

    const usageButton = document.querySelector('button[aria-label="View usage for SAVE100"]');
    expect(usageButton).not.toBeNull();
    await click(usageButton!);
    await flush();

    const text = document.body.textContent ?? "";
    expect(text).toContain("No time recorded");
    expect(text).not.toContain("1970");
  });
});
