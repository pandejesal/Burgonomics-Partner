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
  AdminDeveloperPage,
  formatAuditTimestamp,
  mapAuditLogDoc,
} from "./AdminDeveloperPage";

const snapOf = (rows: Array<{ id: string; data: Record<string, unknown> }>) => ({
  forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) =>
    rows.forEach((r) => cb({ id: r.id, data: () => r.data })),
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

describe("defect 1 — corrupt Firestore rows must not crash or lie", () => {
  it("coerces only scalar text, falls back, and never emits [object Object]", () => {
    const row = mapAuditLogDoc("a1", {
      actorEmail: { nested: true },
      actorUid: "uid-9",
      action: { bad: true },
      targetType: ["refund"],
      targetId: null,
      createdAt: { weird: true },
    });
    expect(row.adminEmail).toBe("uid-9");
    expect(row.action).toBe("UNKNOWN");
    expect(row.resource).toBe("—:—");
    expect(row.createdAt).toBe("—");
    expect(mapAuditLogDoc("a2", null).adminEmail).toBe("server");
    expect(mapAuditLogDoc("a3", { actorEmail: 0 }).adminEmail).toBe("0");
  });

  it("formats every timestamp shape honestly in UTC; epoch 0 is valid", () => {
    expect(formatAuditTimestamp(0)).toBe("1970-01-01 00:00:00 UTC");
    expect(formatAuditTimestamp({ seconds: 0, nanoseconds: 0 })).toBe(
      "1970-01-01 00:00:00 UTC",
    );
    expect(formatAuditTimestamp({ toMillis: () => 1700000000000 })).toBe(
      "2023-11-14 22:13:20 UTC",
    );
    expect(formatAuditTimestamp("2026-01-02T03:04:05.000Z")).toBe(
      "2026-01-02 03:04:05 UTC",
    );
    expect(formatAuditTimestamp("not-a-date")).toBe("—");
    expect(formatAuditTimestamp(undefined)).toBe("—");
    expect(formatAuditTimestamp({ toMillis: () => { throw new Error("x"); } })).toBe("—");
  });

  it("renders a corrupt live row instead of white-screening the page", async () => {
    mocks.getDocs.mockResolvedValue(
      snapOf([
        {
          id: "bad1",
          data: {
            actorEmail: { evil: true },
            actorUid: "uid-corrupt",
            action: "refund_processed",
            createdAt: { nope: true },
          },
        },
      ]),
    );
    await renderPage();
    expect(container.textContent).toContain("uid-corrupt");
    expect(container.textContent).not.toContain("[object Object]");
    expect(container.textContent).not.toContain("evil");
  });
});

describe("defect 2 — loading / failed reads must not offer a fake-empty log", () => {
  it("shows the aria-busy loading skeleton (no CSV export) while pending", async () => {
    mocks.getDocs.mockReturnValue(new Promise(() => {}));
    await renderPage();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(container.textContent).not.toContain("CSV Export");
  });

  it("announces failure via role=alert and suppresses table + CSV export", async () => {
    mocks.getDocs.mockRejectedValue(new Error("permission-denied"));
    await renderPage();
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("could not be read");
    expect(container.textContent).not.toContain("CSV Export");
    expect(container.textContent).not.toContain("Filter security audit trail");
  });
});
