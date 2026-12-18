import { useQuery, useMutation } from "@tanstack/react-query";
import { dashboardService } from "../services/dashboardService";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";
import type { SystemHealthResponse } from "../types";

/**
 * Live operational counts.
 *
 * W10-R3-F1: `storeId` is part of the query identity and is passed to the
 * service, so the outlet filter actually narrows live counts instead of being a
 * decorative select beside brand-wide numbers.
 */
export function useLiveCounts(storeId?: string, enabled = true) {
  return useQuery({
    queryKey: ["admin", "dashboard", "live", storeId ?? "all"],
    queryFn: () => dashboardService.getLiveCounts(storeId),
    refetchInterval: 10000, // 10 seconds for live ops
    enabled,
    retry: 2,
    refetchOnWindowFocus: true,
  });
}

export function useDashboardSnapshot(
  params: {
    from: string;
    to: string;
    storeId?: string;
  },
  enabled = true,
) {
  return useQuery({
    queryKey: ["admin", "dashboard", "snapshot", params],
    queryFn: () => dashboardService.getDashboardSnapshot(params),
    refetchInterval: 15000,
    enabled: enabled && !!params.from && !!params.to,
    retry: 2,
  });
}

/**
 * W7-R3-F8 — map the REAL API liveness probe onto the health registry shape.
 *
 * `useSystemHealth` used to resolve a constant `{ status: "standby" }`, so the
 * registry was permanently standby even though SystemDashboardTab probes
 * `checkApiHealth()`. Only the API row is measured: the probe says the
 * Functions API answered (and how slowly), nothing about Firestore, the POS
 * bridge or the payment gateway, so those keep no entry at all rather than an
 * invented "up".
 */
export function mapApiProbeToSystemHealth(
  result: { ok: boolean; latencyMs?: number; service?: string } | null | undefined,
  error?: unknown,
): SystemHealthResponse {
  const latency =
    typeof result?.latencyMs === "number" && Number.isFinite(result.latencyMs)
      ? Math.round(result.latencyMs)
      : undefined;
  const at = new Date().toISOString();
  if (result?.ok) {
    return {
      status: "ok",
      info: {
        api: {
          status: "up",
          latency,
          message: `API liveness probe answered (${latency == null ? "no latency reading" : `${latency}ms`}) at ${at}. Per-service probes are not wired.`,
        },
      },
    };
  }
  const reason = error
    ? error instanceof Error
      ? error.message
      : String(error)
    : `API answered at ${at} but did not report itself healthy.`;
  return {
    status: "error",
    info: {
      api: {
        status: "down",
        latency,
        message: reason,
      },
    },
  };
}

export function useSystemHealth(enabled = true) {
  return useQuery({
    queryKey: ["admin", "dashboard", "health"],
    // W7-R3-F8: measured, not a constant. One liveness round-trip per refetch.
    // Only the `api` row is reported — the widget renders every per-service
    // row it was not given as unknown rather than fabricating "up". Presence
    // is still tested by key count in SystemHealth.tsx (`hasLiveTelemetry`),
    // so an empty `info: {}` placeholder can never pass as telemetry.
    queryFn: async (): Promise<SystemHealthResponse> => {
      try {
        const res = await partnerFunctionsApi.checkApiHealth();
        return mapApiProbeToSystemHealth(res);
      } catch (err) {
        return mapApiProbeToSystemHealth(null, err);
      }
    },
    // The probe is cheap (one GET /health) but it is a network read, so it runs
    // on mount/reconnect and on a 60s interval — not on every render.
    refetchInterval: 60_000,
    enabled,
    retry: 1,
  });
}

export function useAnalyticsSummary(
  params: {
    from: string;
    to: string;
    storeId?: string;
  },
  enabled = true,
) {
  return useQuery({
    queryKey: ["admin", "analytics", "summary", params],
    queryFn: () => dashboardService.getAnalyticsSummary(params),
    refetchInterval: 15000,
    enabled: enabled && !!params.from && !!params.to,
    retry: 2,
  });
}

export function useRevenueSeries(
  params: {
    from: string;
    to: string;
    granularity: "hour" | "day" | "week" | "month";
    storeId?: string;
  },
  enabled = true,
) {
  return useQuery({
    queryKey: ["admin", "analytics", "revenue-series", params],
    queryFn: () => dashboardService.getRevenueSeries(params),
    refetchInterval: 15000,
    enabled: enabled && !!params.from && !!params.to,
    retry: 2,
  });
}

