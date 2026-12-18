/**
 * W10-R5-F1 — staff_notes list reads must carry the branch predicate.
 *
 * firestore.rules admits a branch_owner only through the owner-only
 * `ownsBranchAsOwner(resource.data.branchId)` helper (not staff-inclusive
 * `ownsBranch`) and a regional_manager only through
 * `regionalOrderRead(resource.data.branchId)`. Rules are not filters, so the
 * unfiltered `getDocs(collection(...))` this hook used to issue was DENIED for
 * both roles: the thread lost its internal notes.
 *
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const fake = vi.hoisted(() => ({
  user: { id: "u1", role: "branch_owner", branchIds: ["b1"] } as {
    id: string;
    role: string;
    branchIds: string[];
  },
  scope: { global: false, branchIds: ["b1"] as string[] },
  queryCalls: [] as Array<{ base: any; constraints: any[] }>,
  getDocsInputs: [] as any[],
}));

vi.mock("@/config/firebase", () => ({ db: { __mockDb: true } }));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: Object.assign(() => ({ user: fake.user }), {
    getState: () => {
      const role = fake.user.role;
      return {
        user: {
          ...fake.user,
          role,
          branchIds: role === "branch_owner" ? fake.scope.branchIds : [],
        },
      };
    },
  }),
}));
vi.mock("@/utils/liveRegistryScope", () => ({
  readOrderReadScope: async () => fake.scope,
}));
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ kind: "collection", segments }),
  doc: (_db: unknown, ...segments: string[]) => ({ kind: "doc", segments }),
  where: (field: string, op: string, value: unknown) => ({ kind: "where", field, op, value }),
  query: (base: any, ...constraints: any[]) => {
    fake.queryCalls.push({ base, constraints });
    return { kind: "query", base, constraints };
  },
  getDocs: async (input: any) => {
    fake.getDocsInputs.push(input);
    return { docs: [] as Array<{ id: string; data: () => Record<string, unknown> }> };
  },
  getDoc: async (ref: any) => {
    if (ref?.segments?.[0] === "support_tickets") {
      return {
        id: ref.segments[1],
        exists: () => true,
        data: () => ({ status: "open", timeline: [] }),
      };
    }
    return { exists: () => false, data: () => undefined };
  },
  Timestamp: { now: () => ({}), fromMillis: () => ({}) },
}));

import { useTicket } from "./useTicket";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

function Harness() {
  useTicket("tkt_1");
  return null;
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
  });
}

beforeEach(() => {
  fake.user = { id: "u1", role: "branch_owner", branchIds: ["b1"] };
  fake.scope = { global: false, branchIds: ["b1"] };
  fake.queryCalls = [];
  fake.getDocsInputs = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.clearAllMocks();
});

async function renderHook() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    );
  });
  await settle();
  await settle();
}

describe("useTicket staff_notes scope", () => {
  it("constrains a branch_owner read to its own branches", async () => {
    await renderHook();

    const notesQuery = fake.queryCalls.find(
      (call) => call.base?.segments?.[0] === "support_tickets" && call.base?.segments?.[2] === "staff_notes",
    );
    expect(notesQuery).toBeTruthy();
    expect(notesQuery!.constraints).toHaveLength(1);
    expect(notesQuery!.constraints[0]).toMatchObject({
      field: "branchId",
      op: "in",
      value: ["b1"],
    });
    expect(fake.getDocsInputs.length).toBe(1);
  });

  it("chunks the predicate past the Firestore `in` cap", async () => {
    const branches = Array.from({ length: 12 }, (_, i) => `b${i + 1}`);
    fake.user = { id: "u1", role: "branch_owner", branchIds: branches };
    fake.scope = { global: false, branchIds: branches };
    await renderHook();

    const notesQueries = fake.queryCalls.filter(
      (call) => call.base?.segments?.[0] === "support_tickets" && call.base?.segments?.[2] === "staff_notes",
    );
    expect(notesQueries).toHaveLength(2);
    expect(notesQueries[0].constraints[0].value).toHaveLength(10);
    expect(notesQueries[1].constraints[0].value).toHaveLength(2);
  });

  it("keeps the brand-wide read unfiltered", async () => {
    fake.user = { id: "u1", role: "brand_owner", branchIds: [] };
    fake.scope = { global: true, branchIds: [] };
    await renderHook();

    const notesConstrained = fake.queryCalls.filter(
      (call) => call.base?.segments?.[0] === "support_tickets" && call.base?.segments?.[2] === "staff_notes",
    );
    expect(notesConstrained).toHaveLength(0);
    expect(
      fake.getDocsInputs.some(
        (input) => input?.kind === "collection" && input.segments?.[2] === "staff_notes",
      ),
    ).toBe(true);
  });

  it("issues no staff_notes query for a role with no readable arm", async () => {
    fake.user = { id: "u1", role: "branch_staff", branchIds: ["b1"] };
    fake.scope = { global: false, branchIds: ["b1"] };
    await renderHook();

    expect(
      fake.getDocsInputs.some((input) => input?.kind === "collection" && input.segments?.[2] === "staff_notes"),
    ).toBe(false);
    expect(
      fake.getDocsInputs.some((input) => input?.kind === "query" && input.base?.segments?.[2] === "staff_notes"),
    ).toBe(false);
  });
});
