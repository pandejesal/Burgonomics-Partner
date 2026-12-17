/**
 * Counter (walk-in) orders have no customer account, so `customerId` is the
 * fixed sentinel `cust_walkin`. Walk-in creation itself is server-side now
 * (ManualOrderCreateModal → POST walk-in order via partnerFunctionsApi);
 * the old client-side doc-create helpers (createOrderDocIfAbsent and its
 * probe/id utilities) had no remaining callers and were removed as dead
 * code. This sentinel is still read by the KDS stream to keep counter
 * orders off the kitchen alarm path.
 */
export const WALK_IN_CUSTOMER_ID = 'cust_walkin';
