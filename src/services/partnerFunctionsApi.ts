/**
 * Partner Cloud Functions API Gateway
 * Authoritative HTTP client connecting Partner POS directly to Firebase Cloud Functions v2.
 */
import { auth } from "@/config/firebase";
import { requireConfiguredEnv } from "@/core/config/env";
import { orderStatusWriteErrorMessage } from "@/utils/orderErrors";
import { validateRefundRequestId } from "@/utils/refundRequestIdentity";
// Type-only: the stored statement shape lives with the settlements feature, so
// the API layer and the screen can never drift apart. No runtime import cycle.
import type { SettlementStatement } from "@/features/settlements";

export interface ApiRequestOptions {
  /** Timeout in ms (default 20 000 for general, 30 000 for porter book/rebook). */
  timeoutMs?: number;
  /** Max retries on transient failures (default 1 — total 2 attempts). */
  retries?: number;
  /** Stable idempotency key; auto-generated per call when omitted. */
  idempotencyKey?: string;
  /**
   * `text` reads the success body as a string and returns `{ text, filename }`
   * instead of parsing JSON. Used by the settlement CSV download, whose 200
   * body is a text/csv attachment — parsing it as JSON would fail on a success.
   */
  responseFormat?: "json" | "text";
}

export interface CaptureRecoveryIssue {
  id: string;
  orderId: string;
  paymentId: string;
  status: "open" | "conflict" | "resolved";
  providerStatus?: string;
  createdMonthKey?: string;
  conflict?: {
    manualMonthKey: string;
    webhookMonthKey: string;
    manualAtMs: number;
    webhookAtMs: number;
  };
  pendingRegeneration?: { months: string[] };
}

/** Options exposed to public callers (book/rebook). Timeout defaults to 30 000. */
export interface ApiOptions {
  timeoutMs?: number;
  idempotencyKey?: string;
}

// ── Multi-provider dispatch (delivery_routing.md DR1–DR11) ──────────────────

export type DispatchProviderId = "borzo" | "shadowfax" | "porter";

/** Display label for a dispatch provider id (unknown ids read as "Courier"). */
export function dispatchProviderLabel(provider?: string | null): string {
  return provider === "borzo"
    ? "Borzo"
    : provider === "shadowfax"
      ? "Shadowfax"
      : provider === "porter"
        ? "Porter"
        : "Courier";
}

/** One provider's quote verdict — never silently dropped (DR2/DR3). */
export interface DispatchProviderOutcome {
  provider: DispatchProviderId;
  outcome: "ok" | "not_serviced" | "transient_failure";
  fare?: number;
  distanceKm?: number;
  pickupEtaMinutes?: number;
  quoteId?: string;
  source?: string;
  expiresAt?: number;
  error?: string;
}

/**
 * POST /dispatch/quote 200 body. When serviceable:false the address is out
 * of the 8km zone (winner/providers/estimatedFare are absent); when
 * serviceable:true the winner is the cheapest provider and the flattened
 * estimated* fields mirror the winner for back-compat with the old Porter
 * quote shape.
 */
export interface DispatchQuoteResult {
  serviceable: boolean;
  reason?: string;
  distanceKm?: number;
  servicedRadiusKm?: number;
  message?: string;
  winner?: DispatchProviderId;
  providers?: DispatchProviderOutcome[];
  estimatedFare?: number;
  estimatedDistanceKm?: number;
  estimatedPickupMinutes?: number;
  quoteId?: string;
  vehicleType?: string;
  source?: string;
  quotedAt?: number;
  expiresAt?: number;
  validForSeconds?: number;
}

/**
 * DR7 fare-confirm gate returned with HTTP 200 from /dispatch/book or
 * /dispatch/rebook. Staff must approve `newFare` before anything books.
 */
export interface DispatchFareConfirm {
  provider: DispatchProviderId;
  /**
   * The fare staff last saw. `null` when the server has no recorded baseline
   * (a rebook with no persisted quote) — the gate then asks staff to approve
   * the fresh fare outright; callers must not render it as ₹0.
   */
  quotedFare: number | null;
  newFare: number;
  delta: number;
  threshold: number;
  message?: string;
}

/** DR8 manual lane returned with HTTP 200 from /dispatch/book. */
export interface DispatchManualLane {
  instructions: string;
  pasteEndpoint?: string;
}

/**
 * POST /dispatch/book|rebook body. Exactly one of: a booked result,
 * needsFareConfirm (200), manual_action_required (200), reused summary, or
 * a 202 in-progress body ({error, retryAfterMs} — returned as a resolved
 * value because 202 is an ok fetch status).
 */
export interface DispatchBookResult {
  provider?: DispatchProviderId;
  providerOrderId?: string;
  riderName?: string | null;
  riderPhone?: string | null;
  riderVehicleNumber?: string | null;
  trackingUrl?: string;
  status?: string;
  source?: string;
  reused?: boolean;
  orderId?: string;
  attempts?: Array<{
    provider: DispatchProviderId;
    outcome: string;
    error?: string;
    at: number;
  }>;
  failover?: {
    from: DispatchProviderId;
    to: DispatchProviderId;
    cheapestProvider: DispatchProviderId;
  };
  needsFareConfirm?: boolean;
  quotedFare?: number;
  newFare?: number;
  delta?: number;
  threshold?: number;
  confirmEndpoint?: string;
  manual_action_required?: boolean;
  instructions?: string;
  pasteEndpoint?: string;
  message?: string;
  /** 202 in-progress marker (ok-status body, not an exception). */
  error?: string;
  retryAfterMs?: number;
}

/** POST /dispatch/porter-manual 200 body. */
export interface DispatchManualBookingResult {
  success?: boolean;
  reused?: boolean;
  provider: DispatchProviderId;
  orderId: string;
  porterOrderId: string;
  trackingUrl?: string | null;
  status?: string;
  source?: string;
}

/** The two truths a staff member can assert about an ambiguous KOT print. */
export type PetpoojaKotResolution = "printed" | "retry";

/**
 * POST /petpooja/resolveKot 200 body (orderPush.ts:1234-1241).
 * `pushed` is set only for the caller that sent the one fresh push; `reused`
 * means this press changed nothing because the resolution was already handled.
 */
export interface ResolvePetpoojaKotResult {
  resolved: PetpoojaKotResolution;
  orderId: string;
  pushed?: boolean;
  reused?: boolean;
}

/** POST /dispatch/cancel 200 body. */ export interface DispatchCancelResult {
  success?: boolean;
  orderId?: string;
  provider?: DispatchProviderId | null;
  providerCancel?: string;
  message?: string;
  /** Durable record of the local release (dispatch.cancelPending.ts). */
  pendingCancel?: PendingDispatchCancelSummary;
  /** Present for providers we cannot cancel ourselves. */
  staffActionRequired?: string;
}

/**
 * The serialisable copy the server puts on the order and in its 409 bodies
 * (`pendingCancelSummary`, dispatch.cancelPending.ts:105-116). Timestamps stay
 * off the wire summary — only the fields the UI acts on are here.
 */
export interface PendingDispatchCancelSummary {
  provider: DispatchProviderId | null;
  providerOrderId: string | null;
  reason: string;
  state: "pending" | "manual_required" | "dead_lettered" | "confirmed";
  requestedBy: string | null;
  attempts: number;
  lastError: string | null;
  staffActionRequired: string | null;
}

/** POST /dispatch/cancel/confirm 200 body (dispatch.router.ts:2242-2249). */
export interface DispatchCancelConfirmResult {
  success: boolean;
  orderId: string;
  provider: DispatchProviderId | null;
  providerOrderId: string | null;
  pendingCancel: PendingDispatchCancelSummary;
  /** True when the record was already confirmed (no rewrite of who/when). */
  reused: boolean;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const PORTER_TIMEOUT_MS = 30_000;
/**
 * Petpooja catalog pulls (POST /petpooja/syncMenu) page the whole POS menu
 * server-side. The deployed `api` function has a hard 60 s timeout
 * (`functions/src/index.ts` timeoutSeconds: 60); waiting 120 s only left the
 * UI hanging after the platform had already killed the request. Sync still
 * runs with retries: 0, and this ceiling matches the server timeout.
 */
export const PETPOOJA_SYNC_TIMEOUT_MS = 60_000;
const RETRY_BACKOFF_MS = 500;
const RETRYABLE_STATUSES = new Set([408, 429, 502, 503, 504]);

/**
 * Parse a `Retry-After` header (delta-seconds or HTTP-date) into a bounded
 * delay. Unparseable/absent values fall back to the default backoff; the
 * 30s ceiling keeps a hostile/absurd server value from parking the UI.
 */
export function parseRetryAfterMs(
  value: string | null | undefined,
  nowMs: number = Date.now(),
  fallbackMs: number = RETRY_BACKOFF_MS,
): number {
  if (!value) return fallbackMs;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, 30_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(dateMs - nowMs, 30_000));
  }
  return fallbackMs;
}

/**
 * Session-expired signal. A server-side role change/revocation revokes the
 * staff member's refresh tokens, so their held ID token 401s until it ages
 * out. `apiRequest` first retries ONCE with a forced token refresh
 * (`getIdToken(true)`); if that fails or still 401s it dispatches this event
 * (once per uid) so `authStore` can clear the session + caches and the
 * protected routes bounce to /login with `SESSION_EXPIRED_MESSAGE` — instead
 * of every action failing with a bare "Server error 401".
 */
export const SESSION_EXPIRED_EVENT = "partner:session-expired";
export const SESSION_EXPIRED_MESSAGE =
  "Session expired — please sign in again.";

let sessionExpiredNotifiedForUid: string | null = null;

/** Emit the session-expired signal once per uid (concurrent 401s dedupe). */
export function notifySessionExpired(uid?: string | null): void {
  const key = uid ?? auth.currentUser?.uid ?? "";
  if (sessionExpiredNotifiedForUid === key) return;
  sessionExpiredNotifiedForUid = key;
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(SESSION_EXPIRED_EVENT, {
        detail: {
          message: SESSION_EXPIRED_MESSAGE,
          // The uid whose request actually received the terminal 401: the
          // store uses it to refuse expiring a newer login that replaced this
          // session while the request/refresh was in flight.
          uid: uid ?? auth.currentUser?.uid ?? null,
        },
      }),
    );
  }
}

