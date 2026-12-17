/**
 * The canonical "is this outlet closed by staff?" question, answered from the
 * branch mirror the server route maintains (A5, owner rule C).
 *
 * `storeStatusOverride` is stamped by `POST /stores/setOperatingStatus` on the
 * customer gate AND on the branch; only a staff reopen clears it. `active` and
 * `acceptingOrdersStatus` are the legacy mirrors. A surge (Busy/Rush) must never
 * be allowed to read as "open" while any of these says the store is closed.
 *
 * Source-aware (mirrors the server's `isStaffCloseMarker` in
 * functions/src/modules/stores/storeStatus.ts): a doc whose
 * `storeStatusSource` is `"petpooja"` is POS-owned, not a staff close — the
 * POS writes its own close/open mirrors with that source and `override: false`.
 * Counting those as staff closes made a POS close read as a staff decision the
 * POS could never revisit. A missing source stays staff (fail closed for
 * legacy staff stamps, exactly as the server treats it).
 */
export interface OperatingGateShape {
  storeStatusOverride?: unknown;
  storeStatusSource?: unknown;
  acceptingOrdersStatus?: unknown;
  active?: unknown;
}

export function isStoreClosedByStaff(current: OperatingGateShape | null | undefined): boolean {
  if (!current || typeof current !== 'object') return false;
  if (current.storeStatusSource === 'petpooja') return false;
  return (
    current.storeStatusOverride === true ||
    current.acceptingOrdersStatus === 'closed' ||
    current.active === false
  );
}
