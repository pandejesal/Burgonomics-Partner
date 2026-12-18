import { describe, expect, it } from "vitest";
import { gatewayStatusGauge, gatewayStatusLabel } from "./gatewayStatus";

/**
 * W11-R3-F1: the Prometheus card's badge must follow the reported gauge.
 * A non-empty feed with `petpooja_gateway_status 0` is Standby, not Live.
 */
describe("gatewayStatusGauge", () => {
  it("reads the reported gauge value", () => {
    expect(gatewayStatusGauge("petpooja_gateway_status 0\n")).toBe(0);
    expect(gatewayStatusGauge("petpooja_gateway_status 1\n")).toBe(1);
    expect(
      gatewayStatusGauge(
        "# TYPE petpooja_api_calls_total counter\npetpooja_api_calls_total 4\npetpooja_gateway_status 1",
      ),
    ).toBe(1);
  });

  it("is null when the feed carries no gauge", () => {
    expect(gatewayStatusGauge("")).toBeNull();
    expect(gatewayStatusGauge("petpooja_api_calls_total 4")).toBeNull();
    expect(gatewayStatusGauge("petpooja_gateway_status not-a-number")).toBeNull();
  });

  it("labels an absent or standby gauge as Standby", () => {
    expect(gatewayStatusLabel("")).toBe("Standby");
    expect(gatewayStatusLabel("petpooja_gateway_status 0")).toBe("Standby");
    expect(gatewayStatusLabel("petpooja_gateway_status 1")).toBe("Live");
  });
});