/** A 200 proves the session is alive again — allow a future expiry to emit. */
function clearSessionExpiredSignal(): void {
  sessionExpiredNotifiedForUid = null;
}

/** Test seam: forget the dedupe key so a fresh expiry can emit again. */
export function __resetSessionExpiredSignalForTests(): void {
  sessionExpiredNotifiedForUid = null;
}

type TokenRefresher = {
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
};

async function forceRefreshIdToken(
  user: TokenRefresher,
): Promise<string | null> {
  try {
    const token = await user.getIdToken(true);
    return token || null;
  } catch {
    return null;
  }
}

/**
 * A typed server refusal. `sendDispatchError` (functions/src/index.ts:902-917)
 * carries machine-readable `code`, and for an unconfirmed courier cancellation
 * also `staffActionRequired` and the `pendingCancel` record — the Partner UI
 * must be able to show the server's own instruction instead of a bare message.
 * Other routes simply have no extras, so every caller that only reads
 * `.message` keeps working.
 */
export interface PricingBreakdown {
  foodSubtotal: number;
  packagingFee: number;
  deliveryFee: number;
  gst: number;
  cgst: number;
  sgst: number;
  discount: number;
  loyaltyDiscount: number;
  grandTotal: number;
  pricingDegraded: boolean;
  split: {
    courierFeePaise: number;
    branchTransferPaise: number;
    totalAmountPaise: number;
  };
}

export interface WalkInReceipt {
  orderId: string;
  replayed: boolean;
  status: { code: "PLACED"; label: string; kind: "upcoming"; terminal: false };
  paymentStatus: "pending";
  totals: PricingBreakdown;
  settlementAvailable: false;
  /**
   * The REAL outlet the server booked this order to (read from
   * `branches/{id}`), plus its id. Optional only for an older backend that
   * predates the field — the till never invents a name in that case.
   */
  branchId?: string;
  branchName?: string;
}

/** The tender actually collected at the till. Cash is the default. */
export type WalkInTender = "cash" | "upi";

export interface CreateWalkInRequest {
  requestId: string;
  branchId: string;
  orderType: "takeaway" | "dinein";
  /** Server hashes this into the order's idempotency identity. */
  tender?: WalkInTender;
  items: Array<{ productId: string; quantity: number }>;
  expectedTotalPaise: number;
  tableNumber?: string;
  notes?: string;
  customerName?: string;
  customerPhone?: string;
}

/**
 * The till's server bill (F4). The same request minus the fields that only make
 * sense when booking: no request id, no confirmed total. Pricing is the
 * server's, so the till never computes a total itself.
 */
export interface WalkInQuoteRequest {
  branchId: string;
  orderType: "takeaway" | "dinein";
  items: Array<{ productId: string; quantity: number }>;
  tableNumber?: string;
  notes?: string;
  customerName?: string;
  customerPhone?: string;
}

export interface WalkInQuote {
  branchId: string;
  branchName: string;
  totals: PricingBreakdown;
}

/** Stored settlement statement (`branch_settlements/{branch}_{month}_v00N`). */
export type SettlementStatementRecord = SettlementStatement;

/** How the money actually reached the customer at the till. */
export type CounterReturnMethod = "upi" | "cash";

/** Server verdict for a till counter return (no gateway money moves). */
export interface MarkCounterReturnResult {
  success: true;
  refundId: string;
  orderId: string;
  returnedPaise: number;
  /** Server-confirmed balance BEFORE this return — the idempotency anchor. */
  outstandingBeforePaise: number;
  outstandingPaise: number;
  fullyReturned: boolean;
  /** Server's own record of the chosen tender — never inferred by the UI. */
  returnMethod: CounterReturnMethod;
}

/** True for the server's "same state, different method" refusal. */
export function isCounterReturnMethodConflict(err: unknown): boolean {
  return (
    err instanceof ApiRequestError &&
    err.status === 409 &&
    err.code === "COUNTER_RETURN_METHOD_CONFLICT"
  );
}

/** Statuses the list endpoint accepts as a filter (its schema enum). */
export type RefundListStatus =
  "PENDING" | "COMPLETED" | "FAILED" | "REJECTED" | "WITHDRAWN";

/**
 * One row of POST /refunds/list. Deliberately has NO gateway/payment id: the
 * server projects the branch-scoped ledger without provider credentials, and a
 * manual till return has no gateway transaction to link to.
 */
export interface ListedRefundRow {
  id: string;
  orderId: string;
  branchId: string | null;
  /** Server display status; an unrecognized stored value becomes UNKNOWN. */
  status: string;
  amountPaise: number | null;
  channel: string | null;
  settlementMethod: string | null;
  gatewayStatus: string;
  reason: string;
  /** ISO string, or "Unknown" when the stored timestamp was unreadable. */
  createdAt: string;
  /** Server-confirmed till receipt — never a claim that a gateway paid out. */
  counterReturn?: {
    outstandingBeforePaise: number;
    returnedPaise: number;
    outstandingPaise: number;
    fullyReturned: boolean;
    /** Present once the server recorded how the customer was paid. */
    returnMethod?: CounterReturnMethod | null;
  };
}

export interface ListRefundsRequest {
  /** Optional filter only — the server re-proves branch scope on every row. */
  branchId?: string;
  status?: RefundListStatus;
  /** Multi-status filter (e.g. actionable PENDING+FAILED). Narrows only. */
  statuses?: RefundListStatus[];
  limit?: number;
  /** Server-issued `nextCursor` from a previous page; omit for page one. */
  cursor?: string;
}

export interface ListRefundsResult {
  refunds: ListedRefundRow[];
  /**
   * Cursor for the next page, or null when the ledger is exhausted. Absent
   * (older backend) means the server gave no paging signal — callers must
   * not present a full page as a complete ledger in that case.
   */
  nextCursor?: string | null;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly staffActionRequired?: string;
  readonly pendingCancel?: PendingDispatchCancelSummary;
  readonly attempts?: unknown;
  readonly providers?: unknown;
  readonly totals?: PricingBreakdown;

  constructor(status: number, body: Record<string, any>, fallback: string) {
    super(typeof body.error === "string" && body.error ? body.error : fallback);
    this.name = "ApiRequestError";
    this.status = status;
    if (typeof body.code === "string" && body.code) this.code = body.code;
    if (
      typeof body.staffActionRequired === "string" &&
      body.staffActionRequired
    ) {
      this.staffActionRequired = body.staffActionRequired;
    }
    if (body.pendingCancel && typeof body.pendingCancel === "object") {
      this.pendingCancel = body.pendingCancel as PendingDispatchCancelSummary;
    }
    if (body.attempts !== undefined) this.attempts = body.attempts;
    if (body.providers !== undefined) this.providers = body.providers;
    if (body.totals && typeof body.totals === "object")
      this.totals = body.totals as PricingBreakdown;
  }
}

function generateIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/**
 * Unambiguous, length-safe key for a counter-return attempt.
 *
 * The refund id is length-prefixed so an id ending in `_<digits>` cannot be
 * confused with the balance field; SHA-256 then bounds the key regardless of
 * how long a valid Firestore document id is. The tender is part of the tuple:
 * a UPI handover and a cash handover at the same balance are distinct attempts,
 * never a replay of one another. Same tuple -> same key on retry.
 */
export async function buildCounterReturnIdempotencyKey(
  refundId: string,
  outstandingBeforePaise: number,
  returnedPaise: number,
  method: CounterReturnMethod,
): Promise<string> {
  const tuple = `counter_return|${refundId.length}|${refundId}|${outstandingBeforePaise}|${returnedPaise}|${method}`;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(
      "Secure hashing unavailable — counter return not submitted.",
    );
  }
  const digest = await subtle.digest(
    "SHA-256",
    new TextEncoder().encode(tuple),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const key = `counter_return_${hex}`;
  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new Error(
      `Counter return idempotency key would exceed ${MAX_IDEMPOTENCY_KEY_LENGTH} characters — refund not submitted.`,
    );
  }
  return key;
}

export const getFunctionsBaseUrl = (): string => {
  if (import.meta.env.VITE_FUNCTIONS_API_URL) {
    return import.meta.env.VITE_FUNCTIONS_API_URL.replace(/\/$/, "");
  }
  // No env URL: derive it from the project id. `requireConfiguredEnv` fails
  // LOUD in a production build instead of calling a guessed Cloud Functions
  // project, and keeps the dev fallback so a local build still reaches the dev
  // backend. The value is read in the static `import.meta.env.<KEY>` form
  // because Vite only inlines statically written keys.
  const projectId = requireConfiguredEnv(
    "VITE_FIREBASE_PROJECT_ID",
    import.meta.env.VITE_FIREBASE_PROJECT_ID,
    "burgonomics-7faa8",
  );
  return `https://asia-south1-${projectId}.cloudfunctions.net/api`;
};

