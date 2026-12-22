import { auth, db } from "@/config/firebase";
import { registerUserDataResetter } from "@/core/session/userDataResetRegistry";
import {
  collection,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from "firebase/firestore";
import { mapOrderToPetpoojaSaveOrder, type PetpoojaSaveOrderPayload } from "./mapper";
import type {
  CircuitBreakerKind,
  GatewayAlert,
  GatewayHealth,
  GatewayMetrics,
  GatewayStore,
  PetpoojaGateway,
  PetpoojaMenuSyncResult,
  PetpoojaOrderPushResult,
  PetpoojaStoreBreakerTarget,
  QueueOverview,
  ReplayWebhookResult,
  ReplayWebhookScope,
  StoreOperationalState,
  SyncLogRecord,
  SyncReport,
  WebhookRecord,
} from "./types";

/**
 * HttpPetpoojaGateway — LIVE Petpooja implementation (implementation: "live").
 *
 * Selected by the gateway factory when VITE_PETPOOJA_ENABLED=true. Talks to
 * the Cloud Functions backend (same contract as partnerFunctionsApi):
 *
 *   POST {functionsBase}/petpooja/pushOrder  { orderId, order? }
 *   POST {functionsBase}/petpooja/syncMenu   { branchId }        (full/incremental/stock pull)
 *   GET  {functionsBase}/health              (status ping only; no catalog data)
 *   GET  {functionsBase}/admin/stores        ?cursor=...        (paged)
 *
 * Secrets (PETPOOJA_APP_KEY/SECRET/ACCESS_TOKEN) live ONLY in Functions env —
 * the browser never sees them; requests carry the Firebase ID token instead.
 * The server injects credentials and forwards to Petpooja (save_order / menu).
 *
 * Resilience is real, not simulated: failed order pushes land in a
 * persistent localStorage outbox (replayed via replayWebhook), and a
 * client-side circuit breaker sheds load after 5 consecutive failures.
 * Read-only getters never throw — failures surface via getHealth/getAlerts.
 *
 * The outbox never drops a KOT: when it is full or unwritable the enqueue
 * REJECTS (PetpoojaOutboxFullError / storage error) instead of evicting the
 * oldest ticket or reporting a silent success.
 */

export interface HttpGatewayOptions {
  functionsBaseUrl?: string;
  fetchImpl?: typeof fetch;
  outboxKey?: string;
  breakerThreshold?: number;
  logWriteTimeoutMs?: number;
}

interface OutboxEntry {
  id: string;
  orderId: string;
  payload: PetpoojaSaveOrderPayload;
  enqueuedAt: string;
  attempts: number;
  /** W2-R3-F4: the last failure a replay may show the operator. */
  lastError?: string | null;
  /** When `lastError` was recorded (the enqueue attempt or the last replay). */
  lastAttemptAt?: string | null;
}

/**
 * Replay cap. The console prints "Attempt N of maxAttempts", so an unbounded
 * counter produced "Attempt 30 of 10". Attempts stop counting at the cap and
 * the job reads `failed` (it stays queued — replay is still the only way to
 * clear it once the POS recovers).
 */
const MAX_OUTBOX_ATTEMPTS = 10;

const DEFAULT_OUTBOX_KEY = "burgonomics.petpooja.outbox.v1";
const CACHE_TTL_MS = 60_000;

/**
 * Hard cap on queued KOTs. Reaching it is a failure the operator must see:
 * the old code wrote `entries.slice(-50)`, so the 51st order silently deleted
 * the oldest ticket that had never reached the POS.
 */
const OUTBOX_CAPACITY = 50;

/** Thrown when a KOT cannot be queued because the outbox already holds 50. */
export class PetpoojaOutboxFullError extends Error {
  readonly capacity: number;

  constructor(capacity: number = OUTBOX_CAPACITY) {
    super(
      `Petpooja outbox full — oldest KOT would be dropped (capacity ${capacity}). ` +
        "Replay or clear the outbox before enqueuing more orders."
    );
    this.name = "PetpoojaOutboxFullError";
    this.capacity = capacity;
  }
}

/**
 * Stable per-order idempotency key for the KOT push. The original push and
 * every replay of the same order carry the same value, so a lost response
 * followed by a replay cannot print a second ticket (server dedupe on this
 * header is a follow-up; the client sends it now).
 */
function kotIdempotencyKey(orderId: string): string {
  return `kot-${orderId}`;
}

/**
 * W6-R3-F1 — breaker identity is the map key, and the map key is the only
 * thing trip/reset may mutate. `menu:<branchId>` and `push:<restId>` are two
 * independent breakers with different identity values; re-prefixing one of
 * those keys (`menu:menu:<id>`) minted a breaker nothing ever consults.
 */
function breakerKindOfKey(key: string): CircuitBreakerKind | null {
  if (key === "global") return "global";
  const separator = key.indexOf(":");
  if (separator <= 0 || separator === key.length - 1) return null;
  const prefix = key.slice(0, separator);
  return prefix === "menu" || prefix === "push" ? prefix : null;
}

/** The outlet/branch identity a breaker key guards (`global` for the shared one). */
function breakerIdentityOfKey(key: string): string {
  if (key === "global") return "global";
  const separator = key.indexOf(":");
  return separator > 0 ? key.slice(separator + 1) : key;
}

/**
 * Operator-facing scope label. A menu breaker is keyed by the server branch id
 * and an order-push breaker by the Petpooja terminal restID — they are NOT the
 * same outlet identifier, so the label must say which one it is.
 */
function breakerScopeLabel(kind: CircuitBreakerKind, identity: string): string {
  if (kind === "global") return "Shared gateway requests (all outlets)";
  return kind === "menu"
    ? `Menu sync — branch ${identity}`
    : `Order push — REST ${identity}`;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("log write timeout")), ms)
    ),
  ]);
}

/**
 * Memory fallback stores for SSR / non-DOM test runtimes. Cleared via the
 * shared user-data reset registry on sign-out/account switch so a previous
 * operator's queued KOT payloads cannot remain reachable in memory.
 */
const memoryKeyValueStores = new Set<Map<string, string>>();
registerUserDataResetter(() => {
  for (const memory of memoryKeyValueStores) memory.clear();
});

/** localStorage when it is usable (browser), in-memory fallback only without DOM (SSR/tests). */
function createKeyValueStore() {
  const memory = new Map<string, string>();
  let localStore: Storage | null = null;
  try {
    if (
      typeof localStorage !== "undefined" &&
      localStorage &&
      typeof localStorage.getItem === "function" &&
      typeof localStorage.setItem === "function" &&
      typeof localStorage.removeItem === "function"
    ) {
      localStore = localStorage;
    }
  } catch {
    localStore = null;
  }
  // A browser with inaccessible/absent storage must fail closed on write: a
  // memory-only queue would report an accepted KOT that vanishes on reload.
  const browserWithoutStorage = !localStore && typeof window !== "undefined";
  if (!localStore && !browserWithoutStorage) memoryKeyValueStores.add(memory);
  return {
    get(key: string): string | null {
      if (localStore) {
        try {
          return localStore.getItem(key);
        } catch {
          return null;
        }
      }
      if (browserWithoutStorage) return null;
      return memory.has(key) ? (memory.get(key) as string) : null;
    },
    set(key: string, value: string) {
      if (localStore) {
        // quota/security errors propagate; never silently degrade to memory.
        localStore.setItem(key, value);
        return;
      }
      if (browserWithoutStorage) {
        throw new Error(
          "localStorage unavailable - Petpooja outbox cannot persist on this browser",
        );
      }
      memory.set(key, value);
    },
  };
}

