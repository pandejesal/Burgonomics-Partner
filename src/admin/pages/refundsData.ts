import {
  partnerFunctionsApi,
  type ListedRefundRow,
  type ListRefundsRequest,
} from "@/services/partnerFunctionsApi";
import type { RefundDetails, RefundStatus } from "./paymentsData";

/**
 * Server-ledger projection for the refunds console.
 *
 * `POST /refunds/list` is the ONLY read path: `refunds` is brand-only in
 * Firestore rules, so a branch till cannot subscribe to that collection. The
 * server also omits every gateway/payment id, so the mapped row can never
 * render a transaction link or an enabled gateway release control.
 */
const CANONICAL_STATUSES: readonly RefundStatus[] = [
  "PENDING",
  "COMPLETED",
  "FAILED",
  "REJECTED",
  "WITHDRAWN",
  "UNKNOWN",
];

function text(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function paise(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

/** Unrecognized statuses stay quarantined instead of being guessed. */
function status(value: unknown): RefundStatus {
  const candidate = text(value).toUpperCase();
  return CANONICAL_STATUSES.find((allowed) => allowed === candidate) ?? "UNKNOWN";
}

/** Map one server row into the row model the existing actions/renderer use. */
export function mapListedRefund(row: ListedRefundRow): RefundDetails {
  const counterReturn = row.counterReturn;
  return {
    id: text(row.id),
    orderId: text(row.orderId),
    branchId: text(row.branchId) || null,
    status: status(row.status),
    amountPaise: paise(row.amountPaise),
    reason: text(row.reason),
    createdAt: text(row.createdAt) || "Unknown",
    // Fields the endpoint never sends stay explicitly empty/absent. The UI's
    // "Unknown Customer/Store/Processor" and "No Gateway Txn ID" fallbacks are
    // truthful; nothing here invents a name, id, source or timestamp.
    paymentId: "",
    customerName: "",
    storeName: "",
    processedBy: "",
    gatewayStatus: text(row.gatewayStatus),
    channel: text(row.channel) || null,
    settlementMethod: text(row.settlementMethod) || null,
    completedAt: null,
    source: null,
    detail: null,
    withdrawReason: null,
    supersededBy: null,
    ...(counterReturn
      ? {
          counterReturn: {
            returnedPaise: paise(counterReturn.returnedPaise) ?? 0,
            outstandingBeforePaise: paise(counterReturn.outstandingBeforePaise) ?? 0,
            outstandingPaise: paise(counterReturn.outstandingPaise) ?? 0,
            fullyReturned: counterReturn.fullyReturned === true,
            ...(counterReturn.returnMethod === 'upi' || counterReturn.returnMethod === 'cash'
              ? { returnMethod: counterReturn.returnMethod }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * Fetch the caller's branch-scoped ledger. `branchId` is intentionally not
 * sent by the console: the server already restricts branch sessions to their
 * own orders and a single-branch filter would hide rows for multi-branch staff.
 */
export async function loadRefundsFromServer(
  params: ListRefundsRequest = { limit: 200 },
): Promise<RefundDetails[]> {
  const result = await partnerFunctionsApi.listRefunds(params);
  const rows = Array.isArray(result?.refunds) ? result.refunds : [];
  return rows.filter((row) => !!row && typeof row === "object").map(mapListedRefund);
}
