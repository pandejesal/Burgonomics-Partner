import type { OrderPaymentInfo } from "@/features/orders/models";

/**
 * The board's payment vocabulary, in one place.
 *
 * The OMS payment filter used to hardcode three options (`upi`, `card`,
 * `online`) and labelled `online` as "NET BANKING". Every `razorpay` doc
 * buckets under `online`, so that option filtered every gateway payment while
 * claiming to filter net banking, and cash/COD/wallet/netbanking/unknown rows
 * were unreachable by any option. The labels and options below are derived from
 * the same method union the rows carry, so a new method cannot silently become
 * unfilterable.
 */
export type BoardPaymentMethod = OrderPaymentInfo["method"];

/** Operator-facing name for every method a row can carry. */
export const PAYMENT_METHOD_LABELS: Record<BoardPaymentMethod, string> = {
  online: "Online Payment",
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  netbanking: "Net Banking",
  wallet: "Wallet",
  cod: "Cash on Delivery",
  unknown: "Method not recorded",
};

export interface PaymentMethodFilterOption {
  /** Filter value; `cash` deliberately covers both cash tenders. */
  value: string;
  label: string;
}

/**
 * Filter options. Every method in `PAYMENT_METHOD_LABELS` is reachable:
 * `cash` covers `cod` (the predicate groups them), the rest are one-to-one.
 * `online` is named for what it is - a gateway payment - never "net banking".
 */
export const PAYMENT_METHOD_FILTER_OPTIONS: readonly PaymentMethodFilterOption[] = [
  { value: "cash", label: "Cash / Cash on Delivery" },
  { value: "online", label: PAYMENT_METHOD_LABELS.online },
  { value: "upi", label: PAYMENT_METHOD_LABELS.upi },
  { value: "card", label: PAYMENT_METHOD_LABELS.card },
  { value: "netbanking", label: PAYMENT_METHOD_LABELS.netbanking },
  { value: "wallet", label: PAYMENT_METHOD_LABELS.wallet },
  { value: "unknown", label: PAYMENT_METHOD_LABELS.unknown },
];

/**
 * Does a row's method belong to the selected filter? `all` matches everything;
 * `cash` groups the two cash tenders (`cash`, `cod`) because an operator
 * counting the drawer does not care which writer stamped the doc.
 */
export function paymentMethodMatchesFilter(
  method: string | null | undefined,
  filter: string | null | undefined,
): boolean {
  if (!filter || filter === "all") return true;
  const value = typeof method === "string" ? method : "";
  if (filter === "cash") return value === "cash" || value === "cod";
  return value === filter;
}