export function useOrderSeries(
  params: {
    from: string;
    to: string;
    granularity: "hour" | "day" | "week" | "month";
    storeId?: string;
  },
  enabled = true,
) {
  return useQuery({
    queryKey: ["admin", "analytics", "order-series", params],
    queryFn: () => dashboardService.getOrderSeries(params),
    refetchInterval: 15000,
    enabled: enabled && !!params.from && !!params.to,
    retry: 2,
  });
}

export function useDuplicatePayments(windowMinutes = 60, enabled = true) {
  return useQuery({
    queryKey: ["admin", "ops", "payments", "duplicates", windowMinutes],
    queryFn: () => dashboardService.getDuplicatePayments(windowMinutes),
    refetchInterval: 30000,
    enabled,
    retry: 2,
  });
}

export function usePaymentReconciliation(params: { from: string; to: string }, enabled = true) {
  return useQuery({
    queryKey: ["admin", "ops", "payments", "reconcile", params],
    queryFn: () => dashboardService.getPaymentReconciliation(params.from, params.to),
    refetchInterval: 30000,
    enabled: enabled && !!params.from && !!params.to,
    retry: 2,
  });
}

export function useRecentRefunds(limit = 10, enabled = true) {
  return useQuery({
    queryKey: ["admin", "ops", "refunds", limit],
    queryFn: () => dashboardService.getRecentRefunds(limit),
    refetchInterval: 15000,
    enabled,
    retry: 2,
  });
}

export function useSyncHistory(enabled = true) {
  return useQuery({
    queryKey: ["admin", "catalog", "sync", "history"],
    queryFn: () => dashboardService.getSyncHistory(),
    refetchInterval: 15000,
    enabled,
    retry: 2,
  });
}

export function useSyncHealth(enabled = true) {
  return useQuery({
    queryKey: ["admin", "catalog", "sync", "health"],
    queryFn: () => dashboardService.getSyncHealth(),
    refetchInterval: 15000,
    enabled,
    retry: 2,
  });
}

// F12: none of these four actions has a client-callable server route, yet each
// mutation resolved `{ ok: true }` — so the widget toasted "Menu sync
// enqueued" / "Catalog cache refreshed" / "Webhook replayed" after doing no
// I/O at all. They now reject with the reason instead of reporting work that
// never happened, and PetpoojaStatus renders the buttons disabled with the
// same wording. Point a mutationFn at a real endpoint when one exists.
export const SYNC_NOT_WIRED_MESSAGE =
  "Not wired to a server route yet — this action has no backend endpoint, so nothing was run.";

export function useSyncMutations() {
  const notWired = async (_payload?: unknown): Promise<never> => {
    throw new Error(SYNC_NOT_WIRED_MESSAGE);
  };

  const triggerMutation = useMutation({ mutationFn: notWired });
  const cacheRefreshMutation = useMutation({ mutationFn: notWired });
  const petpoojaSyncMutation = useMutation({ mutationFn: notWired });
  const replayWebhookMutation = useMutation({ mutationFn: notWired });

  return {
    triggerSync: triggerMutation.mutateAsync,
    isTriggering: triggerMutation.isPending,
    refreshCache: cacheRefreshMutation.mutateAsync,
    isRefreshingCache: cacheRefreshMutation.isPending,
    triggerPetpoojaSync: petpoojaSyncMutation.mutateAsync,
    isTriggeringPetpooja: petpoojaSyncMutation.isPending,
    replayWebhook: replayWebhookMutation.mutateAsync,
    isReplayingWebhook: replayWebhookMutation.isPending,
  };
}

/**
 * Store directory.
 *
 * W12-R3-F11: the query keeps the bounded read's envelope (`available`,
 * `capped`) instead of dropping it in the service. `data` stays the row array
 * every existing caller expects; a widget that renders the directory can
 * disclose a capped page as a lower bound.
 */
export function useStores(params: { city?: string; query?: string } = {}, enabled = true) {
  const query = useQuery({
    queryKey: ["stores", params],
    queryFn: () => dashboardService.getStoresRead(params),
    enabled,
    retry: 2,
  });
  return {
    ...query,
    data: query.data?.rows,
    available: query.data?.available ?? true,
    capped: query.data?.capped === true,
  };
}
