/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  user: {
    id: "unit-operator",
    role: "regional_manager",
    branchIds: ["br_surat", "br_ahmedabad"],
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

import { AdminRatingsPage } from "./AdminRatingsPage";
import type { AdminRatingsResponse } from "../services/adminRatingsService";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function fixture(branchId = "br_surat"): AdminRatingsResponse {
  return {
    ok: true,
    branchId,
    summary: {
      count: 3,
      averageStars: 4,
      distribution: { "1": 0, "2": 0, "3": 0, "4": 1, "5": 2 },
      topTags: [
        { tag: "tasty", count: 2 },
        { tag: "tasty", count: 1 },
        { tag: "slow service", count: 1 },
      ],
    },
    recent: [
      { orderId: "BUR-1001", stars: 5, tags: ["tasty", " tasty "], comment: "First copy", createdAt: null },
      { orderId: "BUR-1001", stars: 5, tags: ["tasty"], comment: "DUPLICATE COPY", createdAt: null },
      { orderId: "BUR-1002", stars: 4, tags: [], createdAt: null },
    ],
  };
}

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
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function branchSelect(): HTMLSelectElement {
  return host.querySelector<HTMLSelectElement>("#ratings-branch")!;
}

beforeEach(() => {
  session.user = { id: "unit-operator", role: "regional_manager", branchIds: ["br_surat", "br_ahmedabad"] };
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

describe("AdminRatingsPage — stale branch (filter edge)", () => {
  it("clears a branch the account no longer holds and auto-selects the sole replacement", async () => {
    ratingsMocks.fetchBranchRatings.mockImplementation(
      async ({ branchId }: { branchId: string }) => fixture(branchId),
    );
    await renderPage();
    await settle();

    const select = branchSelect();
    await act(async () => {
      select.value = "br_surat";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(host.textContent).toContain("Ratings report for br_surat");

    // Surat is revoked; Ahmedabad is now the only reachable branch.
    session.user = { ...session.user, branchIds: ["br_ahmedabad"] };
    await renderPage();
    await settle();
    await settle();

    expect(branchSelect().value).toBe("br_ahmedabad");
    expect(host.textContent).toContain("Ratings report for br_ahmedabad");
    expect(host.textContent).not.toContain("Ratings report for br_surat");
    expect(ratingsMocks.fetchBranchRatings).toHaveBeenLastCalledWith({
      branchId: "br_ahmedabad",
      limit: 50,
    });
  });
});

describe("AdminRatingsPage — duplicate rows and tags", () => {
  it("renders each order, tag chip and top-tag once (merged counts)", async () => {
    ratingsMocks.fetchBranchRatings.mockResolvedValue(fixture());
    await renderPage();
    await settle();

    const select = branchSelect();
    await act(async () => {
      select.value = "br_surat";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();

    expect(host.textContent).not.toContain("DUPLICATE COPY");
    expect(host.querySelectorAll('a[href="/orders/BUR-1001"]')).toHaveLength(1);

    const orderTags = host.querySelector('ul[aria-label="Tags for order BUR-1001"]');
    expect(orderTags).not.toBeNull();
    expect(orderTags!.querySelectorAll("li")).toHaveLength(1);

    const topChips = Array.from(
      host.querySelector('ul[aria-label="Most mentioned tags"]')!.querySelectorAll("li"),
    ).map((li) => li.textContent);
    expect(topChips.filter((t) => t?.includes("tasty"))).toHaveLength(1);
    expect(topChips.some((t) => t?.includes("tasty") && t?.includes("(3)"))).toBe(true);
  });
});
