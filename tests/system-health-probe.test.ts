import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * W7-R3-F8 — `useSystemHealth` used to resolve a CONSTANT `{ status: "standby" }`
 * so the dashboard health registry was permanently standby while the system
 * dashboard tab measured a real `checkApiHealth()` probe. The registry is now
 * backed by that same probe: reachable → healthy/up, failed → error/down, and
 * never the old permanent standby. Per-service rows stay unmeasured.
 */
const holder = vi.hoisted(() => ({
  queryOptions: null as null | { queryFn?: () => Promise<any> },
  probe: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: any) => {
    holder.queryOptions = options;
    return { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
  },
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/admin/dashboard/services/dashboardService', () => ({ dashboardService: {} }));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { checkApiHealth: holder.probe },
}));

import {
  mapApiProbeToSystemHealth,
  useSystemHealth,
} from '../src/admin/dashboard/hooks/useDashboardData';

describe('mapApiProbeToSystemHealth', () => {
  it('maps a reachable probe to healthy/up with the measured latency', () => {
    const health = mapApiProbeToSystemHealth({ ok: true, latencyMs: 42.4, service: 'burgonomics-api' });
    expect(health.status).toBe('ok');
    expect(health.info?.api.status).toBe('up');
    expect(health.info?.api.latency).toBe(42);
    expect(health.info?.api.message).toContain('42ms');
    // No invented per-service rows: only the measured API probe is reported.
    expect(Object.keys(health.info ?? {})).toEqual(['api']);
    expect(health.details).toBeUndefined();
  });

  it('maps a thrown probe to error/down carrying the real failure', () => {
    const health = mapApiProbeToSystemHealth(null, new Error('network down'));
    expect(health.status).toBe('error');
    expect(health.info?.api.status).toBe('down');
    expect(health.info?.api.message).toContain('network down');
  });

  it('maps an API that answers but reports itself unhealthy to error/down', () => {
    const health = mapApiProbeToSystemHealth({ ok: false, latencyMs: 900 });
    expect(health.status).toBe('error');
    expect(health.info?.api.status).toBe('down');
    expect(health.info?.api.latency).toBe(900);
  });
});

describe('useSystemHealth — measured, never a permanent standby', () => {
  beforeEach(() => {
    holder.queryOptions = null;
    holder.probe.mockReset();
  });

  it('probes the API and reports healthy when it answers', async () => {
    holder.probe.mockResolvedValue({ ok: true, latencyMs: 7 });
    useSystemHealth();
    expect(holder.queryOptions?.queryFn).toBeTypeOf('function');
    const health = await holder.queryOptions!.queryFn!();
    expect(holder.probe).toHaveBeenCalledTimes(1);
    expect(health.status).not.toBe('standby');
    expect(health.status).toBe('ok');
    expect(health.info?.api.status).toBe('up');
  });

  it('reports a warning-level error when the probe throws, never standby', async () => {
    holder.probe.mockRejectedValue(new Error('proxy unreachable'));
    useSystemHealth();
    const health = await holder.queryOptions!.queryFn!();
    expect(health.status).not.toBe('standby');
    expect(health.status).toBe('error');
    expect(health.info?.api.status).toBe('down');
    expect(health.info?.api.message).toContain('proxy unreachable');
  });

  it('polls on an interval instead of a constant stub', () => {
    useSystemHealth();
    expect(holder.queryOptions).toHaveProperty('refetchInterval');
  });
});
