import { describe, it, expect, vi } from 'vitest';
import {
  replayPendingKdsBumps,
  describeDrainOutcome,
  KDS_DRAIN_RETRY_DELAY_MS,
  type PendingKdsBump,
} from './useKDSRealtimeStream';
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';

function bump(orderId: string): PendingKdsBump {
  return {
    orderId,
    targetStatus: 'preparing',
    queuedAt: Date.now(),
    expectedStatus: 'pending',
    scopeKey: 'scope-a',
  };
}

/**
 * LOW — silent failed offline bumps.
 *
 * Replay failures were swallowed with no feedback and nothing re-triggered
 * the drain; 409 rows re-409ed forever. The replay core is pure so the
 * contract is pinned here: 500s stay queued + warn + retry, 409s are dropped
 * with their own notice.
 */
describe('offline bump replay (useKDSRealtimeStream)', () => {
  it('one 500 on replay: row retained, counted as failed, never treated as stale', async () => {
    const rows = [bump('ord-1')];
    const retire = vi.fn();
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: () => Promise.reject(new Error('Request failed with status 500')),
      retire,
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 0, failed: 1, staleDropped: 0 });
    expect(retire).not.toHaveBeenCalled();
  });

  it('mixed replay: the ack retires, the 500 stays queued', async () => {
    const rows = [bump('ord-1'), bump('ord-2')];
    const retire = vi.fn();
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: (item) =>
        item.orderId === 'ord-1'
          ? Promise.resolve()
          : Promise.reject(new Error('Request failed with status 500')),
      retire,
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 1, failed: 1, staleDropped: 0 });
    expect(retire).toHaveBeenCalledTimes(1);
    expect(retire).toHaveBeenCalledWith(rows[0]);
  });

  it('409 (status-shaped) replay: row dropped, never re-409ed', async () => {
    const rows = [bump('ord-9')];
    const retire = vi.fn();
    const conflict = Object.assign(new Error('Precondition Failed'), { status: 409 });
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: () => Promise.reject(conflict),
      retire,
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 1 });
    expect(retire).toHaveBeenCalledWith(rows[0]);
  });

  it('409 (message-shaped) replay: "already moved" is also stale, not a failure', async () => {
    const retire = vi.fn();
    const result = await replayPendingKdsBumps({
      eligible: [bump('ord-9')],
      mutate: () => Promise.reject(new Error('Order already moved by another terminal')),
      retire,
      isCurrent: () => true,
    });
    expect(result.staleDropped).toBe(1);
    expect(result.failed).toBe(0);
    expect(retire).toHaveBeenCalledTimes(1);
  });

  it('the real bump wrapper still classifies a keyword-less 409 as stale', async () => {
    // The server's stale body is a human sentence with no "stale"/"conflict"
    // word: only the structured 409 survives classification. This pins the
    // REAL partnerFunctionsApi wrapper (not a hand-built rejection) so a
    // message-only rethrow cannot silently turn the row into an endless retry.
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: 'STALE_ORDER_STATUS',
              error: 'Order o moved to READY since the screen loaded; refresh before acting',
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );
    try {
      const rows = [bump('ord-real')];
      const retire = vi.fn();
      const result = await replayPendingKdsBumps({
        eligible: rows,
        mutate: () =>
          partnerFunctionsApi.bumpOrderStatus({
            orderId: 'ord-real',
            status: 'preparing',
            expectedStatus: 'pending',
          }),
        retire,
        isCurrent: () => true,
      });
      expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 1 });
      expect(retire).toHaveBeenCalledWith(rows[0]);
    } finally {
      vi.stubGlobal('fetch', realFetch);
    }
  });

  it('stops issuing new replays once the scope is gone', async () => {
    const mutate = vi.fn(() => Promise.resolve());
    const result = await replayPendingKdsBumps({
      eligible: [bump('ord-1')],
      mutate,
      retire: () => {},
      isCurrent: () => false,
    });
    expect(mutate).not.toHaveBeenCalled();
    expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 0 });
  });

  it('failed outcome: warning names the exact count and requests a retry', () => {
    const outcome = describeDrainOutcome({ acked: 0, failed: 1, staleDropped: 0 });
    expect(outcome.retry).toBe(true);
    expect(outcome.failedWarning).not.toBeNull();
    expect(outcome.failedWarning?.title).toContain('1');
    expect(outcome.failedWarning?.description).toMatch(/still queued/i);
  });

  it('clean outcome: no warning, no retry', () => {
    const outcome = describeDrainOutcome({ acked: 2, failed: 0, staleDropped: 0 });
    expect(outcome.retry).toBe(false);
    expect(outcome.failedWarning).toBeNull();
    expect(outcome.staleNotice).toBeNull();
  });

  it('stale outcome: its own notice, no retry', () => {
    const outcome = describeDrainOutcome({ acked: 0, failed: 0, staleDropped: 2 });
    expect(outcome.retry).toBe(false);
    expect(outcome.staleNotice?.title).toMatch(/another terminal/i);
  });

  it('accepted row whose storage retirement fails is not reported acked and warns without auto-retry', async () => {
    const rows = [bump('ord-retire-fail')];
    const result = await replayPendingKdsBumps({
      eligible: rows,
      mutate: () => Promise.resolve(),
      retire: () => false,
      isCurrent: () => true,
    });
    expect(result).toEqual({
      acked: 0,
      failed: 0,
      staleDropped: 0,
      persistenceFailed: 1,
    });
    const outcome = describeDrainOutcome(result);
    expect(outcome.retry).toBe(false);
    expect(outcome.persistenceWarning?.title).toMatch(/could not be cleared/i);
    expect(outcome.persistenceWarning?.description).toMatch(/could repeat the action/i);
  });

  it('retry delay is a positive finite interval', () => {
    expect(Number.isFinite(KDS_DRAIN_RETRY_DELAY_MS)).toBe(true);
    expect(KDS_DRAIN_RETRY_DELAY_MS).toBeGreaterThan(0);
  });
});
