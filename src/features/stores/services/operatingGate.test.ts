import { describe, expect, it } from 'vitest';
import { isStoreClosedByStaff } from './operatingGate';
import { isClosureInForceCanonical } from '@/admin/services/adminStoresService';

// Source-aware staff-close gates (mirror of the server's isStaffCloseMarker):
// a petpooja-sourced marker/mirror is POS-owned, not a staff close; a missing
// source stays staff (legacy fail-closed).
describe('isStoreClosedByStaff source awareness', () => {
  it('reads a manual staff override as closed', () => {
    expect(isStoreClosedByStaff({ storeStatusOverride: true, storeStatusSource: 'manual' })).toBe(true);
  });

  it('reads a legacy override without a source as staff-closed (fail closed)', () => {
    expect(isStoreClosedByStaff({ storeStatusOverride: true })).toBe(true);
  });

  it('does NOT read a petpooja-sourced override as a staff close', () => {
    expect(
      isStoreClosedByStaff({ storeStatusOverride: true, storeStatusSource: 'petpooja' }),
    ).toBe(false);
  });

  it('does NOT read petpooja-owned mirrors (accepting closed / active false) as staff', () => {
    expect(
      isStoreClosedByStaff({
        storeStatusSource: 'petpooja',
        storeStatusOverride: false,
        acceptingOrdersStatus: 'closed',
        active: false,
      }),
    ).toBe(false);
  });

  it('still reads manual/legacy plain mirrors as staff-closed', () => {
    expect(isStoreClosedByStaff({ acceptingOrdersStatus: 'closed' })).toBe(true);
    expect(isStoreClosedByStaff({ active: false, storeStatusSource: 'manual' })).toBe(true);
    expect(isStoreClosedByStaff({ acceptingOrdersStatus: 'open', active: true })).toBe(false);
    expect(isStoreClosedByStaff(null)).toBe(false);
    expect(isStoreClosedByStaff(undefined)).toBe(false);
  });
});

describe('adminStoresService canonical closure-in-force predicate mirrors resolveStoreWrite', () => {
  it('treats a petpooja-sourced override or branch close as closure in force', () => {
    expect(
      isClosureInForceCanonical(
        { storeStatusOverride: true, storeStatusSource: 'petpooja' },
        { acceptingOrdersStatus: 'open', active: true },
      ),
    ).toBe(true);
    expect(
      isClosureInForceCanonical(
        {},
        { storeStatusOverride: true, storeStatusSource: 'petpooja' },
      ),
    ).toBe(true);
    expect(
      isClosureInForceCanonical(
        {},
        { acceptingOrdersStatus: 'closed', storeStatusSource: 'petpooja', active: true },
      ),
    ).toBe(true);
    expect(
      isClosureInForceCanonical(
        {},
        { active: false, storeStatusSource: 'petpooja', acceptingOrdersStatus: 'open' },
      ),
    ).toBe(true);
  });

  it('honours manual/legacy close markers and plain branch mirrors on either side', () => {
    expect(
      isClosureInForceCanonical(
        { storeStatusOverride: true, storeStatusSource: 'manual' },
        null,
      ),
    ).toBe(true);
    expect(isClosureInForceCanonical({}, { active: false })).toBe(true);
    expect(isClosureInForceCanonical({}, { acceptingOrdersStatus: 'closed' })).toBe(true);
    expect(
      isClosureInForceCanonical(
        { acceptingOrdersStatus: 'closed', active: false },
        { acceptingOrdersStatus: 'open', active: true },
      ),
    ).toBe(false);
    expect(isClosureInForceCanonical({}, { acceptingOrdersStatus: 'open', active: true })).toBe(false);
  });
});
