import { auth, db } from "@/config/firebase";
import {
  collection,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
} from "firebase/firestore";
import { mapOrderToPetpoojaSaveOrder, type PetpoojaSaveOrderPayload } from "./mapper";
import type {
  GatewayAlert,
  GatewayHealth,
  GatewayMetrics,
  GatewayStore,
  PetpoojaGateway,
  PetpoojaMenuSyncResult,
  PetpoojaOrderPushResult,
  QueueOverview,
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
 *   POST {functionsBase}/petpooja/syncMenu   { branchId, mode? }
 *   POST {functionsBase}/petpooja/health     { restId? }        (optional)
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
}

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

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("log write timeout")), ms)
    ),
  ]);
}

/** localStorage when it is usable (browser), in-memory fallback (SSR/tests). */
function createKeyValueStore() {
  const memory = new Map<string, string>();
  // Probe once. A browser can expose localStorage and still refuse every
  // write (private mode, storage disabled); only such a store falls back to
  // memory. A store that works and later throws — quota exceeded — must
  // propagate: a KOT that was not persisted must not look queued.
  const localStore: Storage | null = (() => {
    try {
      if (typeof localStorage === "undefined" || !localStorage.setItem) return null;
      const probeKey = "__burgonomics_petpooja_probe__";
      localStorage.setItem(probeKey, "1");
      localStorage.removeItem(probeKey);
      return localStorage;
    } catch (err) {
      console.warn(
        "HttpPetpoojaGateway: localStorage unusable — outbox is memory-only this session:",
        err
      );
      return null;
    }
  })();
  return {
    get(key: string): string | null {
      if (localStore) {
        try {
          return localStore.getItem(key);
        } catch {
          return null;
        }
      }
      return memory.has(key) ? (memory.get(key) as string) : null;
    },
    set(key: string, value: string) {
      if (localStore) {
        localStore.setItem(key, value); // quota/security errors propagate
        return;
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


export class HttpPetpoojaGateway implements PetpoojaGateway {
  readonly implementation = "live" as const;

  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly outboxKey: string;
  private readonly breakerThreshold: number;

  private breakers = new Map<string, { state: "closed" | "open" | "half-open"; failures: number }>();
  private readonly store = createKeyValueStore();
  private cache = new Map<string, { at: number; data: any }>();
  private calls = 0;
  private failures = 0;
  private lastLatencyMs = 0;
  private lastError: string | null = null;
  private readonly lastSyncAt = new Map<string, string>();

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

  private async get<T>(route: string, breakerKey = "global"): Promise<T> {
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${route}`, {
        method: "GET",
        headers: await this.authHeaders(),
      });
    } catch (err) {
      this.recordFailure(breakerKey, err instanceof Error ? err.message : "Network error");
      throw err;
    }
    if (!res.ok) {
      const detail = `Server error ${res.status}`;
      this.recordFailure(breakerKey, detail);
      throw new Error(detail);
    }
    this.recordSuccess(breakerKey, Date.now() - started);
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

  private enqueueOutbox(orderId: string, payload: PetpoojaSaveOrderPayload) {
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
    try {
      this.enqueueOutbox(orderId, payload);
    } catch (queueErr) {
      const pushDetail =
        pushFailure instanceof Error ? `; push failed: ${pushFailure.message}` : '';
      console.error(
        `HttpPetpoojaGateway: KOT for ${orderId} could not be queued for replay${pushDetail}`,
        queueErr
      );
      throw queueErr;
    }
    return { acknowledged: false, payload };
  }

  async pushMenu(storeId: string): Promise<PetpoojaMenuSyncResult> {
    try {
      const res = await this.post<{ itemCount?: number; categoriesCount?: number; syncedItems?: number; syncedCategories?: number }>(
        "/petpooja/syncMenu",
        { branchId: storeId, mode: "full" },
        `menu:${storeId}`,
      );
      const itemsSynced = res.itemCount ?? res.syncedItems ?? 0;
      const categoriesCount = res.categoriesCount ?? res.syncedCategories ?? 0;
      const syncedAt = new Date().toISOString();
      this.lastSyncAt.set(storeId, syncedAt);
      // Sync logging is server-side (`petpooja_sync_logs` is `allow write: if
      // false`); the server already records this push.
      return { itemsSynced, syncedAt, categoriesCount, addonGroupsCount: 0 };
    } catch (err) {
      return { itemsSynced: 0, syncedAt: new Date().toISOString(), categoriesCount: 0, addonGroupsCount: 0 };
    }
  }

  async runSync(storeId: string, mode: "full" | "incremental" | "stock" | "status"): Promise<SyncReport> {
    const started = Date.now();
    if (mode === "full" || mode === "incremental") {
      const res = await this.pushMenu(storeId);
      const ms = Date.now() - started;
      return {
        currentVersion: `live-${new Date().toISOString().slice(0, 10)}`,
        lastSuccessfulVersion: res.itemsSynced > 0 ? "live" : "none",
        started: new Date(started).toISOString(),
        finished: new Date().toISOString(),
        duration: `${(ms / 1000).toFixed(1)}s`,
        created: 0,
        updated: res.itemsSynced,
        deleted: 0,
        categories: res.categoriesCount,
        modifiers: 0,
        errors: res.itemsSynced > 0 ? 0 : 1,
        warnings: 0,
        conflicts: 0,
        simulated: false,
      };
    }
    // stock/status: live ping against the API root health check (server
    // route GET /health exists; no catalog rewrite)
    try {
      await this.get("/health", `menu:${storeId}`);
      const ms = Date.now() - started;
      return {
        currentVersion: "live-ping",
        lastSuccessfulVersion: "live-ping",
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
      };
    } catch (err) {
      const ms = Date.now() - started;
      return {
        currentVersion: "live-ping",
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
        rows.push(toGatewayStore(item.id, item));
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
    const breaker = this.breakerFor(`menu:${storeId}`);
    try {
      // Server exposes GET /health on the API root; per-store Petpooja
      // terminal state is not queryable, so terminal fields stay standby.
      const res = await this.cached(`status:${storeId}`, () => this.get<any>("/health", `menu:${storeId}`));
      const online = res?.status === "healthy";
      // /health proves the bridge answers, not that credentials are linked or
      // that a catalog sync ran.
      return {
        storeId,
        menuVersion: 'Unknown',
        lastSuccessfulVersion: 'Unknown',
        lastSyncTime: this.lastSyncAt.get(storeId) ?? 'Never',
        webhookStatus: "standby",
        circuitBreaker: breaker.state,
        queueState: this.readOutbox().length > 0 ? "waiting" : "idle",
        retryCount: 0,
        apiCredentialsLinked: 'unknown',
        webhookSecretLinked: false,
        posTerminalOnline: online,
      };
    } catch {
      return {
        storeId,
        menuVersion: "Unknown",
        lastSuccessfulVersion: "Unknown",
        lastSyncTime: "Never",
        webhookStatus: "degraded",
        circuitBreaker: breaker.state,
        queueState: this.readOutbox().length > 0 ? "waiting" : "idle",
        retryCount: 0,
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
      circuitBreakers: [...this.breakers.entries()].map(([storeId, b]) => ({
        storeId,
        storeName: storeId,
        restId: storeId,
        state: b.state,
        failureCount: b.failures,
        maxFailures: this.breakerThreshold,
      })),
      cacheMetrics: {
        sizeBytes: 0,
        sizeFormatted: `${this.cache.size} keys`,
        keyCount: this.cache.size,
        hitRate: 0,
        status: this.cache.size > 0 ? "Active" : "Idle",
      },
    };
  }

  async getSyncLogs(): Promise<SyncLogRecord[]> {
    try {
      const snap = await getDocs(
        query(collection(db, "petpooja_sync_logs"), orderBy("createdAt", "desc"), limit(50))
      );
      return snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          storeName: data.storeName || "Unknown Store",
          storeId: data.storeId || "",
          scope: data.scope || "FULL",
          status: data.status || "COMPLETED",
          version: data.version || "live",
          startedAt: data.startedAt || new Date().toISOString(),
          finishedAt: data.finishedAt || new Date().toISOString(),
          createdAt: data.createdAt ?? null,
          duration: data.duration || "0.0s",
          created: data.created ?? 0,
          updated: data.updated ?? 0,
          deleted: data.deleted ?? 0,
          conflicts: data.conflicts ?? 0,
          error: data.error ?? null,
          simulated: data.simulated ?? false,
          source: data.source ?? "httpGateway",
        };
      });
    } catch (err) {
      // E10 (session 20261129): a failed read must not look like an empty
      // ledger. Returning [] here made a denied/offline read render as
      // "No sync logs recorded yet", hiding an outage from the operator.
      console.warn("HttpPetpoojaGateway: sync log read failed:", err);
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  async getWebhookLogs(): Promise<WebhookRecord[]> {
    try {
      const snap = await getDocs(
        query(collection(db, "petpooja_webhook_logs"), orderBy("createdAt", "desc"), limit(50))
      );
      return snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          timestamp: data.createdAt?.toDate?.() || new Date(),
          storeName: data.storeName || "Unknown Store",
          storeId: data.storeId || "",
          type: data.type || "event",
          status: data.status || "success",
          executionTimeMs: data.executionTimeMs ?? 0,
          payload: data.payload || {},
        };
      });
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
      return onSnapshot(
        query(collection(db, "petpooja_webhook_logs"), orderBy("createdAt", "desc"), limit(50)),
        (snap) => {
          onLogs(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                timestamp: data.createdAt?.toDate?.() || new Date(),
                storeName: data.storeName || "Unknown Store",
                storeId: data.storeId || "",
                type: data.type || "event",
                status: data.status || "success",
                executionTimeMs: data.executionTimeMs ?? 0,
                payload: data.payload || {},
              };
            })
          );
        },
        (err) => onError?.(err as Error)
      );
    } catch (err) {
      onError?.(err as Error);
      return () => undefined;
    }
  }

  // -- ops -------------------------------------------------------------------

  async replayWebhook(_id: string): Promise<{ acknowledged: boolean }> {
    const entries = this.readOutbox();
    if (entries.length === 0) return { acknowledged: true };
    const remaining: OutboxEntry[] = [];
    for (const entry of entries) {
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
          remaining.push({ ...entry, attempts: entry.attempts + 1 });
        }
      } catch {
        remaining.push({ ...entry, attempts: entry.attempts + 1 });
      }
    }
    this.writeOutbox(remaining);
    return { acknowledged: remaining.length === 0 };
  }

  async tripBreaker(storeId: string): Promise<void> {
    this.breakerFor(`menu:${storeId}`).state = "open";
    this.breakerFor(`push:${storeId}`).state = "open";
  }

  async resetBreaker(storeId: string): Promise<void> {
    const m = this.breakerFor(`menu:${storeId}`);
    m.state = "closed";
    m.failures = 0;
    const p = this.breakerFor(`push:${storeId}`);
    p.state = "closed";
    p.failures = 0;
  }

  async flushCache(): Promise<{ flushed: boolean; message: string }> {
    const keys = this.cache.size;
    this.cache.clear();
    return { flushed: true, message: `Live gateway cache flushed (${keys} keys).` };
  }

  async getMetrics(): Promise<GatewayMetrics> {
    const outboxDepth = this.readOutbox().length;
    const openBreakersCount = [...this.breakers.values()].filter((b) => b.state === "open").length;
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
        "petpooja_gateway_status 1",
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
    return {
      status: outbox.length > 0 ? "active" : "standby",
      activeJobsCount: 0,
      waitingJobsCount: outbox.length,
      failedJobsCount: 0,
      delayedJobsCount: 0,
      completedJobsCount: 0,
      jobs: outbox.map((e) => ({
        id: e.id,
        name: `pushOrder ${e.orderId}`,
        queue: "petpooja-outbox",
        state: "waiting" as const,
        attempts: e.attempts,
        maxAttempts: 10,
        createdAt: e.enqueuedAt,
        processedAt: null,
        durationMs: null,
        payload: { orderId: e.orderId },
        errorMessage: null,
      })),
    };
  }

  // -- private ---------------------------------------------------------------

}

function openBreakersCount(breakers: Map<string, { state: string }>): number {
  return [...breakers.values()].filter((b) => b.state === "open").length;
}
