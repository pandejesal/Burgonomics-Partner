import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import {
  SystemApiTab,
  discoverApiGroups,
} from "../src/admin/pages/system/SystemApiTab";

/**
 * W8-R3-F7 — the tab was framed "AUTOMATIC API SCHEMA EXPLORER" with a pulsing
 * "live" dot, its chips were a hardcoded subset (Payments/Customers/Stores/
 * Developer were unreachable) and the viewer rendered the request schema only,
 * never the response. It is a static reference list; the chips are derived and
 * both schemas are shown.
 */
const html = renderToStaticMarkup(createElement(SystemApiTab));

describe("SystemApiTab is a static route reference, not a live scan", () => {
  it("does not claim an automatic/live explorer", () => {
    expect(html).toContain("API ROUTE REFERENCE");
    expect(html).toContain("not a live route scan");
    expect(html).not.toMatch(/AUTOMATIC API SCHEMA EXPLORER/i);
    expect(html).not.toContain("animate-ping");
    expect(html).toContain("documented routes");
  });

  it("derives a chip for every group in the manifest", () => {
    const groups = discoverApiGroups();
    // The old chips were hardcoded to Auth/Orders/Petpooja/Health, which made
    // Payments unreachable by filter; retired Porter and disabled Customers
    // routes are excluded from the active manifest.
    for (const group of ["Payments", "Auth", "Orders", "Petpooja", "Health"]) {
      expect(groups).toContain(group);
      expect(html).toContain(`>${group}<`);
    }
    // No group is invented: chips are exactly the manifest's groups.
    expect(groups).toEqual([
      "Health",
      "Payments",
      "Orders",
      "Petpooja",
      "Auth",
    ]);
  });

  it("renders both the request and response schema of the selected route", () => {
    expect(html).toContain("Request body");
    expect(html).toContain("Response body (JSON)");
    expect(html).toContain("burgonomics-api");
  });
});
