/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Admin ratings page (GET /admin/ratings).
 *
 * The service is mocked here on purpose: its wire contract is pinned in
 * `adminRatingsService.test.ts`, and this suite covers what an operator sees —
 * summary numbers, empty/error states, branch switching, and the guarantee
 * that no customer identity field can reach the DOM.
 */

const session = vi.hoisted(() => ({
  user: {
    id: "unit-operator",
    name: "Unit Operator",
    email: "operator@example.invalid",
    role: "regional_manager",
    branchIds: ["br_surat"],
    cityIds: ["Surat"],
  } as Record<string, unknown>,
  branches: [
    { id: "br_surat", name: "Burgonomics - Surat" },
    { id: "br_ahmedabad", name: "Burgonomics - Ahmedabad" },
  ],
}));

vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: session.user }),
}));

vi.mock("@/hooks/useBranches", () => ({
  useBranches: () => ({ branches: session.branches, isLoading: false }),
}));

const ratingsMocks = vi.hoisted(() => ({ fetchBranchRatings: vi.fn() }));

vi.mock("../services/adminRatingsService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/adminRatingsService")>();
  return {
    ...actual,
    adminRatingsService: { fetchBranchRatings: ratingsMocks.fetchBranchRatings },
  };
});

import { AdminRatingsPage, ratingsBranchOptions } from "./AdminRatingsPage";
import {
  AdminRatingsError,
  type AdminRatingsResponse,
} from "../services/adminRatingsService";
import { labelsFor, resolveAccessibleName } from "@/test/a11yQueries";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function ratingsFixture(overrides: Partial<AdminRatingsResponse> = {}): AdminRatingsResponse {
  return {
    ok: true,
    branchId: "br_surat",
    summary: {
      count: 3,
      averageStars: 4.33,
      distribution: { "1": 0, "2": 0, "3": 1, "4": 0, "5": 2 },
      topTags: [
        { tag: "tasty", count: 2 },
        { tag: "slow service", count: 1 },
      ],
    },
    recent: [
      {
        orderId: "BUR-1001",
        stars: 5,
        tags: ["tasty"],
        comment: "Fries were cold\nbut the burger was great",
        createdAt: "2026-07-19T12:00:00.000Z",
      },
      {
        orderId: "BUR-1002",
        stars: 4,
        tags: ["slow service"],
        createdAt: "2026-07-18T12:00:00.000Z",
      },
      { orderId: "BUR-1003", stars: 4, tags: [], createdAt: null },
    ],
    ...overrides,
  };
}

const emptyFixture: AdminRatingsResponse = {
  ok: true,
  branchId: "br_surat",
  summary: {
    count: 0,
    averageStars: null,
    distribution: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 },
    topTags: [],
  },
  recent: [],
};

async function renderPage(): Promise<void> {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AdminRatingsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    // Flush the service promise chain and the resulting React update.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function branchSelect(): HTMLSelectElement {
  const select = host.querySelector<HTMLSelectElement>("#ratings-branch");
  expect(select).not.toBeNull();
  return select!;
}

async function changeBranch(value: string): Promise<void> {
  const select = branchSelect();
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  session.user = {
    ...session.user,
    role: "regional_manager",
    branchIds: ["br_surat"],
  };
  ratingsMocks.fetchBranchRatings.mockReset();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  queryClient.clear();
});

