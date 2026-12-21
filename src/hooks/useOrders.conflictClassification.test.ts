import { describe, expect, it } from 'vitest';
import { asOrderStatusBumpError, isStaleStatusConflict } from './useOrders';

/**
 * useOrders keeps its exported name but delegates to the one classifier in
 * `@/utils/orderConflict`: a typed 409 refusal is not a stale race.
 */
describe('useOrders stale-conflict delegation', () => {
  it('keeps stale-terminal shapes', () => {
    expect(isStaleStatusConflict({ status: 409 })).toBe(true);
    expect(
      isStaleStatusConflict(
        asOrderStatusBumpError(
          Object.assign(new Error('Order moved'), { status: 409, code: 'STALE_ORDER_STATUS' }),
        ),
      ),
    ).toBe(true);
  });

  it('does not collapse a typed refusal into a stale race', () => {
    for (const code of ['DISPATCH_RIDER_REQUIRED', 'DELIVERY_OTP_REQUIRED', 'ORDER_NOT_PAID']) {
      expect(
        isStaleStatusConflict(
          asOrderStatusBumpError(Object.assign(new Error(`refused: ${code}`), { status: 409, code })),
        ),
      ).toBe(false);
    }
  });

  it('rejects non-conflict errors', () => {
    expect(isStaleStatusConflict(new Error('network down'))).toBe(false);
    expect(isStaleStatusConflict(null)).toBe(false);
  });
});