async function apiRequest<T>(
  endpoint: string,
  body: Record<string, any> = {},
  options?: ApiRequestOptions,
): Promise<T> {
  const baseUrl = getFunctionsBaseUrl();
  const targetUrl = `${baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;

  // ── offline gate ──────────────────────────────────────────────
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error("You're offline — request not sent. Reconnect and retry.");
  }

  // ── idempotency key (stable across retries) ──────────────────
  const idempotencyKey = options?.idempotencyKey ?? generateIdempotencyKey();
  // Default: one retry (total 2 attempts) on transient failures.
  // `let`: the one forced-refresh 401 retry below is EXTRA — it must work
  // even when the caller opted out of transient retries (`retries: 0`).
  let maxAttempts = (options?.retries ?? 1) + 1;
  let forcedAuthRetryAttempted = false;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-Idempotency-Key": idempotencyKey,
  };

  try {
    const { getAppCheckToken } = await import("@/config/firebase");
    const appCheckToken = await getAppCheckToken();
    if (appCheckToken) headers["X-Firebase-AppCheck"] = appCheckToken;
  } catch {
    // Attestation unavailable — server runs monitor mode until enforced.
  }

  const currentUser = auth.currentUser;
  // The uid of the token this request was sent with. A terminal 401 must only
  // ever expire THIS identity — never a newer login that replaced it while
  // the fetch/forced-refresh was in flight on a shared terminal.
  const requestUid = currentUser?.uid ?? null;
  if (currentUser) {
    try {
      const token = await currentUser.getIdToken();
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
    } catch (e) {
      console.warn(
        "Failed to retrieve Firebase Auth ID token for API request:",
        e,
      );
    }
  }

  // ── fetch with timeout + retry ────────────────────────────────
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let lastError: unknown;
  let nextRetryDelayMs = RETRY_BACKOFF_MS;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, nextRetryDelayMs));
      nextRetryDelayMs = RETRY_BACKOFF_MS;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        // ── 401: one forced-refresh retry, then expire the session ──
        // A revoked/downgraded role leaves a stale-but-unexpired ID token
        // that 401s. Refresh exactly once with the fresh claims; only a
        // second 401 (or a failed refresh) means the session is dead.
        if (res.status === 401) {
          if (!forcedAuthRetryAttempted) {
            forcedAuthRetryAttempted = true;
            const user = auth.currentUser;
            const sameUser = !!user && (!requestUid || user.uid === requestUid);
            const freshToken = sameUser
              ? await forceRefreshIdToken(user!)
              : null;
            if (freshToken && auth.currentUser === user) {
              headers.Authorization = `Bearer ${freshToken}`;
              maxAttempts += 1;
              continue;
            }
          }
          notifySessionExpired(requestUid);
        }
        // ── non-retryable server error (4xx etc.) ──
        if (!RETRYABLE_STATUSES.has(res.status)) {
          const errorMsg =
            res.status === 401
              ? SESSION_EXPIRED_MESSAGE
              : `Server error ${res.status}`;
          let errBody: Record<string, any> = {};
          try {
            const parsed: unknown = await res.json();
            if (parsed && typeof parsed === "object")
              errBody = parsed as Record<string, any>;
          } catch {
            try {
              const text = await res.text();
              if (text) errBody = { error: text };
            } catch {
              // body unreadable — keep the status fallback
            }
          }
          // A typed refusal keeps its code + dispatch extras (see
          // ApiRequestError); a plain message still reads the same. A
          // terminal 401 always reads "Session expired" — the server's bare
          // "Unauthorized" would send staff retrying a dead session.
          if (res.status === 401)
            errBody = { ...errBody, error: SESSION_EXPIRED_MESSAGE };
          throw new ApiRequestError(res.status, errBody, errorMsg);
        }
        // retryable status — fall through to retry loop, but keep the
        // server's message so the FINAL throw explains the real verdict
        // (e.g. /dispatch/quote 503 NO_SERVICEABLE_PROVIDER). Preserve the
        // HTTP status on the exhausted error too: callers classify 503/409
        // (badge unknown vs error) off `err.status`, which a bare
        // `new Error(msg)` silently dropped.
        let msg = `Server error ${res.status}`;
        let errBody: Record<string, any> = {};
        try {
          const errData = await res.json();
          if (errData && typeof errData === "object") {
            errBody = errData as Record<string, any>;
            if (errData.error || errData.message)
              msg = errData.error || errData.message;
          }
        } catch {
          // body not JSON — keep the status-only message
        }
        // 408/429 carry the server's own pacing: honor Retry-After (bounded)
        // instead of hammering back on the fixed 500ms backoff.
        nextRetryDelayMs = parseRetryAfterMs(
          res.headers?.get?.("retry-after"),
          Date.now(),
          nextRetryDelayMs,
        );
        lastError = new ApiRequestError(res.status, errBody, msg);
        continue;
      }

      if (options?.responseFormat === "text") {
        // A text/csv success body must never be run through res.json(): the
        // parse failure would turn a real 200 into an error.
        const text = await res.text();
        const disposition = res.headers?.get?.("content-disposition") ?? null;
        const filenameMatch = disposition
          ? /filename="?([^";]+)"?/i.exec(disposition)
          : null;
        clearSessionExpiredSignal();
        return { text, filename: filenameMatch?.[1] ?? null } as T;
      }

      clearSessionExpiredSignal();
      return (await res.json()) as T;
    } catch (err: unknown) {
      lastError = err;

      // AbortController timeout — retryable, then surface the safe message.
      // DOMException is not an Error subclass in browsers, so match by name.
      const isAbort =
        (err instanceof Error && err.name === "AbortError") ||
        (typeof DOMException !== "undefined" &&
          err instanceof DOMException &&
          err.name === "AbortError");
      if (isAbort) {
        if (attempt < maxAttempts - 1) continue;
        throw new Error(
          "Request timed out — no changes were confirmed. Retry safely; bookings carry idempotency keys.",
        );
      }

      // Network error (fetch TypeError) — retryable
      if (err instanceof TypeError) {
        if (attempt < maxAttempts - 1) continue;
        throw err;
      }

      // Non-retryable error — rethrow immediately
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // Exhausted retries (shouldn't normally reach here, but be safe)
  throw lastError ?? new Error("Request failed after retries");
}

export interface PartnerCoupon {
  code: string;
  title: string;
  active: boolean;
  discountType: "percent" | "flat";
  value: number;
  maxDiscount: number | null;
  minOrder: number;
  validFromMs: number | null;
  validToMs: number | null;
  perCustomerLimit: number | null;
  totalCap: number | null;
  branchScope: "all" | string[];
  customerScope: string | null;
  committed: number;
  reserved: number;
  totalUsed: number;
}

export interface PartnerCouponUsage {
  code: string;
  committed: number;
  reserved: number;
  rows: Array<{
    orderId: string;
    customerId: string;
    branchId: string | null;
    discount: number;
    status: string;
    reservedAtMs: number;
    committedAtMs?: number;
    releasedAtMs?: number;
    releaseReason?: string;
  }>;
}

export interface CreateCouponRequest {
  code: string;
  title?: string;
  discountType: "percent" | "flat";
  value: number;
  maxDiscount?: number | null;
  minOrder?: number;
  validFromMs?: number | null;
  validToMs?: number | null;
  perCustomerLimit?: number | null;
  totalCap?: number | null;
  branchScope?: "all" | string[];
  active?: boolean;
}

export interface IssueCouponRequest {
  code: string;
  customerId: string;
  title?: string;
  discountType: "percent" | "flat";
  value: number;
  maxDiscount?: number | null;
  minOrder?: number;
  validToMs?: number | null;
  perCustomerLimit?: number;
}

/** GET with the same auth/attestation headers as `apiRequest`. */
async function apiGet<T>(endpoint: string): Promise<T> {
  const baseUrl = getFunctionsBaseUrl();
  const targetUrl = `${baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
  const headers: Record<string, string> = { Accept: "application/json" };
  try {
    const { getAppCheckToken } = await import("@/config/firebase");
    const appCheckToken = await getAppCheckToken();
    if (appCheckToken) headers["X-Firebase-AppCheck"] = appCheckToken;
  } catch {
    // Attestation unavailable — server runs monitor mode until enforced.
  }
  const requestUser = auth.currentUser;
  const requestUid = requestUser?.uid ?? null;
  if (requestUser) {
    try {
      const token = await requestUser.getIdToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch {
      // A missing token surfaces as a 401 from the server, not a silent success.
    }
  }
  // Three sends at most: the first, one forced-refresh 401 retry (same
  // recovery as apiRequest — a revoked role must not 401 forever), and one
  // bounded idempotent retry for transient 408/429/503 honoring Retry-After.
  let forcedAuthRetryAttempted = false;
  let transientRetryAttempted = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    // GETs timed out never before: a hung read hung the caller forever.
    // Same 20s budget as apiRequest, kept armed across the response-body read
    // so a headers-then-stall/trickle proxy cannot hang apiGet callers either.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    let res: Response;
    let text = "";
    try {
      res = await fetch(targetUrl, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      text = await res.text();
    } catch (err) {
      const isAbort =
        (err instanceof Error && err.name === "AbortError") ||
        (typeof DOMException !== "undefined" &&
          err instanceof DOMException &&
          err.name === "AbortError");
      if (isAbort) {
        const timeoutErr: any = new Error(
          "Request timed out — please try again.",
        );
        timeoutErr.status = 408;
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) {
      if (!forcedAuthRetryAttempted) {
        forcedAuthRetryAttempted = true;
        const user = auth.currentUser;
        const sameUser = !!user && (!requestUid || user.uid === requestUid);
        const freshToken = sameUser ? await forceRefreshIdToken(user!) : null;
        if (freshToken && auth.currentUser === user) {
          headers.Authorization = `Bearer ${freshToken}`;
          continue;
        }
      }
      // Terminal 401 — including a second 401 after a successful forced
      // refresh — must emit the expiry signal for THIS request's identity only
      // (a newer login on the terminal must never be signed out by a stale GET).
      notifySessionExpired(requestUid);
    } else if (
      !transientRetryAttempted &&
      (res.status === 408 || res.status === 429 || res.status === 503)
    ) {
      transientRetryAttempted = true;
      const retryAfterMs = parseRetryAfterMs(
        res.headers?.get?.("retry-after") ?? undefined,
        Date.now(),
        RETRY_BACKOFF_MS,
      );
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
      continue;
    }
    let payload: any = null;
    let parseFailed = !text;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
        parseFailed = true;
      }
    }
    if (!res.ok) {
      const message =
        res.status === 401
          ? SESSION_EXPIRED_MESSAGE
          : payload?.error ||
            `Request failed (${res.status}). Please try again.`;
      const err: any = new Error(message);
      err.status = res.status;
      err.code = payload?.code;
      throw err;
    }
    // Fail closed on a malformed success body: every apiGet endpoint returns
    // a JSON object, so an empty/non-JSON 200 (e.g. a proxy HTML page) must
    // surface as an error — never as a silent `null` typed as T, which
    // callers read as an empty/absent result.
    if (parseFailed || payload === null || typeof payload !== "object") {
      const err: any = new Error(
        `Invalid response from server (${res.status}): expected JSON. Please try again.`,
      );
      err.status = res.status;
      throw err;
    }
    clearSessionExpiredSignal();
    return payload as T;
  }
  // Unreachable: a terminal response always returns or throws above.
  throw new Error(SESSION_EXPIRED_MESSAGE);
}

/**
 * Validates one review write before any network call and returns the park doc
 * id for the URL plus the exact body `reviewUnmatchedPetpoojaSchema` accepts.
 *
 * Fails fast (TypeError) on input the server would refuse with a 400 anyway:
 * an empty/oversized id, a path-looking id, an unknown verdict or a note past
 * the 500-char cap. TypeError matches the existing listRefunds convention for
 * caller-bug refusals, so a UI bug is never mistaken for a server error.
 */
function normalizeUnmatchedReview(
  id: unknown,
  payload: ReviewUnmatchedPetpoojaPayload | null | undefined,
): { id: string; body: Record<string, any> } {
  if (
    typeof id !== "string" ||
    id.length < 1 ||
    id.length > UNMATCHED_REVIEW_ID_MAX ||
    id.includes("/") ||
    id === "." ||
    id === ".."
  ) {
    throw new TypeError(
      "Invalid Petpooja unmatched review id — the park document id is required.",
    );
  }
  const input = payload ?? {};
  const body: Record<string, any> = {};
  if (input.status !== undefined) {
    if (input.status !== "reviewed" && input.status !== "ignored") {
      throw new TypeError(
        `Invalid Petpooja unmatched verdict: expected 'reviewed' or 'ignored', received '${String(input.status)}'`,
      );
    }
    body.status = input.status;
  }
  if (input.note !== undefined) {
    if (typeof input.note !== "string") {
      throw new TypeError(
        "Invalid Petpooja unmatched note — expected a string.",
      );
    }
    const note = input.note.trim();
    if (note.length > UNMATCHED_REVIEW_NOTE_MAX) {
      throw new TypeError(
        `Petpooja unmatched note must be ${UNMATCHED_REVIEW_NOTE_MAX} characters or fewer.`,
      );
    }
    if (note) body.note = note;
  }
  return { id, body };
}

/**
 * Shared POST for both park queues. The decision write is transactional and
 * idempotent server-side (reviewUnmatchedParkedEvent): a row that already
 * carries a verdict is returned with `alreadyReviewed: true` and is never
 * rewritten, so a transient 503/504 replay can neither duplicate nor change
 * the decision. That is why the default single retry is kept instead of
 * `retries: 0` — the caller still reloads the queue after either outcome.
 */
async function reviewUnmatchedPetpoojaEvent(
  kind: "orders" | "stock",
  id: string,
  payload: ReviewUnmatchedPetpoojaPayload = {},
): Promise<ReviewUnmatchedPetpoojaResult> {
  const normalized = normalizeUnmatchedReview(id, payload);
  return await apiRequest<ReviewUnmatchedPetpoojaResult>(
    `/petpooja/unmatched/${kind}/${encodeURIComponent(normalized.id)}/review`,
    normalized.body,
  );
}

/**
 * POST /staff/invite 200 body (functions/src/modules/auth/staffInvite.ts:30-44).
 * `invited` is true when a new Auth account was created; `passwordResetLink`
 * is present only when an existing account was reused — a single-use
 * credential link the brand delivers out-of-band. Treat it as a secret.
 */
export interface StaffInviteResult {
  uid: string;
  email: string;
  role: string;
  invited: boolean;
  passwordResetLink?: string;
}

export interface AdminStoreServerRecord {
  id: string;
  partnerBranchId?: string | null;
  petpoojaRestId?: string | null;
  [key: string]: unknown;
}

export interface ListAdminStoresResponse {
  stores: AdminStoreServerRecord[];
  limit?: number;
  nextCursor?: string | null;
}

export interface StoreLinkResponse {
  storeId: string;
  branchId: string | null;
  restId: string | null;
}

/**
 * Acknowledgement of POST /petpooja/pushStock.
 *
 * `posManaged: true` means Petpooja owns item availability (vendor-managed
 * stock): nothing was pushed, the local change applies to online ordering only,
 * and `message` carries the server's staff-facing copy. It is NOT a sync.
 */
export interface PushStockAck {
  success: boolean;
  posManaged?: boolean;
  message?: string;
}

/** `?status=` filter for GET /petpooja/unmatched (the server default is `open`). */
export type PetpoojaUnmatchedStatusFilter = "open" | "all";

/** The two verdicts POST /petpooja/unmatched/.../review may record. */
export type PetpoojaUnmatchedDecision = "reviewed" | "ignored";

/**
 * Review note cap. Mirrors `reviewUnmatchedPetpoojaSchema` (trimmed, max 500)
 * in functions/src/modules/petpooja/item86ingSync.ts:5180-5185 so an
 * over-long note is refused before a guaranteed 400 round-trip.
 */
export const UNMATCHED_REVIEW_NOTE_MAX = 500;

/** Park doc id ceiling, mirroring the server's `UNMATCHED_DOC_ID_MAX` (204). */
const UNMATCHED_REVIEW_ID_MAX = 204;

/**
 * One parked inbound event as GET /petpooja/unmatched returns it.
 *
 * The server list helpers return `{ id: <park doc id>, data: <park fields> }`
 * (item86ingSync.ts:5060-5134) — NOT a flattened row. Every evidence field is
 * optional: legacy rows written by earlier webhook handlers carry a different
 * subset (order parks have `reason`/`restId`/`history`, stock parks have
 * `itemId`/`inStock`, and old rows may omit `receivedAt` entirely). The index
 * signature keeps unknown/legacy fields readable; the UI must never fabricate
 * a value that is not on the row.
 */
export interface UnmatchedPetpoojaRow {
  /** Firestore park doc id (the review target). */
  id?: string;
  /** Park document fields, nested by the server list helpers. */
  data?: Record<string, unknown> | null;
  orderId?: string | null;
  posOrderId?: string | null;
  callbackOrderId?: string | null;
  rawStatus?: string | null;
  restId?: string | null;
  branchId?: string | null;
  itemId?: string | null;
  inStock?: boolean | null;
  status?: string | null;
  trusted?: boolean | null;
  reason?: string | null;
  receivedAt?: unknown;
  receivedAtMs?: number | null;
  reviewedBy?: string | null;
  reviewedAt?: unknown;
  reviewedAtMs?: number | null;
  reviewNote?: string | null;
  history?: unknown;
  [key: string]: unknown;
}

/**
 * GET /petpooja/unmatched 200 body: bounded, newest-first rows from both
 * server-only park queues. Arrays are optional because a proxy or older
 * deployment may omit one queue rather than send an empty array.
 */
export interface UnmatchedPetpoojaListResult {
  orders?: UnmatchedPetpoojaRow[] | null;
  stock?: UnmatchedPetpoojaRow[] | null;
}

/**
 * POST /petpooja/unmatched/{orders,stock}/:id/review body. The server schema
 * is `.strict()`, so only these two keys are ever sent.
 */
export interface ReviewUnmatchedPetpoojaPayload {
  status?: PetpoojaUnmatchedDecision;
  note?: string;
}

/**
 * POST review 200 body. Fields are optional because an older backend may omit
 * them; `alreadyReviewed` is the server stating that a prior verdict was
 * returned untouched rather than rewritten (safe double-tap replay).
 */
export interface ReviewUnmatchedPetpoojaResult {
  kind?: "order" | "stock";
  id?: string;
  status?: string | null;
  reviewedBy?: string | null;
  reviewNote?: string | null;
  reviewedAt?: unknown;
  reviewedAtMs?: number | null;
  alreadyReviewed?: boolean;
}

export const partnerFunctionsApi = {
  /**
   * Branch-scoped, paged store directory served by the backend (staff-auth).
   */
  async listAdminStores(params?: {
    cursor?: string;
    limit?: number;
  }): Promise<ListAdminStoresResponse> {
    const search = new URLSearchParams();
    // The server pages this route by `startAfter` (functions
    // outletLinkRoutes.handleAdminStores). Sending `cursor` made page 2
    // re-serve page 1, so the loop broke and the directory silently stopped
    // at the first 100 stores.
    if (params?.cursor) search.set("startAfter", params.cursor);
    if (typeof params?.limit === "number" && Number.isFinite(params.limit)) {
      search.set("limit", String(params.limit));
    }
    const qs = search.toString();
    return apiGet<ListAdminStoresResponse>(
      `/admin/stores${qs ? `?${qs}` : ""}`,
    );
  },

  /**
   * Resolves a store's server-owned branch and Petpooja link.
   * Returns null when the server answers 404 (store or link absent).
   */
  async getStoreLink(storeId: string): Promise<StoreLinkResponse | null> {
    try {
      return await apiGet<StoreLinkResponse>(
        `/stores/${encodeURIComponent(storeId)}/link`,
      );
    } catch (err: unknown) {
      if (
        err &&
        typeof err === "object" &&
        (err as { status?: unknown }).status === 404
      ) {
        return null;
      }
      throw err;
    }
  },

  /**
   * Closed-outlet directory saves are resolved by the server, never by a
   * paired client write: the staff-close gate is server authority. The caller
   * sends only the id and the discovery projection; the server re-reads the
   * gate and decides what may be persisted.
   *
   * No blind retry: a replayed directory save must not be able to re-apply a
   * stale closure decision after a staff reopen.
   */
  async resolveAdminStoreWrite(input: {
    storeId: string;
    publicDoc: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    return apiRequest("/admin/stores/resolveWrite", input, { retries: 0 });
  },

  /**
   * Coupons: the server-side authority (audit 2026-11-20 §1.7). The Partner app
   * never computes a discount and never writes a coupon document directly —
   * Firestore rules deny client writes to `coupons` and `coupon_redemptions`.
   */
  /**
   * The server caps this list; `truncated: true` means more coupons exist than
   * were returned, so the page must disclose a lower bound instead of showing
   * the list as complete (W12-R6-F3).
   */
  async listCoupons(): Promise<{
    coupons: PartnerCoupon[];
    truncated?: boolean;
  }> {
    return apiGet<{ coupons: PartnerCoupon[]; truncated?: boolean }>(
      "/coupons/list",
    );
  },
  async couponUsage(code: string): Promise<PartnerCouponUsage> {
    return apiGet<PartnerCouponUsage>(
      `/coupons/usage?code=${encodeURIComponent(code)}`,
    );
  },
  async createCoupon(
    input: CreateCouponRequest,
  ): Promise<{ coupon: PartnerCoupon }> {
    return apiRequest<{ coupon: PartnerCoupon }>("/coupons/create", input);
  },
  async setCouponActive(
    code: string,
    active: boolean,
  ): Promise<{ code: string; active: boolean }> {
    return apiRequest<{ code: string; active: boolean }>("/coupons/active", {
      code,
      active,
    });
  },
  async issueCouponToCustomer(
    input: IssueCouponRequest,
  ): Promise<{ issued: { code: string; customerId: string; title: string } }> {
    return apiRequest<{
      issued: { code: string; customerId: string; title: string };
    }>("/coupons/issue", input);
  },

  async createWalkInOrder(
    request: CreateWalkInRequest,
  ): Promise<WalkInReceipt> {
    const {
      requestId,
      branchId,
      orderType,
      tender = "cash",
      items,
      expectedTotalPaise,
      tableNumber,
      notes,
      customerName,
      customerPhone,
    } = request;
    // TS types do not bind a JavaScript caller. Fail before any fetch: the
    // server would otherwise hash an arbitrary tender into order identity.
    if (tender !== "cash" && tender !== "upi") {
      throw new TypeError(
        `Invalid walk-in tender: expected 'cash' or 'upi', received '${String(tender)}'`,
      );
    }
    return apiRequest(
      "/orders/createWalkIn",
      {
        requestId,
        branchId,
        orderType,
        tender,
        items,
        expectedTotalPaise,
        ...(tableNumber !== undefined ? { tableNumber } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(customerName !== undefined ? { customerName } : {}),
        ...(customerPhone !== undefined ? { customerPhone } : {}),
      },
      { idempotencyKey: requestId },
    );
  },

  /**
   * F4: the SERVER's counter bill, for the till to display and confirm.
   *
   * The modal used to add up food + GST + a separately fetched packaging fee and
   * post that as `expectedTotalPaise`. HL Road charges ₹15 packaging and the
   * preview missed it, so the shown bill disagreed with the booked one. This
   * route prices the same cart through the same builder the create route uses,
   * which makes the preview and the charge the same arithmetic.
   */
  async quoteWalkInOrder(request: WalkInQuoteRequest): Promise<WalkInQuote> {
    const {
      branchId,
      orderType,
      items,
      tableNumber,
      notes,
      customerName,
      customerPhone,
    } = request;
    return apiRequest("/orders/walkInQuote", {
      branchId,
      orderType,
      items,
      ...(tableNumber !== undefined ? { tableNumber } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(customerName !== undefined ? { customerName } : {}),
      ...(customerPhone !== undefined ? { customerPhone } : {}),
    });
  },
  /**
   * Pushes order KOT to Petpooja POS API
   */
  async pushOrderToPetpooja(orderId: string): Promise<{ success: boolean }> {
    return await apiRequest<{ success: boolean }>("/petpooja/pushOrder", {
      orderId,
    });
  },

  /**
   * Staff reconciliation of an ambiguous KOT (P1-K).
   *
   * POST /petpooja/resolveKot, body { orderId, resolution } — schema
   * resolveKotAmbiguitySchema (functions/src/core/validation.ts:147-156),
   * requireRole brand_owner/developer/branch_owner/branch_staff.
   *
   * `printed` records that the kitchen HAS the ticket (keeps the acceptance
   * dedupe). `retry` records the staff statement that it did NOT print, clears
   * the dedupe and sends exactly one fresh push.
   *
   * Response (orderPush.ts:1234-1241): { resolved, orderId, pushed?, reused? }.
   * `pushed` is true only for the caller that actually sent the push; `reused`
   * means a double press / in-flight caller was answered without a second KOT.
   * A refusal (already registered, conflicting resolution, not parked) is 409.
   *
   * Deliberately NOT retried: this write can become a printed duplicate, so a
   * transient status must surface to staff rather than be replayed silently.
   */
  async resolvePetpoojaKot(params: {
    orderId: string;
    resolution: PetpoojaKotResolution;
  }): Promise<ResolvePetpoojaKotResult> {
    return await apiRequest("/petpooja/resolveKot", params, { retries: 0 });
  },

  /**
   * Relays one Petpooja onboarding test scenario through the test runner API
   * (POST /petpooja/testRunner). `petpoojaOrderId` is the Petpooja-side order
   * id, or null when Petpooja accepted without returning one (the sandbox
   * norm) — and null/false/simulated in mock mode, never a fabricated POS id.
   * Throws on relay failure — callers surface it per-scenario, never as a
   * silent skip.
   */
  async runPetpoojaTestScenario(params: {
    scenarioId: string;
    branchId?: string;
  }): Promise<{
    success: boolean;
    scenarioId: string;
    petpoojaOrderId: string | null;
    petpoojaOrderIdReturned: boolean;
    simulated?: boolean;
    clientOrderID: string | null;
  }> {
    // No client retry: each relay can print a live KOT at the POS, so a
    // silent replay would double-print a synthetic ticket. Surface the
    // refusal/failure per scenario instead.
    return await apiRequest("/petpooja/testRunner", params, { retries: 0 });
  },

  /**
   * Dispatches Porter 3PL courier rider for an order.
   * Idempotency key is generated automatically per call; callers may
   * supply a stable key to guarantee retry safety.
   */
  async bookPorterRider(
    orderId: string,
    staffName?: string,
    options?: ApiOptions,
  ): Promise<{
    porterOrderId: string;
    riderName: string;
    riderPhone: string;
    riderVehicleNumber: string;
    trackingUrl: string;
    status: string;
  }> {
    return await apiRequest(
      "/porter/book",
      { orderId, staffName },
      {
        ...options,
        timeoutMs: options?.timeoutMs ?? PORTER_TIMEOUT_MS,
        retries: 1,
      },
    );
  },

  /**
   * Live Porter delivery quote (server-side quote-as-gate, D1–D4).
   * POST /porter/quote runs the branch-radius pre-check then the live
   * Porter quote as the authoritative fare + coverage verdict. A failure
   * NEVER falls back to a static rate card client-side — the caller must
   * surface not_serviced vs transient_failure distinctly.
   */
  async getPorterQuote(params: {
    pickupLat?: number;
    pickupLng?: number;
    dropLat?: number;
    dropLng?: number;
    customerName?: string;
    customerPhone?: string;
  }): Promise<{
    estimatedDistanceKm: number;
    estimatedFare: number;
    estimatedPickupMinutes: number;
    vehicleType: string;
    quoteId: string;
    source: string;
    isEstimate?: boolean;
    validForSeconds: number;
    expiresAt: number;
  }> {
    return await apiRequest("/porter/quote", params, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      retries: 1,
    });
  },

  /**
   * Multi-provider dispatch quote (delivery_routing.md DR1–DR5): radius gate
   * + parallel Borzo/Shadowfax/Porter fan-out; cheapest serviceable wins.
   * A 200 with serviceable:false means the address is out of zone; a 503
   * throws (no eligible provider) — never a static client-side fare.
   */
  async dispatchQuote(params: {
    pickupLat: number;
    pickupLng: number;
    dropLat: number;
    dropLng: number;
    customerName?: string;
    customerPhone?: string;
    orderId?: string;
  }): Promise<DispatchQuoteResult> {
    return await apiRequest("/dispatch/quote", params, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      retries: 1,
    });
  },

  /**
   * Books the cheapest serviceable provider (DR6 walk). Response can be a
   * booking, a needsFareConfirm gate (DR7), a manual_action_required Porter
   * lane (DR8), an idempotent reused summary, or a 202 in-progress body
   * ({error, retryAfterMs} — an ok-status JSON, not a throw).
   */
  async dispatchBook(
    params: {
      orderId: string;
      staffName?: string;
      quotedFare?: number;
      confirmFare?: boolean;
      preferredProvider?: DispatchProviderId;
    },
    options?: ApiOptions,
  ): Promise<DispatchBookResult> {
    return await apiRequest("/dispatch/book", params, {
      ...options,
      timeoutMs: options?.timeoutMs ?? PORTER_TIMEOUT_MS,
      retries: 1,
    });
  },

  /**
   * Re-enters the dispatch walk for a rebookable order (needsRebook /
   * rider_cancelled / dispatch_failed). 409 NOT_REBOOKABLE otherwise.
   */
  async dispatchRebook(
    params: {
      orderId: string;
      staffName?: string;
      quotedFare?: number;
      confirmFare?: boolean;
      /** Prefer this provider first when it quoted (e.g. Porter after a timeout). */
      preferredProvider?: "borzo" | "shadowfax" | "porter";
    },
    options?: ApiOptions,
  ): Promise<DispatchBookResult> {
    return await apiRequest("/dispatch/rebook", params, {
      ...options,
      timeoutMs: options?.timeoutMs ?? PORTER_TIMEOUT_MS,
      retries: 1,
    });
  },

  /**
   * Saves a Porter booking staff made in the Porter app (manual lane, DR8).
   * Idempotent on (orderId, porterOrderId); 400 validates the pasted id/URL.
   */
  async savePorterManualBooking(params: {
    orderId: string;
    porterOrderId: string;
    trackingUrl?: string;
    staffName?: string;
  }): Promise<DispatchManualBookingResult> {
    return await apiRequest("/dispatch/porter-manual", params, {
      timeoutMs: PORTER_TIMEOUT_MS,
      retries: 1,
    });
  },

  /**
   * Cancels the active dispatch for an order — Porter delegates to the
   * Porter cancel flow, Borzo/Shadowfax release locally (staff must also
   * cancel in the provider dashboard). 409 when nothing is active.
   */
  async dispatchCancel(params: {
    orderId: string;
    staffName?: string;
  }): Promise<DispatchCancelResult> {
    return await apiRequest("/dispatch/cancel", params, {
      timeoutMs: PORTER_TIMEOUT_MS,
      retries: 1,
    });
  },

  /**
   * Staff confirmation that a released booking was cancelled in the provider's
   * own dashboard — the ONLY exit from the DISPATCH_CANCEL_UNCONFIRMED block
   * for providers we cannot cancel ourselves (P1-D).
   *
   * POST /dispatch/cancel/confirm, body { orderId, staffName?, note? }
   * (dispatchCancelConfirmSchema, validation.ts:254-262). 200 ->
   * { success, orderId, provider, providerOrderId, pendingCancel, reused };
   * `reused: true` means it was already confirmed, so a second tap rewrites
   * no history. 409 DISPATCH_CANCEL_NOT_PENDING when nothing is unconfirmed.
   *
   * Deliberately NOT retried: this is a write with an audit who/when, and the
   * server is already idempotent — a retry adds nothing but a second round trip
   * for a tap the operator can repeat.
   */
  async dispatchConfirmCancel(params: {
    orderId: string;
    staffName?: string;
    /** Free-text dashboard reference the staff member kept. */
    note?: string;
  }): Promise<DispatchCancelConfirmResult> {
    return await apiRequest("/dispatch/cancel/confirm", params, {
      timeoutMs: PORTER_TIMEOUT_MS,
      retries: 0,
    });
  },

  /**
   * Staff open/close for an outlet (owner rule C), server-first.
   *
   * POST /stores/setOperatingStatus, body { branchId, status, reason? }.
   * The route writes the customer gate (`stores|admin_stores .isOpen`), stamps
   * `storeStatusOverride` so a Petpooja "open" cannot undo a staff close until
   * staff reopen, and keeps the branch flag in step. It is the ONLY path that
   * can move that gate: Firestore rules deny branch roles the write.
   *
   * The client never decides whether it worked — a refusal throws with the
   * server's own reason, so no caller can toast success on a failed close.
   * Not retried: a duplicate close/reopen is harmless server-side (idempotent),
   * but a silent replay would hide a refusal the operator needs to see.
   */
  async setStoreOperatingStatus(params: {
    branchId: string;
    status: "open" | "closed";
    reason?: string;
  }): Promise<{
    success: boolean;
    branchId: string;
    status: "open" | "closed";
    storeId: string;
    storeStatusOverride: boolean;
  }> {
    return await apiRequest("/stores/setOperatingStatus", params, {
      retries: 0,
    });
  },

  /**
   * Re-books cancelled Porter rider.
   * Same idempotency semantics as bookPorterRider.
   */
  async rebookPorterRider(
    orderId: string,
    staffName?: string,
    options?: ApiOptions,
  ): Promise<{
    porterOrderId: string;
    riderName: string;
    riderPhone: string;
    riderVehicleNumber: string;
    trackingUrl: string;
    status: string;
  }> {
    return await apiRequest(
      "/porter/rebook",
      { orderId, staffName },
      {
        ...options,
        timeoutMs: options?.timeoutMs ?? PORTER_TIMEOUT_MS,
        retries: 1,
      },
    );
  },

  /**
   * Cancels a booked Porter rider. Server POST /porter/cancel releases the
   * order locally (rider_cancelled + needsRebook) and requires staff to
   * confirm the cancellation in the Porter enterprise dashboard — no
   * provider cancel API is documented. Returns success boolean + message.
   */
  async cancelPorterRider(
    orderId: string,
  ): Promise<{ success: boolean; message?: string }> {
    return await apiRequest(
      "/porter/cancel",
      { orderId },
      {
        timeoutMs: PORTER_TIMEOUT_MS,
        retries: 1,
      },
    );
  },

  /**
   * Verifies customer 4-digit handover OTP
   *
   * Deliberately NOT retried: the OTP is single-use and the server consumes
   * it on the first accepted attempt. If that response is lost, a retry
   * re-submits a consumed code and reports a false failure for a delivery
   * that actually completed. The operator can re-check the order and re-enter
   * a fresh OTP if one is really needed.
   */
  async verifyDeliveryOtp(params: {
    orderId: string;
    otp: string;
    staffName?: string;
  }): Promise<{ success: boolean; orderId: string; deliveredAt: string }> {
    return await apiRequest("/orders/verifyDeliveryOtp", params, {
      retries: 0,
    });
  },

  /**
   * Fallback manual in-store rider dispatch
   */
  async manualBranchDispatch(params: {
    orderId: string;
    riderName: string;
    riderPhone: string;
    staffName?: string;
    notes?: string;
  }): Promise<{
    success: boolean;
    orderId: string;
    riderName: string;
    riderPhone: string;
  }> {
    return await apiRequest("/orders/manualDispatch", params);
  },

  /**
   * Syncs branch menu items from Petpooja POS
   */
  async syncPetpoojaMenu(branchId: string): Promise<{
    itemCount: number;
    categoriesCount: number;
    /** Additive readiness fields (absent from older backends). */
    catalogueReady?: boolean | null;
    availabilityWarning?: string | null;
    syncState?: "ok" | "degraded" | "failed" | "unknown" | null;
    degradedReasons?: string[];
    prunedCount?: number | null;
    skippedPruneReason?: string | null;
    simulated?: boolean | null;
    error?: string | null;
  }> {
    return await apiRequest(
      "/petpooja/syncMenu",
      { branchId },
      { retries: 0, timeoutMs: PETPOOJA_SYNC_TIMEOUT_MS },
    );
  },

  /**
   * Durable Petpooja link + last sync status for one outlet. The header badge
   * used to reset to "Unknown" on every reload because it only knew about
   * syncs performed in the current browser session.
   */
  async getPetpoojaStatus(branchId: string): Promise<{
    linked: boolean;
    linkSource: "branch_secrets" | "branches" | null;
    lastSyncAt: number | null;
    lastSyncStatus: "success" | "failed" | null;
    lastError: string | null;
    lastSource: string | null;
    /** Additive readiness fields (absent from older backends). */
    syncState?: "ok" | "degraded" | "failed" | "unknown" | null;
    syncReadFailed?: boolean | null;
    catalogueReady?: boolean | null;
    availabilityWarning?: string | null;
    prunedCount?: number | null;
    skippedPruneReason?: string | null;
    simulated?: boolean | null;
    isStale?: boolean | null;
    degradedReasons?: string[];
  }> {
    return await apiRequest(
      "/petpooja/status",
      { branchId },
      { timeoutMs: 15000 },
    );
  },

  /**
   * Asks the server to propagate an 86-ing (stock toggle) to the Petpooja POS
   * for one item. Firestore is updated by the caller for instant UX. Petpooja
   * currently manages item availability itself, so the ack may answer
   * `posManaged` (`message` explains it) with nothing pushed. Best-effort.
   */
  async syncItemStock(
    branchId: string,
    itemId: string,
    inStock: boolean,
  ): Promise<PushStockAck> {
    return await apiRequest("/petpooja/pushStock", {
      branchId,
      itemId,
      inStock,
    });
  },

  /**
   * KDS 1-tap 86 toggle contract (KDSQuick86Drawer). Same server route as
   * syncItemStock — object-form alias so the kitchen path can evolve its
   * own payload (e.g. operator id, reason) without touching POS sync callers.
   */
  async toggle86Item(params: {
    branchId: string;
    itemId: string;
    inStock: boolean;
  }): Promise<PushStockAck> {
    return await apiRequest("/petpooja/pushStock", params);
  },

  // ── Parked-event review queues (staff drain surface) ─────────────────────
  //
  // GET  /petpooja/unmatched                    (brand_owner, developer, support)
  // POST /petpooja/unmatched/orders/:id/review  (same roles)
  // POST /petpooja/unmatched/stock/:id/review   (same roles)
  //
  // These are the two `unmatched_petpooja_*` queues written by the inbound
  // webhook handlers. v1 is ACK-ONLY: a decision is recorded on the park doc,
  // never re-applied to an order/product/stock field, so this client must
  // never present the action as a replay.

  /**
   * Bounded read of both park queues (GET /petpooja/unmatched?status=open|all).
   *
   * `open` (the server default) hides rows that already carry a terminal
   * reviewed/ignored verdict; `all` includes them. The server filters a
   * bounded 200-row window per queue, so this is a slice, not a full page.
   */
  async listUnmatchedPetpooja(
    status: PetpoojaUnmatchedStatusFilter = "open",
  ): Promise<UnmatchedPetpoojaListResult> {
    if (status !== "open" && status !== "all") {
      throw new TypeError(
        `Invalid Petpooja unmatched filter: expected 'open' or 'all', received '${String(status)}'`,
      );
    }
    return await apiGet<UnmatchedPetpoojaListResult>(
      `/petpooja/unmatched?status=${status}`,
    );
  },

  /**
   * Records a staff decision on one parked order-status callback. Only the
   * review fields change on the park doc; the order itself is never touched.
   * A missing row is a typed 404 (code PETPOOJA_UNMATCHED_NOT_FOUND).
   */
  async reviewUnmatchedPetpoojaOrder(
    id: string,
    payload: ReviewUnmatchedPetpoojaPayload = {},
  ): Promise<ReviewUnmatchedPetpoojaResult> {
    return await reviewUnmatchedPetpoojaEvent("orders", id, payload);
  },

  /**
   * Records a staff decision on one parked Item On/Off toggle. Same ACK-only
   * contract as the order variant — no product/stock mutation is applied.
   */
  async reviewUnmatchedPetpoojaStock(
    id: string,
    payload: ReviewUnmatchedPetpoojaPayload = {},
  ): Promise<ReviewUnmatchedPetpoojaResult> {
    return await reviewUnmatchedPetpoojaEvent("stock", id, payload);
  },

  /**
   * Records a POS-stock divergence in the SERVER ledger so every device at the
   * outlet sees it, not just the one whose push failed.
   *
   * POST /pos-sync/divergences/report, body
   * { branchId, itemId, productId?, wantInStock, lastError?, attemptedAtMs? }
   * (reportPosSyncDivergenceSchema). `itemId` is the PETPOOJA item id — the
   * retry target — and `productId` only names the row in the menu.
   *
   * Idempotent server-side: a report that changes nothing answers
   * `reused: true` and writes nothing; `attempts` counts a failed retry only
   * when its `attemptedAtMs` is newer than the attempt already recorded, so a
   * replayed report (apiRequest retries, two devices seeing one failure) is
   * counted once. The write is a tiny idempotent upsert, so the default retry
   * is safe.
   */
  async reportPosStockDivergence(params: {
    branchId: string;
    itemId: string;
    productId?: string;
    wantInStock: boolean;
    lastError?: string;
    attemptedAtMs?: number;
  }): Promise<{
    branchId: string;
    itemId: string;
    wantInStock: boolean;
    attempts: number;
    created: boolean;
    reused: boolean;
  }> {
    return await apiRequest("/pos-sync/divergences/report", params);
  },

  /**
   * Clears a divergence once the POS accepted the push. Idempotent: clearing an
   * absent row is a 200 with `cleared: false`, because every device retries
   * independently and the second one must not be shown an error for a row its
   * peer already cleared. Not retried client-side — the row is already gone from
   * this device, and a duplicate delete changes nothing either way.
   */
  async resolvePosStockDivergence(params: {
    branchId: string;
    itemId: string;
  }): Promise<{ branchId: string; itemId: string; cleared: boolean }> {
    return await apiRequest("/pos-sync/divergences/resolve", params, {
      retries: 0,
    });
  },

  /**
   * Staff Grill-Coins compensation. Server-side only: writes the balance AND
   * a ledger row, branch-scoped. Never fake this client-side.
   */
  async adjustCustomerCoins(params: {
    customerId: string;
    delta: number;
    reason: string;
    notes?: string;
    requestId?: string;
  }): Promise<{
    success: boolean;
    customerId: string;
    applied: number;
    balanceAfter: number;
  }> {
    const requestId =
      (typeof params.requestId === "string" && params.requestId.trim()) ||
      generateIdempotencyKey();
    return await apiRequest(
      "/customers/adjustCoins",
      {
        ...params,
        requestId,
      },
      { idempotencyKey: requestId },
    );
  },

  /**
   * DPDP erasure of the CALLER's own Auth user (server: self-only +
   * confirm:true; scrubs carts/admins/PII via trigger). No blind retry —
   * a replayed delete must not race a re-login. Callers reauthenticate and
   * confirm in the UI, then sign out + purge local state on success.
   */
  async deleteOwnAccount(): Promise<{ success: boolean }> {
    return await apiRequest(
      "/auth/deleteAccount",
      { confirm: true },
      { retries: 0 },
    );
  },

  /**
   * Registers this device token server-side (device_tokens is server-owned;
   * direct client writes are denied by firestore.rules).
   */
  async registerDeviceToken(
    token: string,
    platform?: string,
  ): Promise<{ success: boolean }> {
    return await apiRequest("/notifications/registerToken", {
      token,
      platform,
    });
  },

  /**
   * Detaches this device token on logout (Loop 46/120 — partner mirror of
   * the Loop 37 core fix). Must be called pre-signout while authed; never
   * blocks logout on failure.
   */
  async unregisterDeviceToken(
    token: string,
  ): Promise<{ success: boolean; removedFromUsers?: number }> {
    return await apiRequest("/notifications/unregisterToken", { token });
  },

  /**
   * Subscribes this device token to FCM topics (e.g. branch_<id>_orders for
   * KOT alerts). Topics can only be subscribed server-side.
   */
  async subscribeToTopics(
    token: string,
    topics: string[],
  ): Promise<{ success: boolean; subscribed: string[] }> {
    return await apiRequest("/notifications/subscribe", { token, topics });
  },

  /**
   * Releases stale topics (old branches after a switch, sign-out).
   */
  async unsubscribeFromTopics(
    token: string,
    topics: string[],
  ): Promise<{ success: boolean; unsubscribed: string[] }> {
    return await apiRequest("/notifications/unsubscribe", { token, topics });
  },

  /**
   * Releases a Razorpay refund server-side (POST /payments/refund, staff-only,
   * idempotent per refundRequestId). Loop 5/120: the refunds page MUST use this — never
   * flip local state and claim money moved.
   */
  async releaseRefund(params: {
    refundRequestId: string;
    orderId: string;
    razorpayPaymentId: string;
    amountRupees?: number;
    reason?: string;
  }): Promise<{ id?: string; status?: string; reused?: boolean }> {
    validateRefundRequestId(params?.refundRequestId);
    if (
      typeof params?.razorpayPaymentId !== "string" ||
      !params.razorpayPaymentId.trim()
    ) {
      throw new Error(
        "No gateway payment id recorded — refund not attempted. A brand admin must locate the capture in Payments.",
      );
    }
    return await apiRequest("/payments/refund", params, {
      idempotencyKey: params.refundRequestId,
    });
  },

  /**
   * Invites a staff member server-side (POST /staff/invite, brand-only).
   * The server mints or reuses the Auth account, applies role claims, and
   * writes the staff profile — the old direct users/ write was rules-denied
   * by design. No PIN is ever sent: staff set their own at first sign-in.
   *
   * `passwordResetLink` is present ONLY when an existing account was reused
   * (or a brand-created account the Admin SDK cannot mail): a single-use
   * credential link the brand must deliver out-of-band. The caller surfaces
   * it once in the handoff dialog and never logs, persists, or mails it.
   */
  async inviteStaff(params: {
    name: string;
    email: string;
    phone?: string;
    role: string;
    branchIds?: string[];
    cityIds?: string[];
  }): Promise<StaffInviteResult> {
    return await apiRequest("/staff/invite", params);
  },

  /**
   * Assigns a staff member's RBAC role + scope server-side
   * (POST /auth/assignRole, brand-admin asserted). The server sets the
   * target's Firebase Auth custom claims (role/branchIds/cityIds), revokes
   * their refresh tokens, and mirrors users/{uid} + admins/{uid}. The old
   * direct users/{uid} write only changed the profile, so authorization kept
   * reading stale claims (PAR-02).
   */
  async assignUserRole(params: {
    targetUid: string;
    role: string;
    branchIds?: string[];
    cityIds?: string[];
  }): Promise<{
    success: boolean;
    targetUid: string;
    role: string;
  }> {
    return await apiRequest("/auth/assignRole", params);
  },

  /**
   * Revokes a staff member's RBAC claims server-side (POST /auth/revokeRole).
   * The server asserts brand-admin, clears role/branchIds/cityIds claims to
   * `customer`, and mirrors the role into users/{uid} — so the old direct
   * `deleteDoc(users/{uid})` (rules `allow delete: if false`) could never
   * succeed. The profile document is intentionally kept; access is what is
   * revoked.
   */
  async revokeUserRole(params: { targetUid: string }): Promise<{
    success: boolean;
    targetUid: string;
    role: string;
  }> {
    return await apiRequest("/auth/revokeRole", params);
  },

  /**
   * F06: the authoritative staff suspension control (POST /auth/suspendStaff).
   * `users/{uid}.active` is server-owned and is enforced by the API middleware,
   * Firestore rules and Storage rules, so this is the ONLY way to change it.
   * A refusal propagates to the roster UI (UsersPage's onError toast), and the
   * row is never optimistically flipped.
   */
  async suspendStaff(params: {
    targetUid: string;
    active: boolean;
    reason?: string;
  }): Promise<{
    success: boolean;
    targetUid: string;
    active: boolean;
    changed: boolean;
  }> {
    return await apiRequest("/auth/suspendStaff", params);
  },

  /**
   * Sends a customer broadcast server-side (POST /notifications/broadcast,
   * brand-only). Returns MEASURED counts — targeted devices, delivered,
   * failed — recorded from the actual multicast, never estimates.
   */
  async sendBroadcast(params: {
    title: string;
    body: string;
    data?: Record<string, string>;
  }): Promise<{
    broadcastId: string;
    targeted: number;
    successCount: number;
    failureCount: number;
    prunedCount: number;
  }> {
    return await apiRequest("/notifications/broadcast", params);
  },

  /**
   * Branch-scoped refund ledger (POST /refunds/list). This is the ONLY read
   * path for the refunds console: `refunds` is brand-only in Firestore rules,
   * so a till operator cannot read their own counter-return row directly.
   * The server re-proves access against each row's linked order; any client
   * `branchId` here is a filter, never a grant.
   */
  async listRefunds(
    params: ListRefundsRequest = {},
  ): Promise<ListRefundsResult> {
    if (params.branchId !== undefined && typeof params.branchId !== "string") {
      throw new TypeError("Branch filter must be text.");
    }
    if (
      params.status !== undefined &&
      !(
        ["PENDING", "COMPLETED", "FAILED", "REJECTED", "WITHDRAWN"] as const
      ).includes(params.status)
    ) {
      throw new TypeError("Unsupported refund status filter.");
    }
    if (params.statuses !== undefined) {
      if (
        !Array.isArray(params.statuses) ||
        params.statuses.length === 0 ||
        params.statuses.length > 6
      ) {
        throw new TypeError("Refund status filter must be 1–6 statuses.");
      }
      for (const status of params.statuses) {
        if (
          !(
            ["PENDING", "COMPLETED", "FAILED", "REJECTED", "WITHDRAWN"] as const
          ).includes(status)
        ) {
          throw new TypeError("Unsupported refund status filter.");
        }
      }
    }
    if (
      params.cursor !== undefined &&
      (typeof params.cursor !== "string" || params.cursor.length > 512)
    ) {
      throw new TypeError("Refund list cursor must be a short string.");
    }
    if (
      params.limit !== undefined &&
      (!Number.isSafeInteger(params.limit) ||
        params.limit < 1 ||
        params.limit > 200)
    ) {
      throw new TypeError(
        "Refund list limit must be a whole number between 1 and 200.",
      );
    }
    return apiRequest<ListRefundsResult>("/refunds/list", params, {
      retries: 0,
    });
  },

  /**
   * Records a refund-request rejection server-side (POST /refunds/dispose,
   * staff-only). Loop 7/120: closes the Loop 5 carryover — the reject dialog
   * MUST use this, never a local-only mutation.
   */
  async disposeRefund(params: {
    refundId: string;
    reason: string;
  }): Promise<{ id: string; status: string }> {
    return await apiRequest("/refunds/dispose", params);
  },

  /**
   * Records money returned at the till for a counter refund review
   * (POST /refunds/markCounterReturn, staff-only, branch-scoped). There is no
   * gateway: the server enforces PENDING, counter-UPI ownership, the
   * outstanding balance, and per-(refund, balance, amount, method) idempotency.
   * The same deterministic key is sent on every retry of one choice; a
   * different tender at the same balance is a distinct attempt, not a replay.
   */
  async markCounterReturn(params: {
    refundId: string;
    outstandingBeforePaise: number;
    returnedPaise: number;
    method: CounterReturnMethod;
    note?: string;
  }): Promise<MarkCounterReturnResult> {
    const refundId = params?.refundId?.trim();
    if (!refundId)
      throw new Error("A refund id is required to record a counter return.");
    if (params?.method !== "upi" && params?.method !== "cash") {
      throw new Error("Choose how the money was returned before submitting.");
    }
    if (!Number.isInteger(params.returnedPaise) || params.returnedPaise <= 0) {
      throw new Error(
        "Returned amount must be a positive whole number of paise.",
      );
    }
    // An unknown balance would make the key ambiguous: two equal partial
    // returns could deduplicate as one. Refuse locally instead of guessing.
    if (
      !Number.isInteger(params.outstandingBeforePaise) ||
      params.outstandingBeforePaise < 0
    ) {
      throw new Error(
        "Outstanding balance is unknown — counter return not submitted. Refresh the live ledger and retry.",
      );
    }
    if (params.note !== undefined && typeof params.note !== "string") {
      throw new Error("Counter return note must be text.");
    }
    if (typeof params.note === "string" && params.note.length > 200) {
      throw new Error("Counter return note must be at most 200 characters.");
    }
    const note = params.note?.trim();
    // Cumulative state + tender, not the amount alone: equal partial returns
    // at two balances (or by two different methods) are distinct attempts,
    // while a network retry of the SAME choice reuses the identical key.
    const idempotencyKey = await buildCounterReturnIdempotencyKey(
      refundId,
      params.outstandingBeforePaise,
      params.returnedPaise,
      params.method,
    );
    return await apiRequest(
      "/refunds/markCounterReturn",
      {
        refundId,
        // Canonical server field name; the API parameter name stays
        // `outstandingBeforePaise` because it describes the value at the till.
        expectedOutstandingPaise: params.outstandingBeforePaise,
        returnedPaise: params.returnedPaise,
        method: params.method,
        ...(note ? { note } : {}),
      },
      { idempotencyKey },
    );
  },

  /**
   * Records a discrepancy resolution server-side (POST
   * /discrepancies/resolve, staff-only). Loop 25/120: the reconciliation
   * page MUST use this — never clear rows locally and claim ops reviewed.
   */
  async resolveDiscrepancy(params: {
    discrepancyId: string;
    resolution: string;
    note?: string;
  }): Promise<{ id: string; status: string }> {
    return await apiRequest("/discrepancies/resolve", params);
  },

  /** Stuck-capture issues (brand only). Web-only admin page; no native change. */
  async listCaptureIssues() {
    return apiGet<{ issues: CaptureRecoveryIssue[] }>(
      "/settlements/captureIssues",
    );
  },

  async resolveCapture(body: {
    orderId: string;
    razorpayPaymentId: string;
    capturedAtMs: number;
    reason: string;
  }) {
    return apiRequest<{ ok: true; monthKey: string }>(
      "/settlements/resolveCapture",
      body,
      { retries: 0 },
    );
  },

  async reconcileCaptureMonth(body: {
    orderId: string;
    keepMonth: string;
    reason: string;
  }) {
    return apiRequest<{ ok: true; regenerationPending: boolean }>(
      "/settlements/reconcileCaptureMonth",
      body,
      { retries: 0 },
    );
  },

  async retryCaptureRegeneration(orderId: string) {
    return apiRequest<{ ok: true; regenerationPending: boolean }>(
      "/settlements/retryCaptureRegeneration",
      { orderId },
      { retries: 0 },
    );
  },

  /**
   * Brand/developer only: the provider itself reports this payment was never
   * captured, so the order can never carry a capture time. Refused server-side
   * for anything captured, authorised, refunded or simply unknown.
   */
  async resolveCaptureNotCaptured(body: {
    orderId: string;
    razorpayPaymentId: string;
    reason: string;
  }) {
    return apiRequest<{ ok: true }>("/settlements/resolveNotCaptured", body, {
      retries: 0,
    });
  },

  /**
   * Liveness probe for the Cloud Functions API (Loop 24/120): the partner
   * health page MUST measure this instead of fabricating latency. Public
   * /health route — no auth needed, never reports healthy without it.
   */
  async checkApiHealth(): Promise<{
    ok: boolean;
    latencyMs: number;
    service?: string;
  }> {
    const baseUrl = getFunctionsBaseUrl();
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`${baseUrl}/health`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!res.ok)
        throw new Error(`API health check failed with status ${res.status}`);
      const body = (await res.json()) as { status?: string; service?: string };
      return {
        ok: body.status === "healthy",
        latencyMs: Date.now() - started,
        service: body.service,
      };
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Resolves a support ticket server-side (refunds, coupon record).
   * Money-affecting actions MUST go through this — never flip ticket status
   * with a direct Firestore write and claim money moved (Loop 3).
   *
   * Loyalty retirement (owner decision 2026-11-20): the retired coin-credit
   * action is not in this union at all, so no Partner caller can even ask for
   * it; the server would refuse it with `LOYALTY_RETIRED` (409) anyway.
   */
  async resolveTicket(params: {
    ticketId: string;
    action:
      "full_refund" | "partial_refund" | "discount_coupon" | "explanation";
    amount?: number;
    couponCode?: string;
    notes: string;
  }): Promise<{
    success: boolean;
    ticketId: string;
    resolution?: Record<string, any>;
  }> {
    return await apiRequest("/tickets/resolve", params);
  },

  /**
   * Escalates a ticket server-side (POST /tickets/escalate, staff-only,
   * branch-scoped, snapshot on dev-team escalation). Never a direct
   * Firestore tier flip.
   */
  async escalateTicket(params: {
    ticketId: string;
    targetTier: "brand_support" | "developer_team";
    reason: string;
  }): Promise<{ success: boolean; ticketId: string }> {
    return await apiRequest("/tickets/escalate", params);
  },

  /**
   * Records a non-money ticket resolution server-side
   * (POST /tickets/resolveNote). Money actions stay on resolveTicket.
   */
  async resolveTicketNote(params: {
    ticketId: string;
    resolution: string;
  }): Promise<{ success: boolean; ticketId: string }> {
    return await apiRequest("/tickets/resolveNote", params);
  },

  /**
   * Raises a support ticket server-side (POST /tickets/create). Runs spam
   * guards + branch assignment + customer binding server-side — never a
   * direct Firestore addDoc that skips all three.
   */
  async createTicket(params: {
    customerName: string;
    customerPhone?: string;
    orderId?: string;
    branchId: string;
    category:
      | "wrong_item"
      | "late_delivery"
      | "food_quality"
      | "payment_issue"
      | "app_bug"
      | "general_inquiry";
    priority?: "low" | "medium" | "high" | "urgent";
    subject: string;
    description: string;
    attachments?: string[];
  }): Promise<{ id: string; ticketNumber: string; status: string }> {
    return await apiRequest("/tickets/create", params);
  },

  /**
   * Posts a ticket thread message server-side (POST /tickets/message).
   * Sender identity/role bind to the verified caller — never trust a
   * body-supplied role.
   */
  async sendTicketMessage(params: {
    ticketId: string;
    text: string;
    senderName?: string;
    /**
     * "internal" is a staff-only note: the server stores it on the timeline
     * but never shows it to the customer and never push-notifies them.
     * Absent = "customer" (normal reply).
     */
    visibility?: "customer" | "internal";
  }): Promise<{ success: boolean }> {
    return await apiRequest("/tickets/message", params);
  },

  /**
   * KDS order-status bump server-side (POST /orders/bumpStatus).
   * Branch-checked + Delivery-compatible object write — never a direct
   * Firestore flip that skips scope enforcement.
   *
   * `expectedStatus` is the status the operator's screen was showing when they
   * tapped - a lost-update precondition. The backend validates it and enforces
   * it transactionally, so a stale offline replay is rejected, not applied.
   */
  async bumpOrderStatus(params: {
    orderId: string;
    status: string;
    expectedStatus?: string;
    cancellationReason?: string;
    timelineEvent?: { title: string; actor?: string; description?: string };
  }): Promise<{ orderId: string; status: Record<string, any> }> {
    try {
      return await apiRequest("/orders/bumpStatus", params);
    } catch (error) {
      // Known server verdicts (e.g. DELIVERY_OTP_REQUIRED) get the action staff
      // must take instead of a raw code; unknown failures keep their message.
      const message = orderStatusWriteErrorMessage(error);
      if (error instanceof Error) {
        // Keep the original instance's status/code fields for stale-409 checks.
        // Never set `cause` to the error itself: that is a cyclic reference no
        // consumer can serialize or walk, and status/code already live on it.
        error.message = message;
        throw error;
      }
      throw new Error(message);
    }
  },

  // ── Franchise settlement (owner decision 2026-11-20) ─────────────────────
  //
  // POST /settlements/generate   (brand_owner, developer) 201 statement
  // POST /settlements/list       (any console role; the server scopes the read)
  // POST /settlements/csv        (same scope, 200 text/csv attachment)
  // POST /settlements/markPaid   (brand_owner, developer) 200 { statement, reused }
  //
  // The app moves no money: markPaid records a reference and a date only.

  /** Generates (or regenerates) one branch's statement for a closed month. */
  async generateSettlementStatement(params: {
    branchId: string;
    monthKey: string;
  }): Promise<SettlementStatementRecord> {
    return await apiRequest("/settlements/generate", params);
  },

  /**
   * Statements for a month. The newest version per branch is returned unless
   * `allVersions` is set. Scope is the caller's: a branch owner sees only its
   * own branch, and the server enforces it.
   */
  async listSettlements(params: {
    monthKey: string;
    branchId?: string;
    allVersions?: boolean;
  }): Promise<{ monthKey: string; statements: SettlementStatementRecord[] }> {
    return await apiRequest("/settlements/list", params);
  },

  /** Records that the brand paid the branch (evidence only, no transfer). */
  async markSettlementPaid(params: {
    statementId: string;
    reference: string;
    paidOn: string;
    note?: string;
    /** The signed net this payment evidences; defaults to the outstanding balance. */
    settledNetPaise?: number;
  }): Promise<{ statement: SettlementStatementRecord; reused: boolean }> {
    // Not retried: a replay could append a duplicate payment line.
    return await apiRequest("/settlements/markPaid", params, { retries: 0 });
  },

  /**
   * Downloads the month's statements as CSV text. The 200 body is a text/csv
   * attachment, so it is read as text (see `responseFormat`).
   */
  async exportSettlementsCsv(params: {
    monthKey: string;
    branchId?: string;
  }): Promise<{ text: string; filename: string | null }> {
    return await apiRequest("/settlements/csv", params, {
      responseFormat: "text",
      retries: 0,
    });
  },
};
