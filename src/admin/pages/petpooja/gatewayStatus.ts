/**
 * The gateway's own operational gauge, read from the Prometheus text feed.
 *
 * `petpooja_gateway_status` is emitted by the live gateway adapter with
 * 0 = Standby and 1 = Live, derived from the last MEASURED health probe and the
 * breaker state. The console must render the gauge that was reported, not a
 * "Live" badge earned merely by the feed being non-empty.
 */
export function gatewayStatusGauge(prometheusText: string): number | null {
  if (typeof prometheusText !== "string") return null;
  const match = /^petpooja_gateway_status[ \t]+(-?\d+(?:\.\d+)?)[ \t]*$/m.exec(prometheusText);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/** Display label for the reported gauge; an absent/unknown gauge is Standby. */
export function gatewayStatusLabel(prometheusText: string): "Live" | "Standby" {
  return gatewayStatusGauge(prometheusText) === 1 ? "Live" : "Standby";
}
