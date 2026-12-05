/**
 * Commercial terms are brand-only. They live in `branch_secrets/{branchId}`
 * (readable by brand roles only), never on `branches/*` (readable by every
 * operator role). Every read and write in the partner app goes through these
 * helpers so the four keys cannot leak back onto the branch directory.
 */

/** The four commercial keys: never on `branches`, ever, for any role. */
export const COMMERCIAL_FEE_KEYS = [
  'monthlyFee',
  'settlementFee',
  'royaltyPercentage',
  'brandRoyaltyPercent',
] as const;

export type CommercialFeeKey = (typeof COMMERCIAL_FEE_KEYS)[number];

export type CommercialFeeValues = Partial<Record<CommercialFeeKey, number | null>>;

/** Pick the commercial keys present on a record (a zero fee is kept). */
export function extractCommercialFees(record: Record<string, unknown>): CommercialFeeValues {
  const out: CommercialFeeValues = {};
  for (const key of COMMERCIAL_FEE_KEYS) {
    if (key in record) out[key] = (record[key] as number | null) ?? null;
  }
  return out;
}

/** A copy of the record with every commercial key removed (all roles). */
export function stripCommercialFees<T extends Record<string, unknown>>(record: T): T {
  const out: Record<string, unknown> = { ...record };
  for (const key of COMMERCIAL_FEE_KEYS) delete out[key];
  return out as T;
}