function defaultFunctionsBase(): string {
  const env = import.meta.env as Record<string, string | undefined>;
  if (env.VITE_PETPOOJA_PROXY_URL) return env.VITE_PETPOOJA_PROXY_URL.replace(/\/$/, "");
  if (env.VITE_FUNCTIONS_API_URL) return env.VITE_FUNCTIONS_API_URL.replace(/\/$/, "");
  const projectId = env.VITE_FIREBASE_PROJECT_ID;
  if (projectId) return `https://asia-south1-${projectId}.cloudfunctions.net/api`;
  // A production build with no project id used to guess staging. That is a
  // silent cross-environment write, not a convenience: fail closed instead.
  if (import.meta.env.DEV) {
    return "https://asia-south1-burgonomics-7faa8.cloudfunctions.net/api";
  }
  throw new Error(
    "FATAL: VITE_FIREBASE_PROJECT_ID (or VITE_FUNCTIONS_API_URL) is required — refusing to guess a backend host in a production build.",
  );
}

/**
 * Maps one `GET /admin/stores` server row into the gateway's row shape.
 *
 * Never reads a raw Firestore `stores/{id}` document: the server projects
 * `petpoojaRestId` (or `restId`) from private storage. A store with no link
 * carries an empty string (the page renders "N/A"), never a fabricated id.
 */
export function toGatewayStore(id: string, data: Record<string, any>): GatewayStore {
  const num = (value: unknown): number => {
    const n = typeof value === "string" ? Number(value) : value;
    return typeof n === "number" && Number.isFinite(n) ? n : 0;
  };
  return {
    id,
    // Server-projected branch link (GET /admin/stores). Absent on legacy rows:
    // callers fall back to the storefront id only then — never override a
    // distinct partnerBranchId with it.
    partnerBranchId:
      typeof data.partnerBranchId === "string" && data.partnerBranchId.trim()
        ? data.partnerBranchId.trim()
        : null,
    name: typeof data.name === "string" && data.name ? data.name : id,
    address:
      (typeof data.addressLine1 === "string" && data.addressLine1) ||
      (typeof data.address === "string" && data.address) ||
      "",
    city: typeof data.city === "string" ? data.city : "",
    area: typeof data.area === "string" ? data.area : "",
    lat: num(data.lat ?? data.latitude),
    lng: num(data.lng ?? data.longitude),
    ...(typeof data.phone === "string" && data.phone ? { phone: data.phone } : {}),
    ...(typeof data.imageUrl === "string" || data.imageUrl === null
      ? { imageUrl: data.imageUrl ?? null }
      : {}),
    isOpen: data.isOpen === true,
    isBusy: data.isBusy === true,
    petpoojaRestId:
      (typeof data.restId === "string" && data.restId) ||
      (typeof data.petpoojaRestId === "string" && data.petpoojaRestId) ||
      "",
  };
}

/**
 * The id the SERVER keys menu sync / status / sync logs by for one gateway
 * store: its projected `partnerBranchId`, falling back to the storefront id
 * only when the server sent none (legacy rows). Display keeps using `id`.
 */
export function gatewayStoreBranchId(store: Pick<GatewayStore, "id" | "partnerBranchId">): string {
  const branchId = typeof store.partnerBranchId === "string" ? store.partnerBranchId.trim() : "";
  return branchId || store.id;
}


/**
 * The admin-readable webhook trail collection (W10-R3-F5).
 *
 * It is NOT the server's inbound audit (`pos_webhook_audits`, client-denied)
 * and no writer in this repository appends to it, so reads are expected to be
 * empty. Exported so the console copy and its tests name the same collection.
 */
export const PETPOOJA_WEBHOOK_LOG_COLLECTION = "petpooja_webhook_logs";

const SYNC_LOG_STATUSES = new Set([
  "COMPLETED",
  "FAILED",
  "RUNNING",
  "PENDING",
  "PACKAGING_FALLBACK",
]);
const SYNC_LOG_SCOPES = new Set(["FULL", "INCREMENTAL", "STOCK", "STATUS", "PACKAGING"]);

