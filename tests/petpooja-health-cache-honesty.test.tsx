// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W5-R3-F8 — the Petpooja cache card labelled `cacheMetrics.sizeFormatted`
 * ("N keys", the same number as the next card) as "Memory Size", showed a
 * hardcoded 100%-filled utilisation bar, and printed a hardcoded
 * "Standby — Local Invalidation Ready" status. The gateway reports a key count
 * only (`httpGateway.ts`: sizeBytes 0, hitRate 0), so size, utilisation and hit
 * rate are NOT measured — and there is no Redis layer in this stack.
 */

vi.mock("@/core/integrations/petpooja", () => ({
  petpoojaGateway: {
    getHealth: async () => ({
      circuitBreakers: [],
      services: [],
      cacheMetrics: {
        sizeBytes: 0,
        sizeFormatted: "7 keys",
        keyCount: 7,
        hitRate: 0,
        status: "Active",
      },
    }),
    flushCache: async () => ({ message: "Local cache flushed." }),
    tripBreaker: async () => undefined,
    resetBreaker: async () => undefined,
  },
}));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

import { PetpoojaHealthPage } from "../src/admin/pages/petpooja/PetpoojaHealthPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

async function renderPage(): Promise<string> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<PetpoojaHealthPage />);
  });
  await act(async () => undefined);
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("Petpooja health cache metrics", () => {
  it("shows the measured key count and never calls it memory size", async () => {
    const text = await renderPage();
    expect(text).toContain("Cached keys");
    expect(text).toMatch(/Cached keys\s*7/);
    expect(text).not.toContain("Memory Size");
    expect(text).not.toContain("Active Key Pairs");
  });

  it("marks byte size and hit rate as not measured", async () => {
    const text = await renderPage();
    expect(text).toContain("Cache size (bytes)");
    expect(text).toContain("The gateway reports a key count, not bytes");
    expect(text).toContain("Hit rate");
    expect(text).toMatch(/Hit rate\s*Not measured/);
  });

  it("drops the hardcoded pipeline status and the 100%-filled bar", async () => {
    const text = await renderPage();
    expect(text).not.toContain("Standby — Local Invalidation Ready");
    expect(text).not.toContain("Ingestion Pipeline");
    expect(container.innerHTML).not.toMatch(/width:\s*100%/);
  });

  it("states that no cache layer is deployed, matching SystemCacheTab", async () => {
    const text = await renderPage();
    expect(text).toContain("No cache layer (Redis or otherwise) is deployed for this backend.");
  });

  it("names the two probes the gateway really reports, not cluster nodes (W6-R3-F12)", async () => {
    const text = await renderPage();
    expect(text).toContain("Gateway & Outbox Status");
    expect(text).toContain("Petpooja bridge reachability and order-push outbox depth");
    // The card never reported database/queue/API-gateway node handshakes.
    expect(text).not.toContain("Cluster Endpoint Handshakes");
    expect(text).not.toContain("database, queue, and API gateway nodes");
  });
});

describe("Petpooja health source guard", () => {
  it("has no literal 100% bar width left in the component", () => {
    const source = readFileSync(
      "src/admin/pages/petpooja/PetpoojaHealthPage.tsx",
      "utf8",
    );
    expect(source).not.toContain('width: "100%"');
    expect(source).not.toContain("Memory Size");
  });

  /**
   * W8-R3-F9 — an empty breaker tbody left a bare table with no explanation,
   * and the header cells had no scope, so a screen reader could not associate
   * them with their cells.
   */
  it("explains an empty breaker table and scopes every header", async () => {
    const text = await renderPage();
    expect(text).toContain("No circuit breakers have been created yet");
    const headers = [...container.querySelectorAll("thead th")];
    expect(headers.length).toBeGreaterThan(0);
    for (const header of headers) {
      expect(header.getAttribute("scope")).toBe("col");
    }
  });
});
