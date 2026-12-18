import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { SystemOperationsLayout } from "../src/admin/layouts/SystemOperationsLayout";
import { SystemQueueTab } from "../src/admin/pages/system/SystemQueueTab";
import { SystemCronJobsTab } from "../src/admin/pages/system/SystemCronJobsTab";

/**
 * W8-R3-F8 — Queue Manager and Cron Jobs BOTH rendered `SystemQueueTab`, which
 * says no queue endpoint exists, while Metrics measures the real KOT outbox.
 * The two tabs now describe different things: this client's outbox (Queue
 * Manager) and the deployed Cloud Scheduler jobs (Cron Jobs). The `redis` slug
 * was a cache-route misnomer and now redirects to `cache`.
 */
const layoutHtml = renderToStaticMarkup(
  createElement(MemoryRouter, null, createElement(SystemOperationsLayout)),
);
const queueHtml = renderToStaticMarkup(
  createElement(MemoryRouter, null, createElement(SystemQueueTab)),
);
const cronHtml = renderToStaticMarkup(createElement(SystemCronJobsTab));

describe("system nav queue/cron/cache destinations", () => {
  it("links the cache tab at /admin/system/cache, never the old redis slug", () => {
    expect(layoutHtml).toContain('href="/admin/system/cache"');
    expect(layoutHtml).not.toContain('href="/admin/system/redis"');
  });

  /**
   * W9-R3-F3 — "Live Health" pointed at `/admin/system/health`, which rendered
   * the SAME SystemDashboardTab as Dashboard. The nav entry is dropped and the
   * deep link redirects to the measured Metrics/API Health tab.
   */
  it("drops the duplicate Live Health nav entry and keeps Metrics as the measured surface", () => {
    expect(layoutHtml).not.toContain('href="/admin/system/health"');
    expect(layoutHtml).not.toContain("Live Health");
    expect(layoutHtml).toContain('href="/admin/system/metrics"');
  });

  it("redirects the /admin/system/health deep link to the measured metrics tab", () => {
    const routes = readFileSync("src/pages/admin/AdminRoutes.tsx", "utf8");
    expect(routes).toContain(
      '<Route path="health" element={<Navigate to="/admin/system/metrics" replace />} />',
    );
    // No route may mount the dashboard twice under a second view name.
    expect(routes).not.toContain('activeView="health"');
  });

  it("Queue Manager names the absent server queue AND the measured client outbox", () => {
    expect(queueHtml).toContain("No Queue Telemetry");
    expect(queueHtml).toContain("no server-side queue executor");
    expect(queueHtml).toContain("Petpooja KOT push outbox");
    expect(queueHtml).toContain('href="/admin/petpooja/queues"');
  });

  it("Cron Jobs lists real scheduled functions instead of repeating the queue panel", () => {
    expect(cronHtml).toContain("SCHEDULED FUNCTIONS");
    expect(cronHtml).toContain("recoverStuckCaptureFulfilmentsJob");
    expect(cronHtml).toContain("retryPetpoojaOrders");
    expect(cronHtml).toContain("not a live scheduler read");
    // It must not restate the no-queue-executor panel.
    expect(cronHtml).not.toContain("No Queue Telemetry");
    expect(cronHtml).not.toContain("No queues to inspect");
  });
});
