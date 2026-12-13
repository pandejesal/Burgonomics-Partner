/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  failDashboardRender: false,
  dashboardRenderCount: 0,
}));

vi.mock("./system/SystemDashboardTab", () => ({
  SystemDashboardTab: () => {
    state.dashboardRenderCount += 1;
    if (state.failDashboardRender) {
      throw new Error("secret deployment path /srv/app/chunk-internal.js");
    }
    return <div>Dashboard ok</div>;
  },
}));

vi.mock("./system/SystemSettingsTab", () => ({
  SystemSettingsTab: () => <div>Settings ok</div>,
}));

import { AdminSystemPage } from "./AdminSystemPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  state.failDashboardRender = false;
  state.dashboardRenderCount = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function render(element: React.ReactElement) {
  await act(async () => {
    root.render(element);
  });
  await act(async () => undefined);
}

describe("AdminSystemPage edge cases", () => {
  it("shows a recoverable alert (without the raw error) when a tab throws, and retries", async () => {
    state.failDashboardRender = true;
    await render(<AdminSystemPage activeView="overview" />);

    await vi.waitFor(() => {
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "Couldn’t load this system view"
      );
    });
    expect(host.textContent).not.toContain("secret deployment path");
    expect(host.textContent).not.toContain("Dashboard ok");

    state.failDashboardRender = false;
    const retry = host.querySelector("button");
    expect(retry?.textContent).toBe("Try again");
    await act(async () => {
      retry?.click();
    });

    await vi.waitFor(() => {
      expect(host.textContent).toContain("Dashboard ok");
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("clears the error when the view changes", async () => {
    state.failDashboardRender = true;
    await render(<AdminSystemPage activeView="overview" />);
    await vi.waitFor(() => {
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
    });

    state.failDashboardRender = false;
    await render(<AdminSystemPage activeView="settings" />);

    await vi.waitFor(() => {
      expect(host.textContent).toContain("Settings ok");
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("does not silently render the dashboard for an unknown view", async () => {
    await render(
      <AdminSystemPage activeView={"bogus-view" as never} />
    );

    await vi.waitFor(() => {
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "Unknown system view"
      );
    });
    expect(host.textContent).toContain("bogus-view");
    expect(state.dashboardRenderCount).toBe(0);
    expect(host.textContent).not.toContain("Dashboard ok");
  });
});
