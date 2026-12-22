import { describe, expect, it } from 'vitest';
import { splitOperatingStatusChange } from './storeOperatingStatus';

describe('splitOperatingStatusChange effective staff-close status', () => {
  it('treats a stale acceptingOrdersStatus:open with override:true on the branch as closed -> reopen yields a gate change', () => {
    const split = splitOperatingStatusChange({
      current: {
        acceptingOrdersStatus: 'open',
        active: true,
        storeStatusOverride: true,
      },
      settings: { acceptingOrdersStatus: 'open' },
    });
    expect(split.gate).toEqual({ status: 'open' });
    expect(split.branchSettings).toEqual({});
  });

  it('treats a staff close marker on a linked/store mirror with source manual as closed -> reopen yields a gate change', () => {
    const split = splitOperatingStatusChange({
      current: {
        // Stale branch mirrors plus store-side staff close marker fields.
        acceptingOrdersStatus: 'open',
        active: true,
        storeStatusOverride: true,
        storeStatusSource: 'manual',
        isOpen: true,
      },
      settings: { acceptingOrdersStatus: 'open', name: 'Renamed Outlet' },
    });
    expect(split.gate).toEqual({ status: 'open' });
    expect(split.branchSettings).toEqual({ name: 'Renamed Outlet' });
  });

  it('does NOT treat a petpooja-sourced close mirror as a staff close when mirrors are stale-open', () => {
    const split = splitOperatingStatusChange({
      current: {
        acceptingOrdersStatus: 'open',
        active: true,
        storeStatusOverride: true,
        storeStatusSource: 'petpooja',
      },
      settings: { acceptingOrdersStatus: 'open' },
    });
    expect(split.gate).toBeNull();
    expect(split.branchSettings).toEqual({});
  });

  it('keeps ordinary close/reopen/same-status decisions unchanged', () => {
    // open -> closed calls the gate
    expect(
      splitOperatingStatusChange({
        current: { acceptingOrdersStatus: 'open', active: true },
        settings: { acceptingOrdersStatus: 'closed' },
      }).gate,
    ).toEqual({ status: 'closed' });

    // closed -> open calls the gate
    expect(
      splitOperatingStatusChange({
        current: { acceptingOrdersStatus: 'closed', active: false },
        settings: { acceptingOrdersStatus: 'open' },
      }).gate,
    ).toEqual({ status: 'open' });

    // unchanged open -> open is not a gate change
    expect(
      splitOperatingStatusChange({
        current: { acceptingOrdersStatus: 'open', active: true },
        settings: { acceptingOrdersStatus: 'open' },
      }).gate,
    ).toBeNull();

    // active:false with no flag reads closed -> open calls the gate
    expect(
      splitOperatingStatusChange({
        current: { active: false },
        settings: { acceptingOrdersStatus: 'open' },
      }).gate,
    ).toEqual({ status: 'open' });

    // busy while staff-closed stays a surge save and never writes active/status
    const busy = splitOperatingStatusChange({
      current: { acceptingOrdersStatus: 'open', active: true, storeStatusOverride: true },
      settings: { acceptingOrdersStatus: 'busy', active: true, prepTimeMinutes: 35 },
    });
    expect(busy.gate).toBeNull();
    expect(busy.branchSettings).toEqual({ prepTimeMinutes: 35 });
  });
});
