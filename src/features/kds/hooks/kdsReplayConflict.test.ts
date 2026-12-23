import { describe, expect, it, vi } from 'vitest';
import { replayPendingKdsBumps, type PendingKdsBump } from './useKDSRealtimeStream';

/**
 * The KDS offline replay must drop a row only for a STALE-terminal race. A 409
 * that is a real refusal (no rider booked, OTP required) must stay queued and
 * be reported as a failure, not silently retired as "someone else moved it".
 */
function bump(orderId: string): PendingKdsBump {
  return {
    orderId,
    targetStatus: 'out_for_delivery',
    queuedAt: Date.now(),
    expectedStatus: 'ready',
    scopeKey: 'scope-a',
  };
}

describe('KDS replay conflict classification', () => {
  it('drops a stale-terminal 409', async () => {
    const retire = vi.fn();
    const result = await replayPendingKdsBumps({
      eligible: [bump('ord-stale')],
      mutate: () =>
        Promise.reject(
          Object.assign(new Error('Order moved to READY since the screen loaded'), {
            status: 409,
            code: 'STALE_ORDER_STATUS',
          }),
        ),
      retire,
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 1 });
    expect(retire).toHaveBeenCalledTimes(1);
  });

  it('DROPS a DISPATCH_RIDER_REQUIRED 409 as a permanent refusal (no 5s loop)', async () => {
    // A replay can never supply a rider: keeping the row queued re-POSTed it
    // every 5s until the TTL. It is terminal for the queue row now.
    const retire = vi.fn();
    const result = await replayPendingKdsBumps({
      eligible: [bump('ord-no-rider')],
      mutate: () =>
        Promise.reject(
          Object.assign(new Error('No rider is assigned to this delivery yet'), {
            status: 409,
            code: 'DISPATCH_RIDER_REQUIRED',
          }),
        ),
      retire,
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 0, permanentDropped: 1 });
    expect(retire).toHaveBeenCalledTimes(1);
  });

  it('DROPS a DELIVERY_OTP_REQUIRED 409 as a permanent refusal', async () => {
    const result = await replayPendingKdsBumps({
      eligible: [bump('ord-otp')],
      mutate: () =>
        Promise.reject(
          Object.assign(new Error('Delivery orders are completed by the handover OTP'), {
            status: 409,
            code: 'DELIVERY_OTP_REQUIRED',
          }),
        ),
      retire: vi.fn(),
      isCurrent: () => true,
    });
    expect(result).toEqual({ acked: 0, failed: 0, staleDropped: 0, permanentDropped: 1 });
  });
});
