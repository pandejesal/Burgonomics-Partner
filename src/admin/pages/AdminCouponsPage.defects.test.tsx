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
});
