/** @vitest-environment jsdom */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SystemApiTab } from "./SystemApiTab";

/**
 * Audit P-61: /payments/createPaymentOrder (functions/src/index.ts:1398) and
 * /payments/verifyPayment (index.ts:1527) mount only
 * `optionalAuthWithRevocationCheck` + `validateBody` — no route-level limiter.
 * Both sit behind the global general limiter (`app.use(limiter)`, index.ts:1274,
 * 100 req / 15 min, index.ts:472,474,595-600), like `/config/app` (index.ts:1368).
 */
function getRow(route: string): HTMLElement {
  const doc = document.createElement("div");
  doc.innerHTML = renderToStaticMarkup(createElement(SystemApiTab));
  const routeSpan = Array.from(doc.querySelectorAll("span")).find(
    (el) => el.textContent === route,
  );
  if (!routeSpan) throw new Error(`Route row not found: ${route}`);
  // span -> route/description wrapper -> left flex cell -> row card
  const row = routeSpan.parentElement?.parentElement?.parentElement;
  if (!row) throw new Error(`Row container not found for: ${route}`);
  return row as HTMLElement;
}

describe("SystemApiTab rate-limit manifest truthfulness (P-61)", () => {
  it("does not claim a per-route limiter on createPaymentOrder or verifyPayment", () => {
    for (const route of [
      "/payments/createPaymentOrder",
      "/payments/verifyPayment",
    ]) {
      const row = getRow(route);
      expect(row.textContent).not.toMatch(/Per-route limiter/i);
      expect(row.textContent).toContain(
        "Rate Limit:General limiter (100 req / 15 min per uid/IP)",
      );
      // Auth is still optional, with invalid/revoked Bearer rejected with 401.
      expect(row.textContent).toContain(
        "optional auth (invalid/revoked Bearer -> 401)",
      );
      expect(
        row.querySelector('span[title="Optional auth (rejects invalid or revoked Bearer with 401)"]'),
      ).not.toBeNull();
      expect(row.querySelector('span[title="Anonymous route"]')).toBeNull();
    }
  });

  it("keeps the general-limiter reference labels truthful for /config/app and /health", () => {
    // /config/app is NOT in PUBLIC_RATE_LIMIT_EXEMPT_PATHS (index.ts:461-463).
    const configRow = getRow("/config/app");
    expect(configRow.textContent).toContain(
      "Rate Limit:General limiter (100 req / 15 min per uid/IP)",
    );
    expect(configRow.querySelector('span[title="Anonymous route"]')).not.toBeNull();

    // /health IS the sole public rate-limit-exempt route (index.ts:458-462).
    const healthRow = getRow("/health");
    expect(healthRow.textContent).toContain("Rate Limit:No limit");
    expect(healthRow.querySelector('span[title="Anonymous route"]')).not.toBeNull();
  });
});
