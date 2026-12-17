/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listener = vi.hoisted(() => ({
  onUpdate: null as null | ((rows: any[]) => void),
  onError: null as null | ((err: Error) => void),
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("@/admin/hooks/useAdmin", () => ({
  useAdmin: () => ({ role: "brand_owner" }),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("@/admin/services/adminPaymentsService", () => ({
  adminPaymentsService: {
    listenLiveDiscrepancies: (onUpdate: (rows: any[]) => void, onError: (err: Error) => void) => {
      listener.onUpdate = onUpdate;
      listener.onError = onError;
      return () => undefined;
    },
  },
}));
vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: {
    checkApiHealth: vi.fn(async () => ({ ok: true, latencyMs: 42 })),
  },
}));

import {
  AdminPaymentHealthPage,
  resolveRetryQueueAction,
} from "./AdminPaymentHealthPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

async function renderPage() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminPaymentHealthPage />
      </MemoryRouter>,
    );
  });
}

beforeEach(() => {
  listener.onUpdate = null;
  listener.onError = null;
  vi.clearAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("AdminPaymentHealthPage retry queue state", () => {
  it("shows Unavailable, not 0 items, when the live listener fails", async () => {
    await renderPage();

    await act(async () => {
      listener.onError?.(new Error("permission-denied"));
    });

    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("UNRESOLVED PAYMENT DISCREPANCIES");
    expect(text).toContain("Unavailable");
    expect(text).toContain("count unknown, not zero");
    expect(text).not.toContain("0 items");
  });

  it("shows a real 0 items only after a snapshot arrives", async () => {
    await renderPage();

    // Before any snapshot: not measured.
    expect(container.textContent).toContain("Waiting for the first live discrepancy snapshot");

    await act(async () => {
      listener.onUpdate?.([]);
    });

    expect(container.textContent).toContain("0 items");
  });

  it("blocks the 'queue already empty' success toast once the listener has failed", async () => {
    await renderPage();

    await act(async () => {
      listener.onUpdate?.([{ status: "needs_review" }]);
    });
    await act(async () => {
      listener.onError?.(new Error("listener dropped"));
    });

    const clearButton = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Re-check unresolved queue"),
    );
    expect(clearButton).toBeDefined();

    await act(async () => {
      clearButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith(
      "Discrepancy queue not measured — nothing to claim.",
      expect.objectContaining({
        description: expect.stringContaining("unknown, not zero"),
      }),
    );
  });
});

describe("resolveRetryQueueAction", () => {
  it("never answers 'empty' before a snapshot has arrived", () => {
    expect(resolveRetryQueueAction({ canModify: true, state: "loading", count: 0 })).toBe(
      "not-measured",
    );
    expect(resolveRetryQueueAction({ canModify: true, state: "error", count: 0 })).toBe(
      "not-measured",
    );
  });

  it("reports empty/remaining only from a ready snapshot, and denies unprivileged roles", () => {
    expect(resolveRetryQueueAction({ canModify: true, state: "ready", count: 0 })).toBe("empty");
    expect(resolveRetryQueueAction({ canModify: true, state: "ready", count: 2 })).toBe(
      "remaining",
    );
    expect(resolveRetryQueueAction({ canModify: false, state: "ready", count: 0 })).toBe(
      "denied",
    );
  });
});
