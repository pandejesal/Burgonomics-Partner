/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HashRouter, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W9-R3-F2 — Systems → Audits & Events must read the REAL `admin_audit_logs`
 * ledger. It used to render the console log tab, which said "no audit endpoint
 * is wired" while the Developer Audit page read the same collection live.
 */
vi.mock("@/core/config/firebase", () => ({ db: {} }));

const state = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; data: Record<string, unknown> }>,
  fails: false,
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ __col: name })),
  query: vi.fn((ref: any) => ({ __col: ref?.__col })),
  orderBy: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(async () => {
    if (state.fails) throw new Error("permission-denied");
    return {
      size: state.rows.length,
      empty: state.rows.length === 0,
      forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) =>
        state.rows.forEach((row) => cb({ id: row.id, data: () => row.data })),
    };
  }),
}));

import { SystemAuditTab } from "./SystemAuditTab";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  state.rows = [];
  state.fails = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SystemAuditTab />
      </MemoryRouter>,
    );
  });
  // let the bounded read resolve
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("SystemAuditTab reads admin_audit_logs", () => {
  it("renders the server ledger rows newest-first table", async () => {
    state.rows = [
      {
        id: "aud_1",
        data: {
          actorEmail: "owner@burgonomics.com",
          action: "refund_issued",
          targetType: "payment",
          targetId: "pay_1",
          createdAt: 1_700_000_000_000,
        },
      },
    ];
    await render();

    expect(host.textContent).toContain("AUDIT LEDGER ROWS");
    expect(host.textContent).toContain("admin_audit_logs");
    expect(host.textContent).toContain("owner@burgonomics.com");
    expect(host.textContent).toContain("refund_issued");
    expect(host.textContent).toContain("payment:pay_1");
    expect(host.textContent).toContain("1 row");
  });

  it("states an empty-but-readable ledger instead of an error", async () => {
    await render();

    expect(host.textContent).toContain("readable and currently empty");
    expect(host.textContent).not.toMatch(/unreadable for this session/i);
  });

  it("reports a denied read as unreadable — never as an empty audit trail", async () => {
    state.fails = true;
    await render();

    expect(host.textContent).toContain("Audit ledger unreadable for this session");
    expect(host.textContent).toContain("brand owner and developer roles only");
    expect(host.textContent).not.toContain("currently empty");
  });

  it("links Developer Audit through the router so native HashRouter stays inside the app", async () => {
    await act(async () => {
      root.render(
        <HashRouter>
          <SystemAuditTab />
        </HashRouter>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    const link = host.querySelector("a");
    expect(link?.getAttribute("href")).toBe("#/admin/developer");
  });
});