describe("AdminRatingsPage — ratings report", () => {
  it("renders the summary, distribution counts and tag chips from the response", async () => {
    ratingsMocks.fetchBranchRatings.mockResolvedValue(ratingsFixture());

    await renderPage();
    await settle();

    expect(ratingsMocks.fetchBranchRatings).toHaveBeenCalledWith({
      branchId: "br_surat",
      limit: 50,
    });

    const text = host.textContent ?? "";
    expect(text).toContain("Average rating");
    expect(text).toContain("4.3"); // 4.33 rendered at one decimal
    expect(text).toContain("Ratings counted");
    expect(text).toContain("Star distribution");
    // 5-star count 2 of 3 → 67%, 3-star count 1 → 33%.
    expect(text).toContain("67%");
    expect(text).toContain("33%");
    expect(text).toContain("tasty");
    expect(text).toContain("(2)");
    expect(text).toContain("slow service");
  });

  it("exposes each score as \"N out of 5\" text and keeps comments as plain text", async () => {
    ratingsMocks.fetchBranchRatings.mockResolvedValue(ratingsFixture());

    await renderPage();
    await settle();

    const text = host.textContent ?? "";
    expect(text).toContain("5 out of 5");
    expect(text).toContain("4 out of 5");

    // A comment keeps its line breaks and is never parsed as HTML.
    const comment = Array.from(host.querySelectorAll("p")).find((node) =>
      (node.textContent ?? "").includes("Fries were cold"),
    );
    expect(comment).toBeDefined();
    expect(comment!.className).toContain("whitespace-pre-wrap");
    expect(comment!.textContent).toContain("Fries were cold\nbut the burger was great");
  });

  it("renders a comment containing markup as text, not HTML", async () => {
    const fixture = ratingsFixture();
    fixture.recent[0] = {
      ...fixture.recent[0],
      comment: '<img src=x onerror="alert(1)">bad',
    };
    ratingsMocks.fetchBranchRatings.mockResolvedValue(fixture);

    await renderPage();
    await settle();

    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain('<img src=x onerror="alert(1)">bad');
  });

  it("links each rating to the existing order-detail route", async () => {
    ratingsMocks.fetchBranchRatings.mockResolvedValue(ratingsFixture());

    await renderPage();
    await settle();

    const link = host.querySelector<HTMLAnchorElement>('a[href="/orders/BUR-1001"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toContain("BUR-1001");

    // A rating without a usable timestamp says so instead of inventing a date.
    expect(host.textContent).toContain("Date unavailable");
  });

  it("renders rating timestamps in IST even when the device clock is UTC", async () => {
    ratingsMocks.fetchBranchRatings.mockResolvedValue(ratingsFixture());
    const originalTz = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      await renderPage();
      await settle();

      // 12:00Z is 17:30 IST: a device-clock formatter would print 12:00.
      expect(host.textContent).toContain("19 Jul 2026, 17:30");
      expect(host.textContent).toContain("18 Jul 2026, 17:30");
      expect(host.textContent).not.toContain("12:00");
    } finally {
      process.env.TZ = originalTz;
    }
  });

  it("never renders a uid or customerId, even if the payload carries them", async () => {
    const leaking = ratingsFixture() as AdminRatingsResponse & Record<string, unknown>;
    leaking.uid = "customer-uid-123";
    leaking.customerId = "cust_987";
    leaking.recent[0] = {
      ...leaking.recent[0],
      uid: "customer-uid-123",
      customerId: "cust_987",
    } as AdminRatingsResponse["recent"][number];
    ratingsMocks.fetchBranchRatings.mockResolvedValue(leaking);

    await renderPage();
    await settle();

    const html = host.innerHTML;
    expect(html).not.toMatch(/\buid\b/i);
    expect(html).not.toContain("customer-uid-123");
    expect(html).not.toContain("cust_987");
    expect(html).not.toMatch(/customerId/i);
  });
});

describe("AdminRatingsPage — branch selection", () => {
  it("preselects the only branch the caller holds and fetches it", async () => {
    ratingsMocks.fetchBranchRatings.mockResolvedValue(ratingsFixture());

    await renderPage();
    await settle();

    expect(branchSelect().value).toBe("br_surat");
    expect(ratingsMocks.fetchBranchRatings).toHaveBeenCalledTimes(1);
  });

  it("refetches with the new branchId when the operator switches branch", async () => {
    session.user = { ...session.user, branchIds: ["br_surat", "br_ahmedabad"] };
    ratingsMocks.fetchBranchRatings.mockImplementation(async ({ branchId }: { branchId: string }) =>
      ratingsFixture({ branchId }),
    );

    await renderPage();
    await settle();

    // Two branches means no implicit choice — nothing is fetched yet.
    expect(ratingsMocks.fetchBranchRatings).not.toHaveBeenCalled();

    await changeBranch("br_surat");
    expect(ratingsMocks.fetchBranchRatings).toHaveBeenLastCalledWith({
      branchId: "br_surat",
      limit: 50,
    });

    await changeBranch("br_ahmedabad");
    expect(ratingsMocks.fetchBranchRatings).toHaveBeenLastCalledWith({
      branchId: "br_ahmedabad",
      limit: 50,
    });
    expect(ratingsMocks.fetchBranchRatings).toHaveBeenCalledTimes(2);
  });

  it("explains the missing branch without leaking the BRANCH_REQUIRED literal", async () => {
    session.user = { ...session.user, role: "brand_owner", branchIds: [] };

    await renderPage();
    await settle();

    expect(ratingsMocks.fetchBranchRatings).not.toHaveBeenCalled();
    expect(host.textContent).toContain(
      "A branch is required before this screen can read ratings.",
    );
    expect(host.textContent).not.toContain("BRANCH_REQUIRED");
    // The directory is available, so the selector is usable rather than empty.
    const hostedOptions = Array.from(branchSelect().options).map((option) => option.value);
    expect(hostedOptions).toContain("br_surat");
    expect(hostedOptions).toContain("br_ahmedabad");
    expect(branchSelect().disabled).toBe(false);
  });

  it("offers the branch directory to a brand account and fetches the chosen branch", async () => {
    session.user = { ...session.user, role: "brand_owner", branchIds: [] };
    ratingsMocks.fetchBranchRatings.mockResolvedValue(ratingsFixture({ branchId: "br_ahmedabad" }));

    await renderPage();
    await settle();
    await changeBranch("br_ahmedabad");

    expect(ratingsMocks.fetchBranchRatings).toHaveBeenCalledWith({
      branchId: "br_ahmedabad",
      limit: 50,
    });
  });

  it("builds option labels from known branch names, falling back to the id", () => {
    const options = ratingsBranchOptions(
      [{ id: "br_surat", name: "Burgonomics - Surat" }],
      ["br_surat", "br_unknown"],
      false,
    );

    expect(options).toEqual([
      { id: "br_surat", label: "Burgonomics - Surat" },
      { id: "br_unknown", label: "br_unknown" },
    ]);
  });
});

