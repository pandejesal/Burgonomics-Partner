/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W4-R3-F5 — a coupon's "valid until" date is an IST business day.
 *
 * The old code built the instant with `new Date('YYYY-MM-DDT23:59:59')`, which
 * the JS engine interprets in the DEVICE timezone. On a UTC device that coupon
 * stopped working at 18:29:59Z (23:59:59 IST) instead of at the end of the IST
 * day, and the values sent to the server depended on where the admin sat. The
 * expected instant below is written in UTC, so this test passes on any machine
 * regardless of its TZ setting.
 */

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

describe("AdminCouponsPage — valid-until is an IST day end (W4-R3-F5)", () => {
  it("sends the last millisecond of the IST day, not the device's midnight", async () => {
    await renderPage();
    await act(async () => findButton("Create coupon").click());

    setValue(
      document.querySelector('input[placeholder="SAVE100"]') as HTMLInputElement,
      "IST500",
    );
    setValue(fieldByLabel("Rupees off"), "500");
    setValue(document.querySelector('input[type="date"]') as HTMLInputElement, "2030-01-31");

    const form = document.getElementById("coupon-create-form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(apiMocks.createCoupon).toHaveBeenCalledTimes(1);
    const payload = apiMocks.createCoupon.mock.calls[0][0];
    // 23:59:59.999 IST == 18:29:59.999Z — an absolute instant, TZ-independent.
    expect(payload.validToMs).toBe(Date.UTC(2030, 0, 31, 18, 29, 59, 999));
    expect(new Date(payload.validToMs).toISOString()).toBe("2030-01-31T18:29:59.999Z");
  });
});
