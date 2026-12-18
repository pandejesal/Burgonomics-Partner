import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { SystemSettingsTab } from "../src/admin/pages/system/SystemSettingsTab";

/**
 * W8-R3-F5 — the settings tab listed GEMINI_API_KEY / RAZORPAY_SECRET_KEY /
 * PETPOOJA_API_TOKEN with masked dots and a green shield, i.e. it rendered a
 * secret inventory and a "verified" glyph for values the partner client never
 * receives. Secrets live only in the Cloud Functions environment.
 */
const html = renderToStaticMarkup(createElement(SystemSettingsTab));
const source = readFileSync("src/admin/pages/system/SystemSettingsTab.tsx", "utf8");

describe("SystemSettingsTab secret panel is honest", () => {
  it("names no secret key and shows no masked placeholder", () => {
    for (const key of ["GEMINI_API_KEY", "RAZORPAY_SECRET_KEY", "PETPOOJA_API_TOKEN"]) {
      expect(html, `${key} must not be listed`).not.toContain(key);
    }
    expect(html).not.toContain("••••");
    expect(html).not.toMatch(/Sensitive Environmental Variables/i);
  });

  it("renders no green 'verified' check for secrets", () => {
    expect(source).not.toContain("ShieldCheck");
    expect(source).not.toContain("text-emerald-500");
    expect(html).not.toContain("ShieldCheck");
  });

  it("states that secrets live only in the Functions environment", () => {
    expect(html).toContain("not visible here");
    expect(html).toContain("Cloud Functions");
    expect(html).toContain("reads none of them");
  });
});