describe("AdminRatingsPage — empty and error states", () => {
  it("shows the honest empty state when the branch has no ratings", async () => {
    ratingsMocks.fetchBranchRatings.mockResolvedValue(emptyFixture);

    await renderPage();
    await settle();

    expect(host.textContent).toContain("No ratings for this branch yet");
    expect(host.textContent).not.toContain("Star distribution");
  });

  it("shows a safe error with a retry that refetches and recovers", async () => {
    ratingsMocks.fetchBranchRatings
      .mockRejectedValueOnce(new AdminRatingsError("RATINGS_UNAVAILABLE", 500))
      .mockResolvedValueOnce(ratingsFixture());

    await renderPage();
    await settle();

    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert!.textContent).toContain("Ratings are temporarily unavailable");

    const retry = Array.from(host.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Retry"),
    );
    expect(retry).toBeDefined();

    await act(async () => {
      retry!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();

    expect(ratingsMocks.fetchBranchRatings).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Average rating");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("marks the loading state with role=status", async () => {
    ratingsMocks.fetchBranchRatings.mockReturnValue(new Promise(() => {}));

    await renderPage();
    await settle();

    const status = host.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status!.textContent).toContain("Loading ratings");
  });
});

describe("AdminRatingsPage — accessibility", () => {
  beforeEach(() => {
    ratingsMocks.fetchBranchRatings.mockResolvedValue(ratingsFixture());
  });

  it("labels the branch selector and gives it a description", async () => {
    await renderPage();
    await settle();

    const select = branchSelect();
    expect(select.id).toBe("ratings-branch");
    const labels = labelsFor(select);
    expect(labels).toHaveLength(1);
    expect(resolveAccessibleName(select, host)).toBe("Branch");
    expect(select.getAttribute("aria-describedby")).toBe("ratings-branch-hint");
    expect(host.querySelector("#ratings-branch-hint")).not.toBeNull();
  });

  it("exposes the distribution and recent ratings as lists", async () => {
    await renderPage();
    await settle();

    expect(host.querySelector('ul[aria-label="Star distribution"]')).not.toBeNull();
    expect(host.querySelector('ul[aria-label="Most mentioned tags"]')).not.toBeNull();
    expect(host.querySelector('ul[aria-label="Recent ratings"]')).not.toBeNull();
  });

  it("keeps the branch selector keyboard reachable", async () => {
    await renderPage();
    await settle();

    const select = branchSelect();
    await act(async () => select.focus());
    expect(document.activeElement).toBe(select);
    expect(select.tabIndex).toBeGreaterThanOrEqual(0);
  });

  it("keeps the retry control keyboard reachable in the error state", async () => {
    ratingsMocks.fetchBranchRatings.mockReset();
    ratingsMocks.fetchBranchRatings.mockRejectedValue(
      new AdminRatingsError("RATINGS_UNAVAILABLE", 500),
    );

    await renderPage();
    await settle();

    const retry = Array.from(host.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Retry"),
    );
    expect(retry).toBeDefined();
    await act(async () => retry!.focus());
    expect(document.activeElement).toBe(retry);
    expect(host.querySelector('[role="alert"]')!.contains(retry!)).toBe(true);
  });

  it("moves focus into the failure alert and to the report heading after a successful retry", async () => {
    ratingsMocks.fetchBranchRatings.mockReset();
    ratingsMocks.fetchBranchRatings
      .mockRejectedValueOnce(new AdminRatingsError("RATINGS_UNAVAILABLE", 500))
      .mockResolvedValueOnce(ratingsFixture());

    await renderPage();
    await settle();

    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert!.contains(document.activeElement)).toBe(true);

    const retry = Array.from(host.querySelectorAll("button")).find((button) =>
      (button.textContent ?? "").includes("Retry"),
    );
    expect(retry).toBeDefined();
    await act(async () => {
      retry!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    const reportHeading = host.querySelector("#ratings-report-heading");
    expect(reportHeading).not.toBeNull();
    expect(document.activeElement).toBe(reportHeading);
  });
});