function isoStringOrNull(value: unknown): string | null {
  // Invalid Date / out-of-range epoch values throw from toISOString(); a bad
  // stored timestamp must read as "not recorded", never crash the feed.
  const toIso = (date: Date): string | null =>
    Number.isNaN(date.getTime()) ? null : date.toISOString();
  if (typeof value === "string" && value.trim()) return value;
  if (value instanceof Date) return toIso(value);
  if (value && typeof value === "object") {
    const v = value as { toDate?: unknown; seconds?: unknown };
    if (typeof v.toDate === "function") {
      try {
        const d = (v.toDate as () => unknown)();
        if (d instanceof Date) return toIso(d);
      } catch {
        return null;
      }
    }
    if (typeof v.seconds === "number" && Number.isFinite(v.seconds)) {
      return toIso(new Date(v.seconds * 1000));
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return toIso(new Date(value));
  }
  return null;
}

/**
 * A stored timestamp as a real Date, through the SAME guarded normalizer the
 * sync-log mapper uses. It accepts a Firestore Timestamp, ISO string, epoch
 * millis, a `{ seconds }` map or a Date, and answers null for anything absent,
 * unparseable or throwing (a `toDate()` that throws used to reject the whole
 * webhook feed).
 */
function dateOrNull(value: unknown): Date | null {
  // Preserve an already-valid Date (or the Date returned by Firestore's
  // toDate()) instead of cloning it, so callers keep the same timestamp object
  // a successful read handed them while invalid/throwing values still map null.
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (value && typeof value === "object" && typeof (value as { toDate?: unknown }).toDate === "function") {
    try {
      const date = (value as { toDate: () => unknown }).toDate();
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
    } catch {
      return null;
    }
  }
  const iso = isoStringOrNull(value);
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Maps one stored `petpooja_sync_logs` row without inventing what is not
 * there: a missing/unknown status stays `UNKNOWN` (never COMPLETED), a
 * missing timestamp stays `null` (never "now"), and the readiness fields
 * the server writes alongside COMPLETED rows are carried through.
 */
export function toSyncLogRecord(id: string, data: Record<string, any>): SyncLogRecord {
  const rawStatus = typeof data.status === "string" ? data.status.toUpperCase() : "";
  const rawScope = typeof data.scope === "string" ? data.scope.toUpperCase() : "";
  const count = (value: unknown): number => {
    const n = numOrNull(value);
    return n === null ? 0 : n;
  };
  return {
    id,
    storeName: stringOrNull(data.storeName) ?? "Unknown Store",
    storeId: typeof data.storeId === "string" ? data.storeId : "",
    scope: (SYNC_LOG_SCOPES.has(rawScope) ? rawScope : "UNKNOWN") as SyncLogRecord["scope"],
    status: (SYNC_LOG_STATUSES.has(rawStatus) ? rawStatus : "UNKNOWN") as SyncLogRecord["status"],
    version: stringOrNull(data.version) ?? "unknown",
    startedAt: isoStringOrNull(data.startedAt),
    finishedAt: isoStringOrNull(data.finishedAt),
    createdAt: data.createdAt ?? null,
    duration: stringOrNull(data.duration) ?? "unknown",
    created: count(data.created),
    updated: count(data.updated),
    deleted: count(data.deleted),
    conflicts: count(data.conflicts),
    // The packaging-fallback writer records its diagnostic in `message`, not
    // `error` (functions branchPricing.ts) — when `error` is absent on a
    // PACKAGING row, that message IS the diagnostic the logs page renders.
    error:
      stringOrNull(data.error) ??
      (rawScope === "PACKAGING" || rawStatus === "PACKAGING_FALLBACK"
        ? stringOrNull(data.message)
        : null),
    simulated: boolOrNull(data.simulated),
    source: stringOrNull(data.source) ?? "unknown",
    catalogueReady: boolOrNull(data.catalogueReady),
    availabilityWarning: stringOrNull(data.availabilityWarning),
    prunedCount: numOrNull(data.prunedCount),
    skippedPruneReason: stringOrNull(data.skippedPruneReason),
    partialWrite: boolOrNull(data.partialWrite),
    syncState:
      data.syncState === "ok" ||
      data.syncState === "degraded" ||
      data.syncState === "failed" ||
      data.syncState === "unknown"
        ? data.syncState
        : null,
    degradedReasons: Array.isArray(data.degradedReasons)
      ? data.degradedReasons.filter((r: unknown): r is string => typeof r === "string")
      : [],
  };
}

/**
 * W8-R3-F4: map a stored webhook row WITHOUT inventing the fields the writer may
 * not have recorded. `createdAt?.toDate?.() || new Date()` stamped the
 * operator's clock on a row with no server timestamp, and `executionTimeMs ?? 0`
 * claimed a 0ms execution that was never measured. Both are null now and the
 * console renders "not recorded".
 *
 * W10-R3-F6: a missing `status`/`type` used to default to `"success"`/`"event"`,
 * so an unrecorded delivery rendered as a green success. Unknown is now modelled
 * explicitly as `"unknown"` and the console renders it as "Not recorded".
 *
 * W10-R3-F5: the row shape is the union of the two write shapes this console can
 * ever be pointed at — the legacy `petpooja_webhook_logs` document and the
 * server-issued `pos_webhook_audits` row
 * (functions/src/modules/petpooja/webhookAudit.ts: `endpoint`, `outcome`,
 * `receivedAt`). Neither field is invented when absent.
 */
export function toWebhookRecord(id: string, data: Record<string, any>): WebhookRecord {
  // W11-R3-F7: only `createdAt.toDate()` was understood, so an ISO string,
  // epoch millis or `{ seconds }` row was dropped, and a toDate() that threw
  // rejected the whole feed. Both timestamps now go through dateOrNull.
  const timestamp = dateOrNull(data?.createdAt);
  const receivedAt = dateOrNull(data?.receivedAt);
  const executionTimeMs =
    typeof data?.executionTimeMs === "number" && Number.isFinite(data.executionTimeMs)
      ? data.executionTimeMs
      : null;
  return {
    id,
    timestamp: timestamp ?? receivedAt,
    storeName: stringOrNull(data?.storeName) ?? "Unknown Store",
    storeId: stringOrNull(data?.storeId) ?? "",
    // Audit rows key the event by `endpoint`; legacy rows by `type`. No
    // fallback label is invented — absent stays "unknown".
    type: stringOrNull(data?.type) ?? stringOrNull(data?.endpoint) ?? "unknown",
    // Audit rows carry their verdict in `outcome`. An absent status is unknown,
    // never a success.
    status: stringOrNull(data?.status) ?? stringOrNull(data?.outcome) ?? "unknown",
    executionTimeMs,
    payload: data?.payload ?? {},
  };
}

export class HttpPetpoojaGateway implements PetpoojaGateway {
  readonly implementation = "live" as const;

  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly outboxKey: string;
  private readonly breakerThreshold: number;

  private breakers = new Map<string, { state: "closed" | "open"; failures: number }>();
  private readonly store = createKeyValueStore();
  private cache = new Map<string, { at: number; data: any }>();
  private calls = 0;
  private failures = 0;
  private lastLatencyMs = 0;
  private lastError: string | null = null;
  /**
   * The last MEASURED bridge health (`getHealth`), or null when no probe has
   * completed yet. `getMetrics` derives the gateway-status gauge from this and
   * the breaker state instead of hard-coding "Live".
   */
  private lastHealthConnected: boolean | null = null;
  private readonly lastSyncAt = new Map<string, string>();
  /** Storefront id -> server partnerBranchId, learned from getStores(). */
  private readonly branchByStoreId = new Map<string, string>();
  /** Storefront id -> Petpooja terminal restID, learned from getStores(). */
  private readonly restByStoreId = new Map<string, string>();

  constructor(opts: HttpGatewayOptions = {}) {
    this.base = (opts.functionsBaseUrl || defaultFunctionsBase()).replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl || fetch.bind(globalThis);
    this.outboxKey = opts.outboxKey || DEFAULT_OUTBOX_KEY;
    this.breakerThreshold = opts.breakerThreshold ?? 5;
  }

  // -- transport ---------------------------------------------------------

  private async authHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
    try {
      const token = await auth.currentUser?.getIdToken();
      if (token) headers["Authorization"] = `Bearer ${token}`;
    } catch {
      // unauthenticated — server decides
    }
    try {
      // /petpooja/pushOrder and /petpooja/syncMenu are App Check-ENROLLED:
      // with enforcement on, a request without this header is 403'd before
      // auth, and the outbox would never drain.
      const { getAppCheckToken } = await import("@/config/firebase");
      const appCheckToken = await getAppCheckToken();
      if (appCheckToken) headers["X-Firebase-AppCheck"] = appCheckToken;
    } catch {
      // Attestation unavailable — server runs monitor mode until enforced.
    }
    return headers;
  }

  private breakerFor(key: string) {
    let b = this.breakers.get(key);
    if (!b) {
      b = { state: "closed", failures: 0 };
      this.breakers.set(key, b);
    }
    return b;
  }

  /**
   * Resolve a caller-supplied target to the breaker keys trip/reset may set.
   *
   * W6-R3-F1: a full key (`push:20412`, `menu:branch_1`, `global`) is used
   * EXACTLY as given — re-prefixing it was the bug. A bare store id keeps the
   * legacy store-level behaviour (both call paths for that outlet) and is
   * matched against existing breaker identities first, so a storefront id
   * still reaches a branch-keyed breaker.
   */
  private breakerKeysFor(target: string): string[] {
    if (breakerKindOfKey(target)) return [target];
    const identities = new Set([target, this.resolveBranchId(target)]);
    const known = [...this.breakers.keys()].filter(
      (key) => breakerKindOfKey(key) !== null && identities.has(breakerIdentityOfKey(key)),
    );
    if (known.length > 0) return known;
    const branchId = this.resolveBranchId(target);
    return [`menu:${branchId}`, `push:${branchId}`];
  }

  /**
   * Resolve a caller-supplied id to the SERVER branch id: a known storefront
   * id maps to its projected partnerBranchId; anything else (already a branch
   * id, or an unknown/legacy id) passes through unchanged as the fallback.
   */
  private resolveBranchId(storeId: string): string {
    return this.branchByStoreId.get(storeId) ?? storeId;
  }

  private recordSuccess(key: string, latencyMs: number) {
    this.calls += 1;
    this.lastLatencyMs = latencyMs;
    const b = this.breakerFor(key);
    b.failures = 0;
    if (b.state !== "open") b.state = "closed";
  }

  private recordFailure(key: string, message: string) {
    this.calls += 1;
    this.failures += 1;
    this.lastError = message;
    const b = this.breakerFor(key);
    b.failures += 1;
    if (b.failures >= this.breakerThreshold) b.state = "open";
  }

  private async get<T>(route: string, breakerKey: string | null = "global"): Promise<T> {
    // W7-R3-F4: the GET path used to consult no breaker at all, so a tripped
    // (or manually opened) breaker only ever failed POSTs while every read —
    // directory, health, status — kept dialling the proxy. Mirror post()'s
    // guard: an OPEN breaker fails fast, before any network call. Recovery is
    // the same explicit reset as POST's (the gateway health matrix hands the
    // real key back), and a breaker that was never created is the closed
    // default, so a read must not mint one.
    //
    // `breakerKey: null` reads the shared bridge WITHOUT breaker bookkeeping:
    // a per-store status read is not a menu/push call and must not create a
    // breaker that then shows up in the override matrix (W8-R3-F2).
    if (breakerKey !== null && this.breakers.get(breakerKey)?.state === "open") {
      throw new Error(`Circuit breaker OPEN for ${breakerKey} — failing fast`);
    }
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${route}`, {
        method: "GET",
        headers: await this.authHeaders(),
      });
    } catch (err) {
      if (breakerKey !== null) {
        this.recordFailure(breakerKey, err instanceof Error ? err.message : "Network error");
      }
      throw err;
    }
    if (!res.ok) {
      const detail = `Server error ${res.status}`;
      if (breakerKey !== null) this.recordFailure(breakerKey, detail);
      throw new Error(detail);
    }
    if (breakerKey !== null) this.recordSuccess(breakerKey, Date.now() - started);
    return (await res.json()) as T;
  }

  private async post<T>(
    route: string,
    body: Record<string, any>,
    breakerKey = "global",
    idempotencyKey?: string
  ): Promise<T> {
    const breaker = this.breakerFor(breakerKey);
    if (breaker.state === "open") {
      throw new Error(`Circuit breaker OPEN for ${breakerKey} — failing fast`);
    }
    const started = Date.now();
    const headers = await this.authHeaders();
    // Mirrors partnerFunctionsApi.apiRequest: the key rides the request so a
    // replayed KOT is recognisable as the same ticket by the server.
    if (idempotencyKey) headers["X-Idempotency-Key"] = idempotencyKey;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${route}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    } catch (err) {
      this.recordFailure(breakerKey, err instanceof Error ? err.message : "Network error");
      throw err;
    }
    if (!res.ok) {
      let detail = `Server error ${res.status}`;
      try {
        const data = await res.json();
        detail = (data as any)?.error || (data as any)?.message || detail;
      } catch {
        // keep status text
      }
      this.recordFailure(breakerKey, detail);
      throw new Error(detail);
    }
    this.recordSuccess(breakerKey, Date.now() - started);
    return (await res.json()) as T;
  }

  private cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return Promise.resolve(hit.data as T);
    return loader().then((data) => {
      this.cache.set(key, { at: Date.now(), data });
      return data;
    });
  }

  // -- outbox ------------------------------------------------------------

  private readOutbox(): OutboxEntry[] {
    try {
      const raw = this.store.get(this.outboxKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private writeOutbox(entries: OutboxEntry[]) {
    // Capacity is checked BEFORE any write: never evict a ticket that has not
    // reached the POS.
    if (entries.length > OUTBOX_CAPACITY) {
      throw new PetpoojaOutboxFullError(OUTBOX_CAPACITY);
    }
    try {
      this.store.set(this.outboxKey, JSON.stringify(entries));
    } catch (err) {
      // Quota / storage failure: the KOT is NOT persisted. Log and rethrow so
      // the caller cannot mistake this for a queued order.
      const detail = err instanceof Error ? err.message : String(err);
      console.error(
        `HttpPetpoojaGateway: outbox write failed (${detail}) — KOT not persisted`
      );
      throw err instanceof Error ? err : new Error(`Petpooja outbox write failed: ${detail}`);
    }
  }

  private enqueueOutbox(
    orderId: string,
    payload: PetpoojaSaveOrderPayload,
    lastError: string | null,
  ) {
    const entries = this.readOutbox();
    if (entries.length >= OUTBOX_CAPACITY) {
      // The 51st ticket would need the oldest one dropped. Refuse instead.
      console.error(
        `HttpPetpoojaGateway: outbox full (${entries.length}/${OUTBOX_CAPACITY}) — KOT for ${orderId} not queued`
      );
      throw new PetpoojaOutboxFullError(OUTBOX_CAPACITY);
    }
    entries.push({
      id: `ob_${Date.now()}_${Math.floor(Math.random() * 1e4)}`,
      orderId,
      payload,
      enqueuedAt: new Date().toISOString(),
      attempts: 0,
      // The enqueue IS a failed push attempt: persist why, so the queues page
      // never shows a blank "No error recorded" for a job that just failed.
      lastError,
      lastAttemptAt: lastError ? new Date().toISOString() : null,
    });
    this.writeOutbox(entries);
  }

  // -- POS-critical paths --------------------------------------------------

  async pushOrder(orderId: string, customOrder?: any, store?: any): Promise<PetpoojaOrderPushResult> {
    if (!customOrder || !store) {
      throw new Error(
        "pushOrder requires the full order and store; an order id alone cannot build a Petpooja payload."
      );
    }
    const payload = mapOrderToPetpoojaSaveOrder(customOrder, store);
    const idempotencyKey = kotIdempotencyKey(orderId);
    let acknowledged = false;
    let pushFailure: unknown = null;
    try {
      // The server answers { success: boolean } and nothing else
      // (functions/src/index.ts:715-729). It has no KOT number or Petpooja
      // order id to return, so the client must not read — or invent — one.
      const res = await this.post<{ success?: boolean } | null>(
        '/petpooja/pushOrder',
        { orderId, order: payload },
        'push:' + payload.restID,
        idempotencyKey,
      );
      // Positive proof only. An HTTP 200 does not mean the POS accepted the
      // KOT, and checking success !== false read a missing or empty body as
      // success — so {} acknowledged an order nothing had accepted and never
      // queued it. Anything other than an explicit true is treated exactly
      // like a network failure: the payload goes to the outbox for replay.
      acknowledged = (res as { success?: boolean } | null | undefined)?.success === true;
    } catch (err) {
      pushFailure = err;
    }
    if (acknowledged) {
      return { acknowledged: true, payload };
    }
    // Not acknowledged: the KOT must be queued. If the outbox refuses (full
    // or unwritable) that error has to reach the caller — returning
    // { acknowledged: false } after a failed enqueue would claim the ticket
    // was safely queued when it was not.
    const pushDetail =
      pushFailure instanceof Error
        ? pushFailure.message
        : "Push was not acknowledged — the proxy returned no { success: true }";
    try {
      this.enqueueOutbox(orderId, payload, pushDetail);
    } catch (queueErr) {
      console.error(
        `HttpPetpoojaGateway: KOT for ${orderId} could not be queued for replay; push failed: ${pushDetail}`,
        queueErr
      );
      throw queueErr;
    }
    return { acknowledged: false, payload };
  }

  async pushMenu(storeId: string): Promise<PetpoojaMenuSyncResult> {
    // The server keys /petpooja/syncMenu by branchId (partnerBranchId) — a
    // storefront id here 403s/404s against a distinct-id outlet. Resolve the
    // projected branch id (learned in getStores) with the caller's id only as
    // the legacy fallback.
    const branchId = this.resolveBranchId(storeId);
    try {
      const res = await this.post<{
        itemCount?: number;
        categoriesCount?: number;
        syncedItems?: number;
        syncedCategories?: number;
        catalogueReady?: boolean | null;
        availabilityWarning?: string | null;
        syncState?: "ok" | "degraded" | "failed" | "unknown" | null;
        degradedReasons?: string[];
        prunedCount?: number | null;
        skippedPruneReason?: string | null;
        simulated?: boolean | null;
        error?: string | null;
      }>(
        "/petpooja/syncMenu",
        { branchId, mode: "full" },
        `menu:${branchId}`,
      );
      const itemsSynced = res.itemCount ?? res.syncedItems ?? 0;
      const categoriesCount = res.categoriesCount ?? res.syncedCategories ?? 0;
      const syncedAt = new Date().toISOString();
      // Only a sync that left an orderable catalogue counts as the store's
      // last-sync time; an empty/not-ready ingest must not stamp "synced".
      if (res.syncState !== "failed" && !(res.catalogueReady === false && itemsSynced === 0)) {
        this.lastSyncAt.set(branchId, syncedAt);
        if (branchId !== storeId) this.lastSyncAt.set(storeId, syncedAt);
      }
      // Sync logging is server-side (`petpooja_sync_logs` is `allow write: if
      // false`); the server already records this push.
      return {
        itemsSynced,
        syncedAt,
        categoriesCount,
        addonGroupsCount: 0,
        catalogueReady: res.catalogueReady ?? null,
        availabilityWarning: res.availabilityWarning ?? null,
        syncState: res.syncState ?? null,
        degradedReasons: res.degradedReasons ?? [],
        prunedCount: res.prunedCount ?? null,
        skippedPruneReason: res.skippedPruneReason ?? null,
        simulated: res.simulated ?? null,
        error: res.error ?? null,
      };
    } catch (err) {
      // A failed push RESOLVES as a failed result (existing contract for the
      // breaker/metrics path) — but it must carry `syncState: "failed"` and
      // the server's error text so no caller can read it as a success.
      return {
        itemsSynced: 0,
        syncedAt: new Date().toISOString(),
        categoriesCount: 0,
        addonGroupsCount: 0,
        syncState: "failed",
        degradedReasons: ["sync_error"],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * One real catalogue pull, shared by full/incremental/stock.
   *
   * `/petpooja/syncMenu` is the ONLY live catalogue route (its request schema
   * takes just `branchId`); the pull carries the item availability flags, so a
   * stock reconciliation IS this pull — never a `/health` ping.
   *
   * `requiresStockData` (mode "stock") refuses to call a zero-item ingest a
   * success. The old stock path answered `syncState: "ok"` after GET /health,
   * which proved the bridge answered and said nothing about stock; an empty
   * pull is now degraded with `no_stock_items`, never "ok".
   */
  private async menuPullReport(
    storeId: string,
    started: number,
    requiresStockData: boolean,
  ): Promise<SyncReport> {
    const res = await this.pushMenu(storeId);
    const ms = Date.now() - started;
    const pulledItems = res.itemsSynced;
    const missingStockData = requiresStockData && pulledItems <= 0;
    const serverFailed = res.syncState === "failed" || !!res.error;
    const degraded =
      !serverFailed &&
      (res.syncState === "degraded" ||
        res.catalogueReady === false ||
        !!res.availabilityWarning ||
        missingStockData);
    const reasons = [...(res.degradedReasons ?? [])];
    if (missingStockData && !reasons.includes("no_stock_items")) reasons.push("no_stock_items");
    return {
      currentVersion: `live-${new Date().toISOString().slice(0, 10)}`,
      // A degraded/failed/empty ingest is not a successful version, even when
      // it wrote rows — only a clean sync with real items earns "live".
      lastSuccessfulVersion:
        pulledItems > 0 && !serverFailed && !degraded ? "live" : "none",
      started: new Date(started).toISOString(),
      finished: new Date().toISOString(),
      duration: `${(ms / 1000).toFixed(1)}s`,
      created: 0,
      updated: pulledItems,
      deleted: 0,
      categories: res.categoriesCount,
      modifiers: 0,
      errors: serverFailed ? 1 : pulledItems > 0 || missingStockData ? 0 : 1,
      warnings: degraded ? 1 : 0,
      conflicts: 0,
      simulated: res.simulated === true,
      syncState: serverFailed ? "failed" : missingStockData ? "degraded" : (res.syncState ?? (pulledItems > 0 ? "ok" : "failed")),
      degradedReasons: reasons,
      catalogueReady: res.catalogueReady ?? null,
      error: res.error ?? null,
    };
  }

  async runSync(storeId: string, mode: "full" | "incremental" | "stock" | "status"): Promise<SyncReport> {
    const started = Date.now();
    if (mode === "full" || mode === "incremental") {
      return this.menuPullReport(storeId, started, false);
    }
    if (mode === "stock") {
      // Stock lives in the same catalogue pull as the menu; there is no
      // separate stock endpoint, so this must not fall through to /health.
      return this.menuPullReport(storeId, started, true);
    }
    // mode "status": a reachability probe of the Functions bridge. GET /health
    // says the host answers — it proves nothing about catalogue, stock or
    // credentials, so the report never claims a successful version.
    try {
      await this.get("/health", `menu:${this.resolveBranchId(storeId)}`);
      const ms = Date.now() - started;
      return {
        currentVersion: `gateway-ping-${new Date().toISOString().slice(0, 10)}`,
        lastSuccessfulVersion: "none",
        started: new Date(started).toISOString(),
        finished: new Date().toISOString(),
        duration: `${(ms / 1000).toFixed(1)}s`,
        created: 0,
        updated: 0,
        deleted: 0,
        categories: 0,
        modifiers: 0,
        errors: 0,
        warnings: 0,
        conflicts: 0,
        simulated: false,
        syncState: "ok",
        degradedReasons: [],
        catalogueReady: null,
        error: null,
      };
    } catch (err) {
      const ms = Date.now() - started;
      return {
        currentVersion: `gateway-ping-${new Date().toISOString().slice(0, 10)}`,
        lastSuccessfulVersion: "none",
        started: new Date(started).toISOString(),
        finished: new Date().toISOString(),
        duration: `${(ms / 1000).toFixed(1)}s`,
        created: 0,
        updated: 0,
        deleted: 0,
        categories: 0,
        modifiers: 0,
        errors: 1,
        warnings: 0,
        conflicts: 0,
        simulated: false,
        syncState: "failed",
        degradedReasons: ["sync_error"],
        catalogueReady: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // -- reads ---------------------------------------------------------------

  async getStores(): Promise<GatewayStore[]> {
    // Load the staff-authenticated, branch-scoped directory from GET /admin/stores
    // (never raw Firestore `stores`), following `nextCursor` to the end.
    // A read failure REJECTS so the page renders an error instead of an empty fleet.
    const rows: GatewayStore[] = [];
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    do {
      const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const page = await this.get<{
        stores?: Array<Record<string, any>>;
        nextCursor?: string | null;
      }>(`/admin/stores${qs}`);
      const items = Array.isArray(page?.stores) ? page.stores : [];
      for (const item of items) {
        if (!item || typeof item.id !== "string" || !item.id) continue;
        const store = toGatewayStore(item.id, item);
        rows.push(store);
        // Learn the distinct-id mapping now so later sync/status/log calls
        // made with the storefront id still reach the server's branch key.
        const branchId = gatewayStoreBranchId(store);
        if (branchId && branchId !== store.id) this.branchByStoreId.set(store.id, branchId);
        // Learn the terminal identity too: getStoreStatus keys the order-push
        // breaker by `push:<restId>` and scopes outbox counts by the payload's
        // restID, neither of which is derivable from the storefront id.
        if (store.petpoojaRestId) this.restByStoreId.set(store.id, store.petpoojaRestId);
      }
      const next =
        typeof page?.nextCursor === "string" && page.nextCursor.trim()
          ? page.nextCursor.trim()
          : undefined;
      if (!next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    } while (cursor);
    return rows;
  }

  async getStoreStatus(storeId: string): Promise<StoreOperationalState> {
    const branchId = this.resolveBranchId(storeId);
    const restId = this.restByStoreId.get(storeId) ?? "";
    // W8-R3-F2: report BOTH call paths this outlet owns, from the same
    // identities `storeBreakerKeys` uses (`menu:<branchId>` +
    // `push:<restId>`). Reading only the menu breaker hid a stuck order-push
    // path; a read must not create either breaker, so this inspects the map
    // directly instead of calling `breakerFor`.
    const breakerKeys = restId
      ? [`menu:${branchId}`, `push:${restId}`]
      : [`menu:${branchId}`];
    const circuitBreaker =
      breakerKeys.some((key) => this.breakers.get(key)?.state === "open") ? "open" : "closed";
    // Consult an EXISTING menu breaker (so an open one still fails fast, per
    // W7-R3-F4) but never create one: a status read must not mint a breaker.
    const menuKey = `menu:${branchId}`;
    const readBreakerKey = this.breakers.has(menuKey) ? menuKey : null;
    // Scope the queue figures to THIS outlet's terminal: the outbox is shared,
    // so counting every queued order made a quiet store look stalled.
    const outletQueue = restId
      ? this.readOutbox().filter((entry) => entry.payload?.restID === restId)
      : [];
    const queueState = outletQueue.length > 0 ? "waiting" : "idle";
    const retryCount = outletQueue.length;
    // One lookup, reused by both exits: a failed status probe must not erase
    // the last successful push timestamp ("Never") — that is a different fact
    // from "the probe did not answer".
    const lastSyncTime =
      this.lastSyncAt.get(branchId) ?? this.lastSyncAt.get(storeId) ?? 'Never';
    try {
      // Server exposes GET /health on the API root; per-store Petpooja
      // terminal state is not queryable, so terminal fields stay standby.
      // No breaker is minted here: only an already-existing menu breaker is
      // consulted so its OPEN state fails fast.
      const res = await this.cached(`status:${branchId}`, () =>
        this.get<any>("/health", readBreakerKey)
      );
      const online = res?.status === "healthy";
      // /health proves the bridge answers, not that credentials are linked or
      // that a catalog sync ran.
      return {
        storeId,
        menuVersion: 'Unknown',
        lastSuccessfulVersion: 'Unknown',
        lastSyncTime,
        webhookStatus: "standby",
        circuitBreaker,
        queueState,
        retryCount,
        apiCredentialsLinked: 'unknown',
        webhookSecretLinked: false,
        posTerminalOnline: online,
      };
    } catch {
      return {
        storeId,
        menuVersion: "Unknown",
        lastSuccessfulVersion: "Unknown",
        // Keep the last known successful sync; only webhookStatus degrades.
        lastSyncTime,
        webhookStatus: "degraded",
        circuitBreaker,
        queueState,
        retryCount,
        apiCredentialsLinked: 'unknown',
        webhookSecretLinked: false,
        posTerminalOnline: false,
      };
    }
  }

  async getHealth(): Promise<GatewayHealth> {
    const outboxDepth = this.readOutbox().length;
    let connected = false;
    let message = "Petpooja proxy unreachable";
    let latencyMs = 0;
    try {
      const started = Date.now();
      const res = await this.get<{ status?: string }>("/health");
      latencyMs = Date.now() - started;
      connected = res?.status === "healthy";
      message = !connected
        ? "API reachable but reports unhealthy"
        : outboxDepth > 0
          ? `Relay reachable — ${outboxDepth} order(s) queued for retry`
          : "Relay reachable — Petpooja vendor link not verified";
    } catch (err) {
      message = err instanceof Error ? err.message : message;
    }
    const openBreakers = [...this.breakers.values()].filter((b) => b.state === "open").length;
    // Record the measurement for getMetrics (a failed probe is a measurement
    // too: it proves the bridge did not answer).
    this.lastHealthConnected = connected;
    return {
      status: connected ? "healthy" : "degraded",
      connected,
      message,
      services: [
        {
          service: "Petpooja POS API Bridge",
          status: connected ? "healthy" : "failing",
          latencyMs,
          details: connected ? `Reachable via ${this.base} (vendor credentials not probed)` : message,
        },
        {
          service: "Order Push Outbox",
          status: outboxDepth > 0 ? "degraded" : "healthy",
          latencyMs: 0,
          details: `${outboxDepth} queued order(s)`,
        },
      ],
      circuitBreakers: [...this.breakers.entries()].map(([key, b]) => {
        const kind = breakerKindOfKey(key) ?? "global";
        const identity = breakerIdentityOfKey(key);
        return {
          // The real map key — the override matrix hands this back verbatim.
          key,
          kind,
          storeId: identity,
          // Human scope label; never the raw `menu:`/`push:` key.
          storeName: breakerScopeLabel(kind, identity),
          // Only an order-push breaker is keyed by the Petpooja terminal ID.
          restId: kind === "push" ? identity : "—",
          state: b.state,
          failureCount: b.failures,
          maxFailures: this.breakerThreshold,
        };
      }),
      cacheMetrics: {
        sizeBytes: 0,
        sizeFormatted: `${this.cache.size} keys`,
        keyCount: this.cache.size,
        hitRate: 0,
        status: this.cache.size > 0 ? "Active" : "Idle",
      },
    };
  }

  async getSyncLogs(storeId?: string): Promise<SyncLogRecord[]> {
    try {
      // Per-store when the caller names one: an unfiltered limit(50) across
      // every outlet can crowd a quiet store's rows out of the ledger page.
      const constraints: any[] = [];
      // Sync-log rows are keyed by the server branch id, not the storefront
      // id — resolve a storefront caller to its branch (fallback: as-is).
      if (storeId) constraints.push(where("storeId", "==", this.resolveBranchId(storeId)));
      constraints.push(orderBy("createdAt", "desc"), limit(50));
      const snap = await getDocs(
        query(collection(db, "petpooja_sync_logs"), ...constraints)
      );
      return snap.docs.map((d) => toSyncLogRecord(d.id, d.data()));
    } catch (err) {
      // E10 (session 20261129): a failed read must not look like an empty
      // ledger. Returning [] here made a denied/offline read render as
      // "No sync logs recorded yet", hiding an outage from the operator.
      console.warn("HttpPetpoojaGateway: sync log read failed:", err);
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  /**
   * W10-R3-F5: `petpooja_webhook_logs` is the ONLY webhook trail a client may
   * read (`firestore.rules`: admin read, no writes). The server's real inbound
   * audit lives in `pos_webhook_audits`, which the same rules deny to every
   * client, and nothing in this repository writes `petpooja_webhook_logs` — so
   * this read is expected to be empty and the console says exactly that. A
   * failed read still rejects (E10) so an outage never looks like a quiet day.
   */
  async getWebhookLogs(): Promise<WebhookRecord[]> {
    try {
      const snap = await getDocs(
        query(collection(db, PETPOOJA_WEBHOOK_LOG_COLLECTION), orderBy("createdAt", "desc"), limit(50))
      );
      return snap.docs.map((d) => toWebhookRecord(d.id, d.data()));
    } catch (err) {
      // Same honesty rule as getSyncLogs (E10): a denied/offline read must not
      // render as "no webhooks received". Returning [] here made an outage look
      // like a quiet integration. Log the reason, then rethrow so the caller's
      // query error state — not an empty table — is what the operator sees.
      console.warn("HttpPetpoojaGateway: webhook log read failed:", err);
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  subscribeWebhookLogs(
    onLogs: (logs: WebhookRecord[]) => void,
    onError?: (err: Error) => void
  ): () => void {
    try {
      // Same honest source as getWebhookLogs: a live browser subscription to a
      // collection no server writer feeds. The page labels it as a browser feed,
      // never as a delivery monitor.
      return onSnapshot(
        query(
          collection(db, PETPOOJA_WEBHOOK_LOG_COLLECTION),
          orderBy("createdAt", "desc"),
          limit(50),
        ),
        (snap) => {
          onLogs(snap.docs.map((d) => toWebhookRecord(d.id, d.data())));
        },
        (err) => onError?.(err as Error)
      );
    } catch (err) {
      onError?.(err as Error);
      return () => undefined;
    }
  }

  // -- ops -------------------------------------------------------------------

  /**
   * Replay queued KOT pushes through POST /petpooja/pushOrder.
   *
   * W7-R3-F3: `id` used to be ignored, so the stores page's "Replay Webhook"
   * button — which passes ONE outlet's id — replayed EVERY outlet's queued
   * orders. An optional `scope.restId` narrows the replay to the entries whose
   * payload carries that Petpooja terminal id; every other entry stays queued
   * and is never posted. No scope keeps the original whole-outbox behaviour
   * used by the queues page's "retry everything" action.
   */
  async replayWebhook(
    _id: string,
    scope?: ReplayWebhookScope,
  ): Promise<ReplayWebhookResult> {
    const entries = this.readOutbox();
    if (entries.length === 0) return { acknowledged: true, replayed: 0, remaining: 0 };
    const scopedRestId = typeof scope?.restId === "string" ? scope.restId.trim() : "";
    const inScope = (entry: OutboxEntry) =>
      !scopedRestId || entry.payload?.restID === scopedRestId;
    const targeted = entries.filter(inScope);
    if (targeted.length === 0) {
      // Nothing belongs to this outlet: report that, and leave the rest of the
      // outbox untouched rather than replaying another store's KOTs.
      return { acknowledged: true, replayed: 0, remaining: entries.length };
    }
    // Replacement entries for whichever targeted pushes were not acknowledged.
    const replaced = new Map<string, OutboxEntry>();
    let replayed = 0;
    for (const entry of targeted) {
      // Bounded: the console prints "Attempt N of maxAttempts", so the counter
      // must never run past the cap ("Attempt 30 of 10").
      const attempts = Math.min(
        (Number.isFinite(entry.attempts) ? Math.max(0, entry.attempts) : 0) + 1,
        MAX_OUTBOX_ATTEMPTS,
      );
      const attemptedAt = new Date().toISOString();
      try {
        const res = await this.post<{ success?: boolean } | null>(
          "/petpooja/pushOrder",
          { orderId: entry.orderId, order: entry.payload },
          `push:${entry.payload.restID}`,
          // Same key the original push used: a replay after a lost response
          // is the same ticket, not a new one.
          kotIdempotencyKey(entry.orderId)
        );
        // Same positive-proof rule as pushOrder: only an explicit
        // success: true may clear an outbox entry. An HTTP 200 with an empty
        // or undefined body proves nothing and must STAY queued for replay.
        if ((res as { success?: boolean } | null | undefined)?.success !== true) {
          replaced.set(entry.id, {
            ...entry,
            attempts,
            lastError:
              "Replay was not acknowledged — the proxy returned no { success: true }",
            lastAttemptAt: attemptedAt,
          });
        } else {
          replayed += 1;
        }
      } catch (err) {
        replaced.set(entry.id, {
          ...entry,
          attempts,
          lastError:
            err instanceof Error && err.message ? err.message : "Replay failed",
          lastAttemptAt: attemptedAt,
        });
      }
    }
    // Merge the replay results into the CURRENT outbox, not the pre-await
    // snapshot: a KOT enqueued while a replay POST was in flight (e.g. an
    // offline bump during reconnect) lives only in the latest storage value,
    // and writing the stale snapshot's `remaining` deleted it. Only entry ids
    // this pass handled are retired/updated; every other current entry is
    // carried through untouched, and an entry cleared during the replay is
    // never resurrected.
    const handledIds = new Set(targeted.map((entry) => entry.id));
    const latest = this.readOutbox();
    const remaining = latest.flatMap((entry) => {
      if (!handledIds.has(entry.id)) return [entry];
      const replacement = replaced.get(entry.id);
      if (!replacement) return []; // acknowledged in this pass
      return [
        {
          ...entry,
          attempts: replacement.attempts,
          lastError: replacement.lastError,
          lastAttemptAt: replacement.lastAttemptAt,
        },
      ];
    });
    this.writeOutbox(remaining);
    return {
      acknowledged: replaced.size === 0,
      replayed,
      remaining: remaining.length,
    };
  }

  /**
   * Manually open the breaker(s) behind `target`. A full breaker key
   * (`push:<restId>`, `menu:<branchId>`, `global`) is mutated exactly — no
   * re-prefixing; a bare store id is the legacy store-level shorthand.
   */
  async tripBreaker(target: string): Promise<void> {
    for (const key of this.breakerKeysFor(target)) {
      this.breakerFor(key).state = "open";
    }
  }

  /** Close and zero the breaker(s) behind `target` (same identity rules). */
  async resetBreaker(target: string): Promise<void> {
    for (const key of this.breakerKeysFor(target)) {
      const breaker = this.breakerFor(key);
      breaker.state = "closed";
      breaker.failures = 0;
    }
  }

  /**
   * Every breaker key that belongs to ONE outlet, from its real identities.
   *
   * W7-R3-F2: `breakerKeysFor(store.id)` resolves the STOREFRONT id against
   * branch identities, so an outlet whose order-push breaker is keyed by the
   * Petpooja terminal restID (`push:rest_1`) was never reached — the page
   * closed nothing and toasted success. This resolves both call paths from the
   * outlet's own ids and folds in any breaker already keyed by one of them.
   */
  private storeBreakerKeys(store: PetpoojaStoreBreakerTarget): string[] {
    const storefrontId = typeof store.id === "string" ? store.id.trim() : "";
    const branchId =
      (typeof store.partnerBranchId === "string" && store.partnerBranchId.trim()) ||
      this.resolveBranchId(storefrontId);
    const restId = typeof store.petpoojaRestId === "string" ? store.petpoojaRestId.trim() : "";
    const identities = new Set<string>();
    if (storefrontId) identities.add(storefrontId);
    if (branchId) identities.add(branchId);
    if (restId) identities.add(restId);
    const keys = new Set<string>();
    if (branchId) keys.add(`menu:${branchId}`);
    if (restId) keys.add(`push:${restId}`);
    for (const key of this.breakers.keys()) {
      if (breakerKindOfKey(key) === null) continue;
      if (identities.has(breakerIdentityOfKey(key))) keys.add(key);
    }
    return [...keys];
  }

  /**
   * Close every breaker this outlet can own (menu + order push) and return the
   * keys that were reset, so the caller can report what changed and then read
   * the state back instead of asserting it.
   */
  async resetStoreBreakers(store: PetpoojaStoreBreakerTarget): Promise<string[]> {
    const keys = this.storeBreakerKeys(store);
    for (const key of keys) {
      const breaker = this.breakerFor(key);
      breaker.state = "closed";
      breaker.failures = 0;
    }
    return keys;
  }

  async flushCache(): Promise<{ flushed: boolean; message: string }> {
    const keys = this.cache.size;
    this.cache.clear();
    return { flushed: true, message: `Live gateway cache flushed (${keys} keys).` };
  }

  async getMetrics(): Promise<GatewayMetrics> {
    const outboxDepth = this.readOutbox().length;
    const openBreakersCount = [...this.breakers.values()].filter((b) => b.state === "open").length;
    // W11-R3-F1: the gauge used to be a literal `1`, so the console showed
    // "Live" even when the health probe had just failed. It is Live only from
    // a MEASURED healthy probe with no open breaker; before any probe (or
    // after a failed one) the honest value is Standby.
    const gatewayStatus =
      this.lastHealthConnected === true && openBreakersCount === 0 ? 1 : 0;
    return {
      connectedStoresCount: 0,
      totalStoresCount: 0,
      syncSuccessRate: this.calls > 0 ? (this.calls - this.failures) / this.calls : 0,
      openBreakersCount,
      queueStatusLabel: outboxDepth > 0 ? "WAITING" : "IDLE",
      timeSeries: [],
      menuSyncDuration: [],
      prometheusText: [
        "# HELP petpooja_api_calls_total Live Petpooja proxy calls",
        "# TYPE petpooja_api_calls_total counter",
        `petpooja_api_calls_total ${this.calls}`,
        "# HELP petpooja_api_failures_total Failed Petpooja proxy calls",
        "# TYPE petpooja_api_failures_total counter",
        `petpooja_api_failures_total ${this.failures}`,
        "# HELP petpooja_outbox_depth Queued order pushes awaiting retry",
        "# TYPE petpooja_outbox_depth gauge",
        `petpooja_outbox_depth ${outboxDepth}`,
        "# HELP petpooja_gateway_status Gateway operational status (0=Standby, 1=Live)",
        "# TYPE petpooja_gateway_status gauge",
        `petpooja_gateway_status ${gatewayStatus}`,
      ].join("\n"),
      simulated: false,
    };
  }

  async getAlerts(): Promise<GatewayAlert[]> {
    const alerts: GatewayAlert[] = [];
    const outboxDepth = this.readOutbox().length;
    if (outboxDepth > 0) {
      alerts.push({
        id: "outbox-depth",
        type: "warning",
        title: `${outboxDepth} order push(es) queued`,
        message: "Orders are safe in the outbox — use Replay to retry the Petpooja push.",
        timestamp: new Date().toISOString(),
      });
    }
    for (const [key, b] of this.breakers.entries()) {
      if (b.state === "open") {
        alerts.push({
          id: `breaker-${key}`,
          type: "error",
          title: `Circuit breaker OPEN (${key})`,
          message: `${b.failures} consecutive failures — calls fail fast to the outbox.`,
          timestamp: new Date().toISOString(),
        });
      }
    }
    if (this.lastError && outboxDepth === 0 && openBreakersCount(this.breakers) === 0) {
      alerts.push({
        id: "last-error",
        type: "info",
        title: "Last proxy error",
        message: this.lastError,
        timestamp: new Date().toISOString(),
      });
    }
    return alerts;
  }

  async getQueues(): Promise<QueueOverview> {
    const outbox = this.readOutbox();
    // W2-R3-F4: derive state/counts/error from the persisted entry instead of
    // hard-coding `waiting` + `errorMessage: null` + `failedJobsCount: 0`.
    const jobs = outbox.map((e) => {
      const attempts = Math.min(
        Number.isFinite(e.attempts) ? Math.max(0, e.attempts) : 0,
        MAX_OUTBOX_ATTEMPTS,
      );
      const exhausted = attempts >= MAX_OUTBOX_ATTEMPTS;
      return {
        id: e.id,
        name: `pushOrder ${e.orderId}`,
        queue: "petpooja-outbox",
        // Exhausted retries are failed, not still "waiting" — the entry stays
        // queued because replay is the only recovery once the POS returns.
        state: exhausted ? ("failed" as const) : ("waiting" as const),
        attempts,
        maxAttempts: MAX_OUTBOX_ATTEMPTS,
        createdAt: e.enqueuedAt,
        processedAt: e.lastAttemptAt ?? null,
        durationMs: null,
        payload: { orderId: e.orderId },
        errorMessage: e.lastError ?? null,
      };
    });
    const failedJobsCount = jobs.filter((job) => job.state === "failed").length;
    return {
      status: outbox.length > 0 ? "active" : "standby",
      activeJobsCount: 0,
      waitingJobsCount: jobs.length - failedJobsCount,
      failedJobsCount,
      delayedJobsCount: 0,
      completedJobsCount: 0,
      jobs,
    };
  }

  // -- private ---------------------------------------------------------------

}

function openBreakersCount(breakers: Map<string, { state: string }>): number {
  return [...breakers.values()].filter((b) => b.state === "open").length;
}
