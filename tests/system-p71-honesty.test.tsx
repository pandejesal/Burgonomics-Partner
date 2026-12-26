/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkApiHealth: vi.fn(),
  systemHealthState: {
    data: undefined as any,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  },
}));

vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: {
    checkApiHealth: mocks.checkApiHealth,
  },
}));

vi.mock("@/admin/dashboard/hooks/useDashboardData", () => ({
  useSystemHealth: () => mocks.systemHealthState,
}));

vi.mock("@/core/integrations/petpooja", () => ({
  petpoojaGateway: {
    getQueues: vi.fn(async () => ({
      status: "standby",
      activeJobsCount: 0,
      waitingJobsCount: 0,
      failedJobsCount: 0,
      delayedJobsCount: 0,
      completedJobsCount: 0,
      jobs: [],
    })),
  },
}));

import { SystemDashboardTab } from "../src/admin/pages/system/SystemDashboardTab";
import { SystemHealth } from "../src/admin/dashboard/components/widgets/SystemHealth";
import { SystemSettingsTab } from "../src/admin/pages/system/SystemSettingsTab";
import { SystemMetricsTab } from "../src/admin/pages/system/SystemMetricsTab";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.checkApiHealth.mockReset();
  mocks.systemHealthState = {
    data: undefined,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("P-71 SystemDashboardTab renders real /health probe or honest not available", () => {
  it("labels CPU, RAM, Sessions, and Firestore as not available and limits /health to API liveness", async () => {
    mocks.checkApiHealth.mockResolvedValue({ ok: true, latencyMs: 85.2 });

    await act(async () => {
      root.render(<SystemDashboardTab />);
    });
    await flushMicrotasks();

    const text = host.textContent ?? "";
    expect(text).toContain("Not available — no host CPU telemetry");
    expect(text).toContain("Not available — no host memory telemetry");
    expect(text).toContain("Not available — no session telemetry");
    expect(text).toContain("85ms");
    expect(text).toContain("Firestore (no probe wired)");
    expect(text).toContain("Database health telemetry is not available");
    expect(text).not.toContain("Firestore reads succeed across the app");
    expect(text).toContain("Functions API Liveness");
    expect(text).toContain("GET /health only");
    expect(text).toContain("Auth, Firestore, and FCM are not probed by this check");
    expect(text).not.toContain("Firebase Service Suite");
    expect(text).toContain("API reachable");
    expect(text).not.toContain("API probe active");
  });

  it("clears latency and shows API unreachable when the probe fails", async () => {
    mocks.checkApiHealth
      .mockResolvedValueOnce({ ok: true, latencyMs: 64 })
      .mockRejectedValueOnce(new Error("network down"));

    await act(async () => {
      root.render(<SystemDashboardTab />);
    });
    await flushMicrotasks();
    expect(host.textContent).toContain("64ms");
    expect(host.textContent).toContain("API reachable");

    const forcePoll = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Force Poll"),
    );
    expect(forcePoll).toBeTruthy();
    await act(async () => {
      forcePoll!.click();
    });
    await flushMicrotasks();

    const text = host.textContent ?? "";
    expect(text).not.toContain("64ms");
    expect(text).toContain("No successful probe yet");
    expect(text).toContain("API unreachable");
    expect(text).not.toContain("API reachable");
    expect(text).not.toContain("API probe active");
  });
});

describe("P-71 SystemHealth error and partial-probe honesty", () => {
  it("renders the failure alert when isError is true and health is undefined (not STANDBY)", async () => {
    mocks.systemHealthState = {
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: vi.fn(),
    };

    await act(async () => {
      root.render(<SystemHealth />);
    });

    const text = host.textContent ?? "";
    expect(text).toContain("Health check failed — no telemetry available.");
    expect(text).not.toContain("STANDBY");
    expect(text).not.toContain("Live server metrics are not connected");
  });

  it("reports API UP (not full-stack HEALTHY) when only the API liveness probe answered", async () => {
    mocks.systemHealthState = {
      data: {
        status: "ok",
        info: {
          api: { status: "up", latency: 42 },
        },
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };

    await act(async () => {
      root.render(<SystemHealth />);
    });

    const text = host.textContent ?? "";
    expect(text).toContain("API UP");
    expect(text).not.toContain("HEALTHY");
    expect(text).toContain("Latency not available");
    expect(text).toContain("Not available");
    expect(text).toContain("UP 42ms");
  });

  it("reports API DOWN when the API probe failed", async () => {
    mocks.systemHealthState = {
      data: {
        status: "error",
        info: {
          api: { status: "down", message: "down" },
        },
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };

    await act(async () => {
      root.render(<SystemHealth />);
    });

    expect(host.textContent).toContain("API DOWN");
    expect(host.textContent).not.toContain("HEALTHY");
  });
});

describe("P-71 SystemSettingsTab and SystemMetricsTab honesty", () => {
  it("SystemSettingsTab renders read-only unavailable rows with no fake editable form or save button", () => {
    const html = renderToStaticMarkup(React.createElement(SystemSettingsTab));
    expect(html).toContain("Settings persistence is not available");
    expect(html).toContain("Not available");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Save For This View Only");
  });

  it("SystemMetricsTab labels the KOT outbox as browser-local, not a server queue", async () => {
    mocks.checkApiHealth.mockResolvedValue({ ok: true, latencyMs: 12 });

    await act(async () => {
      root.render(<SystemMetricsTab />);
    });
    await flushMicrotasks();

    const queueButton = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Integration Queue"),
    );
    expect(queueButton).toBeTruthy();
    await act(async () => {
      queueButton!.click();
    });
    await flushMicrotasks();

    const text = host.textContent ?? "";
    expect(text).toContain("KOT Push Outbox");
    expect(text).toContain("Measured — browser-local outbox (not a server queue)");
  });
});
