// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  offers: [] as never[],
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
  validFrom: "2028-02-29",
  validTo: "2028-02-29",
  discountValue: 20,
};

describe("defect 1 — non-calendar / malformed validity dates are rejected", () => {
  it("accepts a real leap-day range; rejects impossible and malformed dates", () => {
    expect(validateOfferInput(base)).toBeNull();
    for (const bad of ["2026-02-30", "2026-02-29", "2026-13-01", "2026-00-10", "not-a-date", "2026/02/01", "2026-2-1"]) {
      expect(validateOfferInput({ ...base, validFrom: bad, validTo: bad }), bad).toMatch(/real calendar dates/);
    }
    expect(validateOfferInput({ ...base, validFrom: "   ", validTo: "2028-01-01" })).toMatch(/are required/);
    expect(validateOfferInput({ ...base, validTo: "2028-04-31" })).toMatch(/real calendar dates/);
  });
});

describe("defect 2 — create-form labels are programmatically associated", () => {
  it("every form label's htmlFor resolves to its control", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminOffersPage />
        </MemoryRouter>,
      );
    });
    const open = Array.from(container.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Create Promo Offer"),
    );
    await act(async () => {
      open!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const labels = Array.from(container.querySelectorAll("form label"));
    expect(labels.length).toBeGreaterThanOrEqual(7);
    for (const node of labels) {
      const label = node as HTMLLabelElement;
      expect(label.htmlFor, label.textContent ?? "").toBeTruthy();
      expect(container.querySelector(`#${label.htmlFor}`), label.htmlFor).not.toBeNull();
      expect(label.control?.id).toBe(label.htmlFor);
    }
    expect(container.querySelector("#offer-valid-from")?.tagName).toBe("INPUT");
    expect(container.querySelector("#offer-name")?.tagName).toBe("INPUT");
  });
});
