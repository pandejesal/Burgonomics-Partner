/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listener = vi.hoisted(() => ({
  onUpdate: null as null | ((rows: any[]) => void),
  onError: null as null | ((err: Error) => void),
  onCoverage: null as null | ((coverage: { limit: number; capped: boolean }) => void),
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
  DISCREPANCY_PAGE_LIMIT: 100,
  adminPaymentsService: {
    listenLiveDiscrepancies: (
      onUpdate: (rows: any[]) => void,
      onError: (err: Error) => void,
      _limit?: number,
      onCoverage?: (coverage: { limit: number; capped: boolean }) => void,
    ) => {
      listener.onUpdate = onUpdate;
      listener.onError = onError;
      listener.onCoverage = onCoverage ?? null;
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
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";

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
  listener.onCoverage = null;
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

describe("W6-R3-F3: a capped discrepancy page is never rendered as the total", () => {
  function rows(count: number) {
    return Array.from({ length: count }, (_, i) => ({
      id: `dis_${i}`,
      status: "needs_review",
    }));
  }

  async function snapshot(count: number) {
    await act(async () => {
      listener.onUpdate?.(rows(count));
      listener.onCoverage?.({ limit: 100, capped: count >= 100 });
    });
    return (container.textContent ?? "").replace(/\s+/g, " ");
  }

  it("renders an exact 0 items for an empty page", async () => {
    await renderPage();
    const text = await snapshot(0);
    expect(text).toContain("0 items");
    expect(text).not.toContain("capped page");
  });

  it("renders an exact 99 items when the page is not full", async () => {
    await renderPage();
    const text = await snapshot(99);
    expect(text).toContain("99 items");
    expect(text).not.toContain("99+");
    expect(text).not.toContain("capped page");
  });

  it("renders 100+ items (capped page of 100) when the snapshot hits the limit", async () => {
    await renderPage();
    const text = await snapshot(100);
    expect(text).toContain("100+ items (capped page of 100)");
    expect(text).not.toContain("100 items");
    expect(text).toContain("older unresolved rows may exist");
  });
});

describe("W6-R3-F11: unmeasured security config is not badged CONFIGURED", () => {
  it("labels webhook signature and TLS state as not probed, with no CONFIGURED badge", async () => {
    await renderPage();
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).not.toContain("CONFIGURED");
    expect(text).not.toContain("TLS 1.3");
    expect(
      (text.match(/Not probed from this console/g) ?? []).length,
    ).toBeGreaterThanOrEqual(2);
    expect(text).toContain("Webhook Signature Verification");
    expect(text).toContain("SSL / TLS Configuration");
  });
});

describe("W11-R3-F2: a failed probe leaves no current latency reading", () => {
  const probeButton = () =>
    [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Run Probe Check"),
    )!;

  async function clickProbe() {
    await act(async () => {
      probeButton().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  it("clears the stale ping and adds no history point when the probe rejects", async () => {
    await renderPage();
    await clickProbe();
    expect(container.textContent).toContain("Last measured: 42ms");

    vi.mocked(partnerFunctionsApi.checkApiHealth).mockRejectedValueOnce(
      new Error("proxy down"),
    );
    await clickProbe();

    const text = container.textContent ?? "";
    expect(text).not.toContain("Last measured");
    expect(text).toContain("Unavailable — API unreachable");
  });

  it("clears the stale ping when the API answers but reports unhealthy", async () => {
    await renderPage();
    await clickProbe();
    expect(container.textContent).toContain("Last measured: 42ms");

    vi.mocked(partnerFunctionsApi.checkApiHealth).mockResolvedValueOnce({
      ok: false,
      latencyMs: 12,
    });
    await clickProbe();

    const text = container.textContent ?? "";
    expect(text).not.toContain("Last measured");
    expect(text).toContain("Unavailable — API answered unhealthy");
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
