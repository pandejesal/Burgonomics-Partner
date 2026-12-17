import { describe, it, expect } from 'vitest';

// Walk-in order creation is server-side now (ManualOrderCreateModal →
// partnerFunctionsApi.createWalkInOrder). The client-side doc-create
// helpers this file used to pin (createOrderDocIfAbsent, generateWalkInOrderId,
// isOrderProbeDenial) had no remaining callers and were removed as dead
// code. What survives — and is still consumed by the KDS stream — is the
// sentinel customer id for counter orders.
import { WALK_IN_CUSTOMER_ID } from '../src/features/orders/utils/walkInOrder';

describe('Walk-in sentinel', () => {
  it('pins the sentinel customerId constant', () => {
    expect(WALK_IN_CUSTOMER_ID).toBe('cust_walkin');
  });
});
