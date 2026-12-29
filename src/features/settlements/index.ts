import type { UserRole } from '@/types';
import { istMonthKey, istMonthLabel, previousIstMonthKey } from '@/utils/analyticsMath';

/**
 * Franchise settlement screen: policy, display maths and ordering (owner
 * decision: franchise collection model, 2026-12).
 *
 * Every outlet is franchise-owned and every online rupee is collected centrally
 * by the brand. One statement per branch per Asia/Kolkata calendar month
 * settles that month:
 *
 *   net payable = online net (collected - refunds)
 *                 - customer-paid courier fee (retained by the brand)
 *                 - online commission (5% of pre-GST net food)
 *                 - 18% GST on that online commission
 *                 - gateway fee (2.36% of online net after refunds, charged to the branch)
 *                 - cash & counter UPI commission (5% of pre-GST cash and counter-UPI food)
 *                 - 18% GST on that commission
 *
 * Cash and counter-UPI (branch walk-in UPI) sales stay at the outlet, but the
 * confirmed owner model (confirmed by Aditya Dave on 2026-12-07) charges 5% commission
 * plus 18% GST on completed cash AND counter-UPI sales, billed in the same
 * month-end statement. The courier fee on a completed cash delivery is recovered
 * separately because the brand paid the courier.
 * The ₹2,500/month flat fee and Razorpay Route per-order payouts are both
 * RETIRED; this month-end statement is the only settlement path.
 *
 * The server computes every amount; this module only *presents* it. There is no
 * arithmetic here that could disagree with the stored statement.
 */

/** One payment record appended by "mark as paid" (cash evidence, not a transfer). */
export interface SettlementPaymentRecord {
  paidAtMs: number;
  reference: string;
  recordedBy: string;
  recordedByEmail: string | null;
  note: string | null;
  /** The signed net this payment settled (a part payout is smaller than the balance). */
  settledNetPaise?: number;
}

/**
 * Stored statement shape (`branch_settlements/{branchId}_{monthKey}_v00N`).
 * Only the fields the screen renders are typed; extra server fields pass
 * through untouched.
 */
export interface SettlementStatement {
  id: string;
  branchId: string;
  branchName: string;
  monthKey: string;
  version: number;
  currency: 'INR';
  onlineCollectedPaise: number;
  onlineRefundedPaise: number;
  onlineNetPaise: number;
  /** Customer-paid delivery fees retained by the brand. */
  courierFeePaise?: number;
  /** Courier fee recovered from completed cash orders (the brand paid the courier). */
  cashCourierFeePaise?: number;
  /** 5% brand commission on the pre-GST net food. */
  brandCommissionPaise?: number;
  /** 18% GST on the commission. */
  brandCommissionGstPaise?: number;
  /**
   * Online commission total (`brandCommissionPaise` + `brandCommissionGstPaise`).
   * A legacy statement carries only this; never add it to the stored split.
   */
  platformFeePaise: number;
  /** 2.36% Razorpay gateway fee on online net after refunds, charged to the branch. */
  gatewayFeePaise?: number;
  /** Pre-GST cash + counter-UPI food value the cash commission is charged on. */
  cashCommissionBasePaise?: number;
  /** 5% commission on pre-GST cash and counter-UPI sales (a separate branch-held line). */
  cashCommissionPaise?: number;
  /** 18% GST on that cash & counter UPI commission. */
  cashCommissionGstPaise?: number;
  /** Cash & counter UPI commission + its GST as the server stored it (never re-derived). */
  cashCommissionTotalPaise?: number;
  /** Courier quote the brand absorbed on free-delivery orders. */
  deliverySubsidyPaise?: number;
  onlineOrders: number;
  /** Gross cash collected by the branch; its 5% + GST commission is billed in the statement. */
  cashCollectedPaise: number;
  /** COD cash handed back to customers from the drawer. Missing on legacy statements (= 0). */
  cashRefundedTotalPaise?: number;
  cashOrders: number;
  cashPendingOrders: number;
  /** Walk-in counter UPI the branch took itself: reported apart from cash. */
  branchUpiCollectedPaise?: number;
  branchUpiOrders?: number;
  /** Signed change against the previous version of the same month. */
  netAdjustmentPaise?: number;
  /** Online captures still pending brand review: they block this month. */
  unresolvedCaptures?: number;
  /** Negative or zero net means the branch owes the brand. */
  netPayablePaise: number;
  branchOwes: boolean;
  outstandingPaise?: number;
  ledgerSchema?: number;
  current?: boolean;
  complete?: boolean;
  feeApplicable: boolean;
  feeApplicableReason?: string;
  feeNote?: string;
  paidStatus: 'unpaid' | 'paid';
  paidAtMs: number | null;
  paymentReference: string | null;
  payments: SettlementPaymentRecord[];
  generatedAtMs: number;
  generatedBy?: string;
  assumptionsVersion?: string;
  ordersTruncated?: boolean;
  notes?: string[];
}

