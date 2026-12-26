/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * W9-R3-F2/F3/F4/F5 — the system console must route each nav entry at a
 * distinct, real surface, and the two reference panels (schedulers, latency)
 * must state measured facts only.
 */
vi.mock("./SystemDashboardTab", () => ({
  SystemDashboardTab: () => <h3>SYSTEM HEALTH REGISTRIES</h3>,
  // the pure helper is re-imported from the real module in its own test
}));
vi.mock("./SystemMetricsTab", () => ({
  SystemMetricsTab: () => <h3>API Liveness</h3>,
}));
vi.mock("./SystemLogsTab", () => ({
  SystemLogsTab: () => <h3>CONSOLE LOG BUFFER</h3>,
}));
vi.mock("./SystemAuditTab", () => ({
  SystemAuditTab: () => <h3>AUDIT LEDGER ROWS</h3>,
}));

import { AdminSystemPage } from "../AdminSystemPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(view: string) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminSystemPage activeView={view as never} />
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("AdminSystemPage routes each view at its own surface", () => {
  it("overview renders the dashboard registry", async () => {
    await render("overview");
    expect(host.textContent).toContain("SYSTEM HEALTH REGISTRIES");
  });

  it("metrics renders the measured API panel", async () => {
    await render("metrics");
    expect(host.textContent).toContain("API Liveness");
  });

  it("audit renders the real audit ledger, not the console log buffer", async () => {
    await render("audit");
    expect(host.textContent).toContain("AUDIT LEDGER ROWS");
    expect(host.textContent).not.toContain("CONSOLE LOG BUFFER");
  });

  it("logs still renders the local console buffer", async () => {
    await render("logs");
    expect(host.textContent).toContain("CONSOLE LOG BUFFER");
    expect(host.textContent).not.toContain("AUDIT LEDGER ROWS");
  });
});

describe("SystemDashboardTab latency mapping (W9-R3-F4)", () => {
  it("maps a null reading to offline, never healthy", async () => {
    const { apiLatencyStatus } = await vi.importActual<
      typeof import("./SystemDashboardTab")
    >("./SystemDashboardTab");
    expect(apiLatencyStatus(null)).toBe("offline");
    expect(apiLatencyStatus(120)).toBe("healthy");
    expect(apiLatencyStatus(900)).toBe("warning");
  });
});

describe("SystemCronJobsTab lists every deployed scheduler (W9-R3-F5)", () => {
  it("renders one row per manifest job and states the full count", async () => {
    const { SystemCronJobsTab } = await import("./SystemCronJobsTab");
    const { DEPLOYED_SCHEDULED_JOBS } = await import("@/admin/pages/scheduledJobs");

    const html = renderToStaticMarkup(React.createElement(SystemCronJobsTab));

    expect(DEPLOYED_SCHEDULED_JOBS.length).toBe(26);
    const names = DEPLOYED_SCHEDULED_JOBS.map((job) => job.job);
    expect(new Set(names).size).toBe(names.length);
    expect(html).toContain(`${DEPLOYED_SCHEDULED_JOBS.length} of ${DEPLOYED_SCHEDULED_JOBS.length} onSchedule jobs`);
    for (const name of names) expect(html).toContain(name);

    // One rendered row per deployed job: the table cannot silently show a subset.
    const bodyRows = html.split("<tbody").at(-1)?.match(/<tr/g) ?? [];
    expect(bodyRows.length).toBe(DEPLOYED_SCHEDULED_JOBS.length);
  });
});

describe("SystemApiTab manifest matches backend middleware", () => {
  it("reports /config/app throttling, optional payment auth, and no retired loyalty wording", async () => {
    const { SystemApiTab } = await import("./SystemApiTab");
    const html = renderToStaticMarkup(React.createElement(SystemApiTab));

    expect(html).toContain("General limiter (100 req / 15 min per uid/IP)");
    expect(html).toContain("Optional auth (rejects invalid or revoked Bearer with 401)");
    expect(html).not.toContain("loyalty cap");
  });
});
