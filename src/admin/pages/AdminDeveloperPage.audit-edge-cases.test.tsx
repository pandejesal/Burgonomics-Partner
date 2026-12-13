// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({ getDocs: vi.fn() }));

vi.mock("@/core/config/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: mocks.getDocs,
}));

import {
  AUDIT_ROW_LIMIT,
  AdminDeveloperPage,
  capAuditRows,
  formatAuditTimestamp,
} from "./AdminDeveloperPage";

const snapOf = (n: number) => ({
  forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) =>
    Array.from({ length: n }, (_, i) => i).forEach((i) =>
      cb({
        id: `row-${i}`,
        data: () => ({ actorEmail: "admin@x.in", action: "refund_processed", createdAt: 1700000000000 }),
      }),
    ),
});

let container: HTMLDivElement;
let root: Root;

async function renderPage() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminDeveloperPage />
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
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

describe("numeric-string epoch timestamps", () => {
  it("formats millisecond and second epochs serialized as strings", () => {
    expect(formatAuditTimestamp("1700000000000")).toBe("2023-11-14 22:13:20 UTC");
    expect(formatAuditTimestamp("1700000000")).toBe("2023-11-14 22:13:20 UTC");
    expect(formatAuditTimestamp(" 1700000000000 ")).toBe("2023-11-14 22:13:20 UTC");
    expect(formatAuditTimestamp("0")).toBe("1970-01-01 00:00:00 UTC");
  });
});

describe("audit row cap / truncation disclosure", () => {
  it("caps at the limit and reports truncation only past it", () => {
    const many = Array.from({ length: AUDIT_ROW_LIMIT + 1 }, (_, i) => i);
    const capped = capAuditRows(many);
    expect(capped.rows).toHaveLength(AUDIT_ROW_LIMIT);
    expect(capped.truncated).toBe(true);
    expect(capAuditRows(many.slice(0, AUDIT_ROW_LIMIT)).truncated).toBe(false);
    expect(capAuditRows([])).toEqual({ rows: [], truncated: false });
  });

  it("announces truncation when the server returns more than the cap", async () => {
    mocks.getDocs.mockResolvedValue(snapOf(AUDIT_ROW_LIMIT + 1));
    await renderPage();
    const notice = container.querySelector('[role="status"]');
    expect(notice?.textContent).toContain("most recent rows");
    expect(container.textContent).toContain("more exist");
  });

  it("shows no truncation notice at exactly the cap", async () => {
    mocks.getDocs.mockResolvedValue(snapOf(AUDIT_ROW_LIMIT));
    await renderPage();
    expect(container.textContent).not.toContain("most recent rows");
    expect(container.textContent).not.toContain("more exist");
  });
});
