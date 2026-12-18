// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W8-R3-F1 — `GlobalAlerts` read `healthData.details` only, but
 * `useSystemHealth` reports the measured API probe under `info` (mapApiProbe →
 * `{ status, info: { api } }`). The API-down branch therefore never rendered.
 * Both maps are iterated now.
 */
const health = vi.hoisted(() => ({
  current: null as any,
}));

vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useSystemHealth: () => ({ data: health.current }),
}));

import { GlobalAlerts } from "../src/admin/dashboard/components/widgets/GlobalAlerts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

async function renderAlerts(): Promise<string> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<GlobalAlerts />);
  });
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

beforeEach(() => {
  health.current = null;
  vi.clearAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("GlobalAlerts reads the measured API probe", () => {
  it("renders a critical alert when info.api reports down", async () => {
    health.current = {
      status: "error",
      info: { api: { status: "down", latency: 1200, message: "network down" } },
    };
    const text = await renderAlerts();
    expect(text).toContain("Downstream System Offline: API");
    expect(text).toContain("network down");
  });

  it("still renders a details-only down entry (both maps are read)", async () => {
    health.current = {
      status: "error",
      details: { firestore: { status: "down", message: "permission denied" } },
    };
    const text = await renderAlerts();
    expect(text).toContain("Downstream System Offline: FIRESTORE");
    expect(text).toContain("permission denied");
  });

  it("renders nothing when the probe is up", async () => {
    health.current = {
      status: "ok",
      info: { api: { status: "up", latency: 12 } },
    };
    const text = await renderAlerts();
    expect(text).toBe("");
    expect(container.innerHTML).toBe("");
  });
});