/** Month filter selection: a closed `YYYY-MM` month. */
export interface SettlementMonthOption {
  monthKey: string;
  label: string;
}

/** Roles the route policy admits (mirrors the server's read scope). */
const SETTLEMENT_READ_ROLES: UserRole[] = ['brand_owner', 'developer', 'branch_owner'];

/** Roles that may generate a month or record a payment (server: brand only). */
const SETTLEMENT_WRITE_ROLES: UserRole[] = ['brand_owner', 'developer'];

/** Roles that see every branch; everyone else sees their own branches only. */
const BRAND_WIDE_ROLES: UserRole[] = ['brand_owner', 'developer'];

/** Documentation shown beside the fee line, mirroring the server's note. */
export const SETTLEMENT_FEE_EXPLAINER =
  'Online commission: 5% of the pre-GST online food value plus 18% GST on the commission, ' +
  'deducted from the online money collected centrally; the 2.36% payment-gateway fee is ' +
  'charged to the branch on online net after refunds. Customer-paid courier fees stay with ' +
  'the brand; free-delivery courier costs are the brand’s. Cash and counter-UPI (branch ' +
  'walk-in UPI) money stays with the branch, but completed cash and counter-UPI sales carry ' +
  'a 5% commission plus 18% GST on it, billed in this month-end statement; the courier fee ' +
  'on a completed cash delivery is recovered separately. Confirmed model ' +
  '(confirmed by Aditya Dave on 2026-12-07).';

/** True when the role may open the Settlements screen at all. */
export function canReadSettlements(role: UserRole | undefined): boolean {
  return !!role && SETTLEMENT_READ_ROLES.includes(role);
}

/** True when the role sees every branch rather than only its own. */
export function seesEveryBranch(role: UserRole | undefined): boolean {
  return !!role && BRAND_WIDE_ROLES.includes(role);
}

/** Generating (or regenerating) a month is an owner/brand action. */
export function canGenerateSettlement(role: UserRole | undefined): boolean {
  return !!role && SETTLEMENT_WRITE_ROLES.includes(role);
}

/** "Mark as paid" records evidence; only owner/brand may do it. */
export function canRecordSettlementPayment(role: UserRole | undefined): boolean {
  return !!role && SETTLEMENT_WRITE_ROLES.includes(role);
}

/**
 * The closed months a picker may offer, newest first. The running month is
 * never offered: it has not closed, so the server would refuse it.
 */
export function settlementMonthKeys(
  count = 12,
  now: Date = new Date(),
): string[] {
  const currentKey = istMonthKey(now) || istMonthKey(Date.now());
  if (!currentKey) return [];
  const wanted = Math.max(1, Math.floor(Number(count) || 0));
  const keys: string[] = [];
  let cursor = previousIstMonthKey(currentKey);
  while (keys.length < wanted && cursor) {
    keys.push(cursor);
    cursor = previousIstMonthKey(cursor);
  }
  return keys;
}

/** Picker options with human labels ("November 2026"). */
export function settlementMonthOptions(
  count = 12,
  now: Date = new Date(),
): SettlementMonthOption[] {
  return settlementMonthKeys(count, now).map((monthKey) => ({
    monthKey,
    label: istMonthLabel(monthKey),
  }));
}

