// @vitest-environment jsdom
/**
 * Admin accessibility lane 3, finding (3) — the coupon form's "Max discount"
 * field was natively `disabled` whenever the coupon was a flat amount, with no
 * reason exposed to assistive technology. It must stay in the tab order,
 * report `aria-disabled`, and describe why it cannot be edited yet.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const apiSpy = vi.hoisted(() => ({
  listCoupons: vi.fn(async () => ({ coupons: [] })),
  createCoupon: vi.fn(async () => undefined),
  setCouponActive: vi.fn(async () => undefined),
  couponUsage: vi.fn(async () => ({ committed: 0, reserved: 0, rows: [] })),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../src/services/partnerFunctionsApi", () => ({ partnerFunctionsApi: apiSpy }));

import { AdminCouponsPage } from "../src/admin/pages/AdminCouponsPage";

let container: HTMLDivElement;
let root: Root;

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await Promise.resolve();
}

function describedText(rootNode: ParentNode, element: Element): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => Array.from(rootNode.querySelectorAll("[id]")).find((node) => node.id === id)?.textContent ?? "")
    .join(" ")
    .trim();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("finding 3 — the flat-coupon max-discount reason is discoverable", () => {
  it("keeps the field focusable with an accessible description of the reason", async () => {
    await act(async () => {
      root.render(
        React.createElement(MemoryRouter, null, React.createElement(AdminCouponsPage)),
      );
    });
    await Promise.resolve();

    const openForm = Array.from(container.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Create coupon"),
    );
    expect(openForm).toBeTruthy();
    await click(openForm!);

    const input = container.querySelector("#coupon-max-discount") as HTMLInputElement | null;
    expect(input).toBeTruthy();
    expect(input!.getAttribute("aria-label")).toBe("Max discount (₹)");
    expect((input!.labels?.[0]?.textContent ?? "").trim()).toContain("Max discount (₹)");
    expect(input!.hasAttribute("disabled")).toBe(false);
    expect(input!.getAttribute("aria-disabled")).toBe("true");
    expect(describedText(container, input!)).toContain("Only applies to percent coupons");

    await act(async () => {
      input!.focus();
    });
    expect(document.activeElement).toBe(input);
  });
});
