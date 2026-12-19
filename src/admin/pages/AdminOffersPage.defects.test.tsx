// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  offers: [
    {
      id: "OFF-1",
      name: "Midweek BOGO",
      description: "Weekday deal",
      type: "Percentage Discount" as const,
      discountValue: 10,
      status: "Active" as const,
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
      stores: [] as string[],
    },
  ],
  createOffer: vi.fn(),
  updateOfferStatus: vi.fn(),
  deleteOffer: vi.fn(),
}));

vi.mock("./marketingData", () => ({
  marketingStorage: {
    getOffers: () => mocks.offers,
    subscribe: () => () => undefined,
    createOffer: mocks.createOffer,
    updateOfferStatus: mocks.updateOfferStatus,
    deleteOffer: mocks.deleteOffer,
  },
}));

import { AdminOffersPage, validateOfferInput } from "./AdminOffersPage";

let container: HTMLDivElement;
let root: Root;

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await Promise.resolve();
}

async function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

const base = {
  name: "Festive 20",
  type: "Percentage Discount" as const,
  validFrom: "2026-02-01",
  validTo: "2026-02-28",
  discountValue: 20,
  minOrderValue: 299,
};

describe("defect 1 — create-offer validation", () => {
  it("accepts a valid offer and rejects reversed dates, >100%, negatives, blank name", () => {
    expect(validateOfferInput(base)).toBeNull();
    expect(validateOfferInput({ ...base, validTo: "2026-01-31" })).toMatch(/Valid Until/);
    expect(validateOfferInput({ ...base, discountValue: 150 })).toMatch(/100%/);
    expect(validateOfferInput({ ...base, discountValue: -5 })).toMatch(/greater than 0/);
    expect(validateOfferInput({ ...base, minOrderValue: -1 })).toMatch(/negative/);
    expect(validateOfferInput({ ...base, name: "   " })).toMatch(/name is required/);
  });

  it("blocks submission with a role=alert error and does not call createOffer", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminOffersPage />
        </MemoryRouter>,
      );
    });
    await Promise.resolve();

    const open = Array.from(container.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Create Promo Offer"),
    );
    await click(open!);

    const inputs = Array.from(container.querySelectorAll("input"));
    const nameInput = container.querySelector('input[placeholder*="Free Pepsi"]') as HTMLInputElement;
    const dateInputs = inputs.filter((i) => i.type === "date");
    await setValue(nameInput, "Backwards Offer");
    await setValue(dateInputs[0], "2026-02-10");
    await setValue(dateInputs[1], "2026-02-01");

    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await Promise.resolve();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toMatch(/Valid Until/);
    expect(mocks.createOffer).not.toHaveBeenCalled();
  });
});

describe("defect 2b — geo copy matches the local-draft data model", () => {
  it("renders the honest no-geo state, never a fenced claim or an outlet count", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminOffersPage />
        </MemoryRouter>,
      );
    });
    await Promise.resolve();

    const text = (container.textContent ?? "").replace(/\s+/g, " ");

    // MarketingOffer has no geo field and these offers are browser-local
    // drafts, so the card may not claim geo boundaries or a live outlet count.
    expect(text).toContain("No geo targeting configured");
    expect(text).toContain("local drafts");
    expect(text).not.toContain("Geo-Fenced");
    expect(text).not.toContain("Geo-boundary targeting active");
    expect(text).not.toMatch(/1 outlet/);
    // The empty-stores row is "not configured", never a national scope claim
    // that contradicts the no-geo card above.
    expect(text).not.toContain("National (All)");
    expect(text).toContain("Not configured (local draft)");
  });
});

describe("defect 2 — icon-only row actions have accessible names", () => {
  it("toggle is a labelled switch reflecting state; delete is labelled with the offer name", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminOffersPage />
        </MemoryRouter>,
      );
    });
    await Promise.resolve();

    const toggle = container.querySelector('[aria-label="Suspend offer Midweek BOGO"]');
    expect(toggle).toBeTruthy();
    expect(toggle!.getAttribute("role")).toBe("switch");
    expect(toggle!.getAttribute("aria-checked")).toBe("true");

    const del = container.querySelector('[aria-label="Delete offer Midweek BOGO"]');
    expect(del).toBeTruthy();
    expect(del!.tagName).toBe("BUTTON");
  });
});
