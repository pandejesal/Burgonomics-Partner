/** @vitest-environment jsdom */
/**
 * Retry policy at the API boundary.
 *
 * `verifyDeliveryOtp` is single-use: the server consumes the OTP on the first
 * accepted attempt, so a retry after a lost success re-submits a consumed code
 * and reports a false failure for a delivery that actually completed. It must
 * run with `retries: 0`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ auth: { currentUser: null as unknown } }));

vi.mock('@/config/firebase', () => ({
  auth: mocks.auth,
  getAppCheckToken: async () => null,
}));

import { partnerFunctionsApi } from './partnerFunctionsApi';

const fetchMock = vi.fn();

beforeEach(() => {
  mocks.auth.currentUser = null;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('partnerFunctionsApi retry policy', () => {
  it('does not retry OTP verification (a consumed OTP must not be re-submitted)', async () => {
    fetchMock.mockRejectedValue(new TypeError('network down'));

    await expect(
      partnerFunctionsApi.verifyDeliveryOtp({ orderId: 'ord_1', otp: '1234' }),
    ).rejects.toThrow('network down');

    // The default policy would attempt twice; a consumed OTP must be sent once.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a status bump (non-idempotent side effects)', async () => {
    // The route does not honour X-Idempotency-Key, and a bump re-runs timeline
    // entries, FCM and KOT stamping. A default transient retry sent it twice:
    // a 409 false failure with `expectedStatus`, a double apply without it.
    fetchMock.mockRejectedValue(new TypeError('network down'));

    await expect(
      partnerFunctionsApi.bumpOrderStatus({ orderId: 'ord_2', status: 'preparing' }),
    ).rejects.toThrow('network down');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
