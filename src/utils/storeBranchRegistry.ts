/**
 * storeBranchRegistry — Delivery `stores/*` ↔ Partner `branches/*` ID registry.
 *
 * Why this exists: the customer app scopes everything (menu, orders) by
 * Delivery store id (`str_001`… from the `stores` collection / the original
 * seed mock dataset, now a DEV-only test fixture),
 * while the Partner app scopes by branch id (`branch_surat_01`… from the
 * `branches` collection). The two catalogs were seeded independently with
 * different Petpooja ID schemes (`rest_*` vs `PP_*`), so the table below is the
 * ONLY join key — and it held nothing at all until the DEMO outlet was linked
 * on 2026-10-17. Without a link, per-branch views silently exclude real
 * customer orders (only "All Outlets" shows them, via normalizeOrderDoc).
 *
 * How to add a link (ops procedure):
 *   1. Confirm in Petpooja that Delivery `petpoojaRestId` and Partner
 *      `petpoojaStoreId` point at the same physical outlet.
 *   2. Append one entry below with verified: true.
 *   3. Per-branch order views pick the linked Delivery stores up
 *      automatically (fetchAliasedStoreOrders in orderContract).
 *
 * Deliberately NOT matched by city/name heuristics: e.g. Delivery
 * `str_012 Pal Road, Surat` is not the same outlet as Partner
 * `branch_surat_01 Surat Adajan`, and attributing orders across outlets
 * would corrupt branch revenue. Unmapped stores surface only under
 * "All Outlets" with their real store name — never under a wrong branch.
 */

export interface StoreBranchLink {
  /** Delivery `stores/*` doc id (e.g. "str_012"). */
  deliveryStoreId: string;
  /** Partner `branches/*` doc id (e.g. "branch_surat_01"). */
  branchId: string;
  /** True only after Petpooja-ID confirmation per the procedure above. */
  verified: boolean;
  note: string;
}

const LINKS: StoreBranchLink[] = [
  // The DEMO outlet (Petpooja restaurant 5439, menu sharing code 31z58ciw0h) is
  // the only linked pair — and it is a genuine one: confirmed against Petpooja's
  // dashboard on 2026-10-17, whose own Order List for that outlet shows the
  // orders this integration pushed. It exists so the whole flow can be
  // exercised end to end before any real outlet is cut over.
  {
    deliveryStoreId: "demo",
    branchId: "demo",
    verified: true,
    note: "Confirmed: outlet 5439 'Burgonomics DEMO [135148]', restID 31z58ciw0h, 2026-10-17",
  },
  // Every other outlet is still unmapped. Do NOT add an entry until the Petpooja
  // IDs are confirmed against the dashboard, per the procedure above — a wrong
  // link attributes one outlet's orders to another and corrupts branch revenue.
  // Example of a future entry:
  // { deliveryStoreId: 'str_012', branchId: 'branch_surat_01', verified: true,
  //   note: 'Confirmed: rest_pal_road == PP_SURAT_01 in Petpooja, 2026-09-04' },
];

/** Partner branch for a Delivery store id, or null when unmapped. */
export function branchIdForDeliveryStore(deliveryStoreId: string): string | null {
  const link = LINKS.find((l) => l.deliveryStoreId === deliveryStoreId && l.verified);
  return link ? link.branchId : null;
}

/** All verified Delivery store ids linked to a Partner branch. */
export function deliveryStoreIdsForBranch(branchId: string): string[] {
  return LINKS.filter((l) => l.branchId === branchId && l.verified).map(
    (l) => l.deliveryStoreId
  );
}

/** Union of Delivery store ids for several branches (for one `in` query). */
export function deliveryStoreIdsForBranches(branchIds: string[]): string[] {
  const out = new Set<string>();
  for (const b of branchIds) {
    for (const s of deliveryStoreIdsForBranch(b)) out.add(s);
  }
  return [...out];
}

/** True when the Delivery store has a verified branch link. */
export function isMappedDeliveryStore(deliveryStoreId: string): boolean {
  return branchIdForDeliveryStore(deliveryStoreId) !== null;
}

/**
 * Every id an outlet selection stands for: the selected id itself, the Partner
 * branch it maps to when it is a Delivery store id, and the verified Delivery
 * store ids linked to it when it is a branch id.
 *
 * The Control Room compares rows by `store.id`, which can be either side of the
 * link (a Delivery doc carries the storefront id, a Partner doc the branch id).
 * Comparing the raw selection alone hid one side: selecting the branch dropped
 * its Delivery rows from the client filter, and selecting the storefront made
 * the alias read compute an empty store set.
 *
 * `links` is injectable so the resolution itself is provable against a
 * multi-outlet table; production callers use the verified registry.
 */
export function outletSelectionIdsForLinks(
  selection: string | null | undefined,
  links: readonly StoreBranchLink[],
): string[] {
  const id = typeof selection === 'string' ? selection.trim() : '';
  if (!id || id === 'all') return [];
  const ids = new Set<string>([id]);
  for (const link of links) {
    if (!link.verified) continue;
    if (link.deliveryStoreId === id && link.branchId) ids.add(link.branchId);
    if (link.branchId === id && link.deliveryStoreId) ids.add(link.deliveryStoreId);
  }
  return [...ids];
}

/** `outletSelectionIdsForLinks` against the verified production registry. */
export function outletSelectionIds(selection: string | null | undefined): string[] {
  return outletSelectionIdsForLinks(selection, LINKS);
}

/**
 * Pure outlet-filter predicate for board/table rows: a row belongs to the
 * selection when its store id is any id that selection resolves to (see
 * `outletSelectionIds`). An unmapped Delivery store is therefore visible only
 * under "All Outlets" - never attributed to an unrelated branch.
 */
export function outletSelectionMatchesStore(
  storeId: string | null | undefined,
  selection: string | null | undefined,
  links: readonly StoreBranchLink[] = LINKS,
): boolean {
  if (!selection || selection === 'all') return true;
  const id = typeof storeId === 'string' ? storeId.trim() : '';
  if (!id) return false;
  return outletSelectionIdsForLinks(selection, links).includes(id);
}
