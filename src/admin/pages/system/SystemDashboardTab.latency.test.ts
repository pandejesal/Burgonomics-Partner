import { describe, expect, it, vi } from "vitest";

/**
 * W10-R3-F8 — a failed liveness probe must clear the previous latency.
 *
 * The tab used to assign `respTime` only on a successful probe, so once the API
 * started failing the last successful latency stayed on screen next to a
 * "critical" badge: a stale number presented as the current measurement.
 */
vi.mock("@/config/firebase", () => ({
  auth: {},
  db: {},
  getAppCheckToken: vi.fn(async () => null),
}));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})),
  getDocs: vi.fn(async () => ({ docs: [], size: 0, forEach: () => undefined })),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  onSnapshot: vi.fn(() => () => undefined),
  orderBy: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  Timestamp: class {
    static now() {
      return { toDate: () => new Date() };
    }
  },
}));
vi.mock("@/admin/dashboard/components/widgets/SystemHealth", () => ({
  SystemHealth: () => null,
}));
vi.mock("@/services/partnerFunctionsApi", () => ({
  partnerFunctionsApi: { checkApiHealth: vi.fn() },
}));

import { apiLatencyStatus, nextProbeLatency } from "./SystemDashboardTab";

describe("nextProbeLatency", () => {
  it("clears the reading when the probe failed", () => {
    expect(nextProbeLatency({ ok: false, latencyMs: 212 })).toBeNull();
    expect(nextProbeLatency(null)).toBeNull();
  });

  it("returns the measured latency on success", () => {
    expect(nextProbeLatency({ ok: true, latencyMs: 212.4 })).toBe(212);
  });

  it("never invents a reading when the probe reported none", () => {
    expect(nextProbeLatency({ ok: true })).toBeNull();
    expect(nextProbeLatency({ ok: true, latencyMs: Number.NaN })).toBeNull();
  });
});

describe("apiLatencyStatus", () => {
  it("treats no reading as offline, not healthy", () => {
    expect(apiLatencyStatus(null)).toBe("offline");
    expect(apiLatencyStatus(120)).toBe("healthy");
    expect(apiLatencyStatus(450)).toBe("warning");
  });
});