/** The month an operator most likely wants: the last closed one. */
export function defaultSettlementMonth(now: Date = new Date()): string {
  return settlementMonthKeys(1, now)[0] ?? '';
}

/**
 * `₹` formatting for statement amounts. Paise in, and the paise are KEPT when
 * the amount has any (E6, session 20261129): the payment form on the same screen
 * shows the exact balance (e.g. ₹1,234.56), so rounding a row to ₹1,235 made the
 * two disagree and copying the row value into the form overstated the payment.
 * A whole-rupee amount still renders without a decimal tail. A negative amount
 * keeps its sign (the branch owes money). `null`/`undefined` render as an em
 * dash so a missing value never reads as a zero balance.
 */
export function settlementMoney(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '—';
  const value = Number(paise);
  if (!Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  const rupees = Math.abs(value) / 100;
  const hasPaise = Math.round(Math.abs(value)) % 100 !== 0;
  const formatted = rupees.toLocaleString('en-IN', {
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `${sign}₹${formatted}`;
}

/** Date label for a stored epoch-ms instant, in IST. */
export function settlementDateLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  const date = new Date(Number(ms));
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** Who owes whom, in words, instead of asking the reader to parse a minus. */
export function settlementNetLabel(statement: SettlementStatement): string {
  const net = settlementOutstanding(statement);
  if (net === null) return 'Payment blocked';
  if (net === 0) return 'Settled to zero';
  if (net < 0) {
    // A negative outstanding is only "branch owes brand" when the SERVER says
    // the net payable itself was negative. Otherwise the brand has already paid
    // more than the revised net (a regeneration/refund) and must collect back.
    return statement.branchOwes === true ? 'Branch owes brand' : 'Collect-back';
  }
  return 'Payable to branch';
}

export function settlementOutstanding(statement: SettlementStatement): number | null {
  // Strict cutover gate: a legacy row (no ledger schema) is NEVER payable, even
  // when it carries an old `netPayablePaise`. Only a signed outstanding from a
  // current, complete ledger-schema-1 statement is actionable.
  const amount = statement.outstandingPaise;
  const actionable = statement.ledgerSchema === 1 &&
    statement.current === true &&
    statement.complete === true &&
    statement.ordersTruncated !== true &&
    typeof amount === 'number' && Number.isSafeInteger(amount);
  return actionable ? amount : null;
}

/** Paid state with the reference once money has been recorded. */
export function settlementPaidLabel(statement: SettlementStatement): string {
  const outstanding = settlementOutstanding(statement);
  if (outstanding === null) return 'Blocked';
  if (outstanding !== 0) {
    // A residual is never hidden behind a "Paid" badge: a part payment says so.
    return statement.payments?.length
      ? `Part-settled · ${settlementMoney(Math.abs(outstanding))} ${outstanding < 0 ? 'owed to brand' : 'still owed'}`
      : 'Unpaid';
  }
  if (statement.paidStatus !== 'paid') return 'Settled to zero';
  const reference = String(statement.paymentReference ?? '').trim();
  return reference ? `Paid · ${reference}` : 'Paid';
}

/**
 * The amount the branch owes, as a positive figure, or 0 when it is owed
 * money. `null` when the statement is blocked/unknown — never a fake ₹0,
 * which would read as "branch owes brand ₹0" for a month that cannot be paid.
 */
export function settlementAmountDue(statement: SettlementStatement): number | null {
  const net = settlementOutstanding(statement);
  if (net === null) return null;
  return net < 0 ? Math.abs(net) : 0;
}

/** True when a statement carries a note worth surfacing (truncated scan, fee fallback). */
export function settlementHasWarnings(statement: SettlementStatement): boolean {
  return statement?.ordersTruncated === true || (statement?.notes?.length ?? 0) > 0;
}

/**
 * Display ordering: the branches that owe the brand first (those need action),
 * then the rest by branch name. Also keeps one row per branch — the newest
 * version — so a duplicate from the server can never render a branch twice.
 */
export function sortStatementsForDisplay(
  statements: readonly SettlementStatement[],
): SettlementStatement[] {
  const newest = new Map<string, SettlementStatement>();
  for (const statement of statements || []) {
    if (!statement?.branchId) continue;
    const held = newest.get(statement.branchId);
    if (!held || Number(statement.version) > Number(held.version)) {
      newest.set(statement.branchId, statement);
    }
  }
  return [...newest.values()].sort((a, b) => {
    // Display order keeps the historical net key; only the payout surface
    // switches to signed outstanding.
    const owingA = Number(a.netPayablePaise) < 0 ? 0 : 1;
    const owingB = Number(b.netPayablePaise) < 0 ? 0 : 1;
    if (owingA !== owingB) return owingA - owingB;
    return String(a.branchName || a.branchId).localeCompare(
      String(b.branchName || b.branchId),
    );
  });
}

/** Totals across the visible statements (controller view only). */
export interface SettlementTotals {
  /** Outstanding-based: a part-paid month counts only what is still owed. */
  netPayablePaise: number;
  /** `platformFeePaise` as stored (already commission + GST — never add it to them). */
  feePaise: number;
  /** 5% brand commission on pre-GST net food, summed from the stored split. */
  brandCommissionPaise: number;
  /** 18% GST on that commission, summed from the stored split. */
  brandCommissionGstPaise: number;
  /** 2.36% gateway fee charged to the branches, summed as stored (missing = 0). */
  gatewayFeePaise: number;
  /** Pre-GST cash + counter-UPI food the cash commission is charged on, summed as stored. */
  cashCommissionBasePaise: number;
  /** 5% commission on completed cash and counter-UPI sales, summed as stored (missing = 0). */
  cashCommissionPaise: number;
  /** 18% GST on that cash & counter UPI commission, summed as stored (missing = 0). */
  cashCommissionGstPaise: number;
  /** Cash & counter UPI commission + GST as stored: display only, never re-deducted or re-added. */
  cashCommissionTotalPaise: number;
  /** Customer-paid courier fees the brand retained, summed as stored. */
  courierFeePaise: number;
  /** Courier fees recovered on completed cash orders, summed as stored. */
  cashCourierFeePaise: number;
  onlineCollectedPaise: number;
  onlineRefundedPaise: number;
  onlineNetPaise: number;
  cashCollectedPaise: number;
  branchUpiCollectedPaise: number;
  payableToBranchesPaise: number;
  owesBrandPaise: number;
  /** Blocked statements excluded from both figures above (outstanding unknown). */
  blockedCount: number;
  /** Sum of positive stored `netPayablePaise` over blocked statements. */
  blockedPayablePaise: number;
  /** Sum of negative stored `netPayablePaise` magnitudes over blocked statements. */
  blockedOwesBrandPaise: number;
  /** Signed sum of stored `netPayablePaise` over blocked statements. */
  blockedNetPayablePaise: number;
  unpaidCount: number;
  paidCount: number;
  branchCount: number;
}

/** A stored paise field, with a missing/legacy field counting as zero. */
const storedPaise = (value: number | null | undefined): number => {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
};

export function settlementTotals(
  statements: readonly SettlementStatement[],
): SettlementTotals {
  const rows = sortStatementsForDisplay(statements);
  return rows.reduce<SettlementTotals>(
    (acc, statement) => {
      const actionableOutstanding = settlementOutstanding(statement);
      const outstanding = actionableOutstanding ?? 0;
      acc.netPayablePaise += outstanding;
      // Stored total wins when present; a split-only statement (no stored
      // platform fee) contributes commission + GST instead of a fake zero.
      // Never add the split on top of a stored total (double-count).
      const storedPlatformFee = Number(statement.platformFeePaise);
      acc.feePaise += Number.isFinite(storedPlatformFee) && statement.platformFeePaise !== undefined && statement.platformFeePaise !== null
        ? storedPlatformFee
        : storedPaise(statement.brandCommissionPaise) + storedPaise(statement.brandCommissionGstPaise);
      acc.brandCommissionPaise += storedPaise(statement.brandCommissionPaise);
      acc.brandCommissionGstPaise += storedPaise(statement.brandCommissionGstPaise);
      // Confirmed model (2026-12-07): the server already folded the gateway
      // fee and the cash commission into `netPayablePaise`/`outstandingPaise`.
      // Summing them here is display-only — nothing re-deducts them.
      acc.gatewayFeePaise += storedPaise(statement.gatewayFeePaise);
      acc.cashCommissionBasePaise += storedPaise(statement.cashCommissionBasePaise);
      acc.cashCommissionPaise += storedPaise(statement.cashCommissionPaise);
      acc.cashCommissionGstPaise += storedPaise(statement.cashCommissionGstPaise);
      // Same rule for the cash total: stored total when present, otherwise
      // the stored split — a split-only statement must not total to ₹0, and
      // a statement carrying both must never be counted twice.
      acc.cashCommissionTotalPaise +=
        typeof statement.cashCommissionTotalPaise === 'number' &&
        Number.isFinite(statement.cashCommissionTotalPaise)
          ? statement.cashCommissionTotalPaise
          : storedPaise(statement.cashCommissionPaise) +
            storedPaise(statement.cashCommissionGstPaise);
      acc.courierFeePaise += storedPaise(statement.courierFeePaise);
      acc.cashCourierFeePaise += storedPaise(statement.cashCourierFeePaise);
      acc.onlineCollectedPaise += Number(statement.onlineCollectedPaise) || 0;
      acc.onlineRefundedPaise += Number(statement.onlineRefundedPaise) || 0;
      acc.onlineNetPaise += Number(statement.onlineNetPaise) || 0;
      acc.cashCollectedPaise += Number(statement.cashCollectedPaise) || 0;
      acc.branchUpiCollectedPaise += Number(statement.branchUpiCollectedPaise) || 0;
      // Payable and collect-back stay separate figures: netting them hides both
      // the money to fund and the money to recover. A blocked statement is in
      // neither: its outstanding is unknown, so its stored net is summed into
      // the blocked figures for the footer warning instead of vanishing.
      if (actionableOutstanding === null) {
        const blockedNet = Number.isFinite(Number(statement.netPayablePaise))
          ? Number(statement.netPayablePaise)
          : storedPaise(statement.outstandingPaise);
        acc.blockedCount += 1;
        acc.blockedNetPayablePaise += blockedNet;
        if (blockedNet < 0) acc.blockedOwesBrandPaise += Math.abs(blockedNet);
        else acc.blockedPayablePaise += blockedNet;
      } else if (outstanding < 0) acc.owesBrandPaise += Math.abs(outstanding);
      else acc.payableToBranchesPaise += outstanding;
      // A BLOCKED statement's outstanding is unknown: it can never be "paid",
      // even when its stored paidStatus says so (a coerced 0 made it count as
      // settled while its money was missing from the headline).
      // Nothing outstanding means the branch owes nothing: count it SETTLED even
      // when no payment record stamped paidStatus (a zero-net statement is shown
      // as "Settled to zero" on the row). Counting it unpaid sent operators after
      // branches that owe nothing.
      if (actionableOutstanding !== null && outstanding === 0) acc.paidCount += 1;
      else acc.unpaidCount += 1;
      acc.branchCount += 1;
      return acc;
    },
    {
      netPayablePaise: 0,
      feePaise: 0,
      brandCommissionPaise: 0,
      brandCommissionGstPaise: 0,
      gatewayFeePaise: 0,
      cashCommissionBasePaise: 0,
      cashCommissionPaise: 0,
      cashCommissionGstPaise: 0,
      cashCommissionTotalPaise: 0,
      courierFeePaise: 0,
      cashCourierFeePaise: 0,
      onlineCollectedPaise: 0,
      onlineRefundedPaise: 0,
      onlineNetPaise: 0,
      cashCollectedPaise: 0,
      branchUpiCollectedPaise: 0,
      payableToBranchesPaise: 0,
      owesBrandPaise: 0,
      blockedCount: 0,
      blockedPayablePaise: 0,
      blockedOwesBrandPaise: 0,
      blockedNetPayablePaise: 0,
      unpaidCount: 0,
      paidCount: 0,
      branchCount: 0,
    },
  );
}
