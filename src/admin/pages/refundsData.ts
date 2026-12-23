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
    // The server marks machine-cut cancellation refunds, which only
    // brand/support may dispose; absent on older backends.
    ...(row.requiresBrandDispose === true ? { requiresBrandDispose: true } : {}),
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

export interface LoadRefundsParams extends ListRefundsRequest {
  /**
   * Safety bound on pages followed in one load (default 10). Hitting it sets
   * `truncated` and preserves `nextCursor` so the caller can resume — a
   * truncated window must never be presented as the complete ledger.
   */
  maxPages?: number;
}

export interface LoadRefundsResult {
  refunds: RefundDetails[];
  /** Resume cursor when `truncated`, otherwise null. */
  nextCursor: string | null;
  /** True when more server rows exist beyond what this load returned. */
  truncated: boolean;
  pagesFetched: number;
}

const DEFAULT_PAGE_LIMIT = 200;
const DEFAULT_MAX_PAGES = 10;

/**
 * Fetch the caller's branch-scoped ledger, following server pagination until
 * the ledger is exhausted or `maxPages` is hit. `branchId` is intentionally
 * not sent by the console by default: the server already restricts branch
 * sessions to their own orders and a single-branch filter would hide rows
 * for multi-branch staff.
 */
export async function loadRefundsFromServer(
  params: LoadRefundsParams = { limit: DEFAULT_PAGE_LIMIT },
): Promise<LoadRefundsResult> {
  const pageLimit = params.limit ?? DEFAULT_PAGE_LIMIT;
  const maxPages =
    typeof params.maxPages === "number" && Number.isSafeInteger(params.maxPages) && params.maxPages > 0
      ? params.maxPages
      : DEFAULT_MAX_PAGES;
  const { maxPages: _maxPages, ...wireBase } = params;

  const refunds: RefundDetails[] = [];
  const seenIds = new Set<string>();
  let cursor: string | undefined = params.cursor;
  let pagesFetched = 0;
  let nextCursor: string | null = null;
  let truncated = false;

  while (pagesFetched < maxPages) {
    const pageParams: ListRefundsRequest = cursor
      ? { ...wireBase, limit: pageLimit, cursor }
      : { ...wireBase, limit: pageLimit };
    const result = await partnerFunctionsApi.listRefunds(pageParams);
    pagesFetched += 1;
    const rows = (Array.isArray(result?.refunds) ? result.refunds : []).filter(
      (row) => !!row && typeof row === "object",
    );
    for (const row of rows) {
      const mapped = mapListedRefund(row);
      if (mapped.id && seenIds.has(mapped.id)) continue;
      if (mapped.id) seenIds.add(mapped.id);
      refunds.push(mapped);
    }

    const serverCursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : null;
    if (result?.nextCursor === null) {
      nextCursor = null;
      truncated = false;
      break;
    }
    if (!serverCursor) {
      // Older backend sent no paging signal: a full page may be a truncated
      // window, so disclose instead of claiming completeness.
      truncated = rows.length >= pageLimit;
      nextCursor = null;
      break;
    }
    if (serverCursor === cursor) {
      // Server repeated its cursor — stop rather than loop forever.
      truncated = true;
      nextCursor = serverCursor;
      break;
    }
    cursor = serverCursor;
    nextCursor = serverCursor;
    truncated = true;
    if (pagesFetched >= maxPages) break;
  }
  if (!truncated) nextCursor = null;

  return { refunds, nextCursor, truncated, pagesFetched };
}
