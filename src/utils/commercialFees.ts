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

/**
 * Documented business default (owner decision 1 Nov 2026): an absent fee
 * means ₹2,500; 0 means no fee. This is the standing rule, not an invented
 * number — but it is only ever SHOWN to brand roles.
 */
export const DEFAULT_MONTHLY_FEE = 2500;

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

/**
 * The statement fee for one branch. Scoped roles never see a fee value —
 * `null` renders as the neutral placeholder, never a false 0. Brand roles
 * get the server ledger first, then `branch_secrets`, then the documented
 * default. A zero fee anywhere wins over every fallback (it means "no fee").
 */
export function statementFeeForBranch(input: {
  canViewFees: boolean;
  ledgerFee: number | null;
  secretsFee: number | null | undefined;
}): number | null {
  if (!input.canViewFees) return null;
  if (input.ledgerFee != null) return input.ledgerFee;
  if (input.secretsFee != null) return input.secretsFee;
  return DEFAULT_MONTHLY_FEE;
}
