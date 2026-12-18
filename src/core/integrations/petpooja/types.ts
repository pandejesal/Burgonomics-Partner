import type { Timestamp } from "firebase/firestore";
import type { PetpoojaSaveOrderPayload } from "./mapper";

export type GatewayImplementation = "live";

export interface GatewayStore {
  /** Storefront id (`stores/{id}`) — display/selection identity only. */
  id: string;
  /**
   * Server-projected partner branch id (`stores/{id}.partnerBranchId`). The
   * server keys menu sync / status / sync logs by THIS id, never by the
   * storefront id — absent only on legacy rows, where callers fall back to
   * `id`.
   */
  partnerBranchId?: string | null;
  name: string;
  address: string;
  city: string;
  area: string;
  lat: number;
  lng: number;
  phone?: string;
  imageUrl?: string | null;
  hours?: { open: string; close: string };
  isOpen?: boolean;
  isBusy?: boolean;
  isRecentlyOpened?: boolean;
  supports?: { delivery: boolean; takeaway: boolean; dineIn: boolean };
  etaMinutes?: number;
  pickupEtaMinutes?: number;
  deliveryFee?: number;
  petpoojaRestId: string;
}

export interface StoreOperationalState {
  storeId: string;
  menuVersion: string;
  lastSuccessfulVersion: string;
  lastSyncTime: string;
  webhookStatus: "standby" | "active" | "degraded" | "failing";
  /** The gateway implements only closed/open — no half-open probe path. */
  circuitBreaker: "closed" | "open";
  queueState: "idle" | "active" | "failed" | "waiting";
  retryCount: number;
  /**
   * Tri-state on purpose: the browser cannot inspect the server-held Petpooja
   * credentials, so unknown is a real answer and must not be coerced into a
   * boolean claim either way.
   */
  apiCredentialsLinked: boolean | 'unknown';
  webhookSecretLinked: boolean;
  posTerminalOnline: boolean;
}

export interface SyncReport {
  currentVersion: string;
  lastSuccessfulVersion: string;
  started: string;
  finished: string;
  duration: string;
  created: number;
  updated: number;
  deleted: number;
  categories: number;
  modifiers: number;
  errors: number;
  warnings: number;
  conflicts: number;
  simulated: boolean;
  /** Additive readiness fields (optional for deployed-client compatibility). */
  syncState?: "ok" | "degraded" | "failed" | "unknown" | null;
  degradedReasons?: string[];
  catalogueReady?: boolean | null;
  error?: string | null;
}

export type SyncLogScope = "FULL" | "INCREMENTAL" | "STOCK" | "STATUS" | "PACKAGING" | "UNKNOWN";

export type SyncLogStatus =
  | "COMPLETED"
  | "FAILED"
  | "RUNNING"
  | "PENDING"
  | "PACKAGING_FALLBACK"
  | "UNKNOWN";

export interface SyncLogRecord {
  id: string;
  storeName: string;
  storeId: string;
  scope: SyncLogScope;
  status: SyncLogStatus;
  version: string;
  /** Null when the stored row carried no usable timestamp — never fabricated. */
  startedAt: string | null;
  finishedAt: string | null;
  createdAt?: Timestamp | null;
  duration: string;
  created: number;
  updated: number;
  deleted: number;
  conflicts: number;
  error: string | null;
  simulated: boolean | null;
  source: string;
  /** Additive readiness fields (optional for deployed-client compatibility). */
  catalogueReady?: boolean | null;
  availabilityWarning?: string | null;
  prunedCount?: number | null;
  skippedPruneReason?: string | null;
  partialWrite?: boolean | null;
  syncState?: "ok" | "degraded" | "failed" | "unknown" | null;
  degradedReasons?: string[];
}

/**
 * Why a COMPLETED row is not a clean success, from its recorded readiness
 * fields. A stored `degradedReasons` (newer writers) wins; otherwise the
 * reasons are derived from the adjacent fields so older deployed rows that
 * carry them still read as degraded. Legacy rows with none of the fields
 * have no reasons — exactly the old mapping.
 */
export function syncLogDegradedReasons(log: SyncLogRecord): string[] {
  if (log.degradedReasons && log.degradedReasons.length > 0) return log.degradedReasons;
  const reasons: string[] = [];
  if (log.catalogueReady === false) reasons.push("catalogue_not_ready");
  if (log.availabilityWarning) reasons.push(`availability_warning:${log.availabilityWarning}`);
  if (log.skippedPruneReason) reasons.push(`prune_skipped:${log.skippedPruneReason}`);
  if (log.error) reasons.push("sync_error");
  if (log.partialWrite === true) reasons.push("partial_write");
  if (log.syncState === "degraded" && reasons.length === 0) reasons.push("degraded");
  return reasons;
}

/** A COMPLETED ingest whose catalogue/prune health was not clean. */
export function isDegradedSyncLog(log: SyncLogRecord): boolean {
  return log.status === "COMPLETED" && syncLogDegradedReasons(log).length > 0;
}

export interface QueueJob {
  id: string;
  name: string;
  queue: string;
  state: "active" | "waiting" | "completed" | "failed" | "delayed" | "paused";
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  processedAt: string | null;
  durationMs: number | null;
  payload: Record<string, any>;
  errorMessage: string | null;
}

export interface QueueOverview {
  status: "standby" | "active" | "paused";
  activeJobsCount: number;
  waitingJobsCount: number;
  failedJobsCount: number;
  delayedJobsCount: number;
  completedJobsCount: number;
  jobs: QueueJob[];
}

export interface GatewayHealthService {
  service: string;
  status: "healthy" | "standby" | "degraded" | "failing";
  latencyMs: number;
  details: string;
}

/** Which call path a circuit breaker guards. */
export type CircuitBreakerKind = "menu" | "push" | "global";

/**
 * One breaker as the override matrix sees it.
 *
 * W6-R3-F1: `key` is the ACTUAL map key the gateway uses (`menu:<branchId>`,
 * `push:<restId>`, `global`). The matrix used to pass `storeId` back to
 * `tripBreaker`, which re-prefixed it (`menu:menu:<branchId>`) and created a
 * phantom breaker — so the button toasted success and changed nothing. The
 * UI now hands `key` back verbatim, and `storeName`/`restId` are operator
 * labels, never the raw internal key.
 */
export interface CircuitBreakerOverride {
  /** The gateway's existing breaker key — pass this back to trip/reset. */
  key: string;
  kind: CircuitBreakerKind;
  storeId: string;
  storeName: string;
  restId: string;
  /** The gateway implements only closed/open — no half-open probe path. */
  state: "closed" | "open";
  failureCount: number;
  maxFailures: number;
}

export interface GatewayHealth {
  status: "standby" | "healthy" | "degraded";
  connected: boolean;
  message: string;
  services: GatewayHealthService[];
  circuitBreakers: CircuitBreakerOverride[];
  cacheMetrics: {
    sizeBytes: number;
    sizeFormatted: string;
    keyCount: number;
    hitRate: number;
    status: string;
  };
}

export interface WebhookRecord {
  id: string;
  /**
   * Null when the stored row carried no usable `createdAt`. The console renders
   * "not recorded" — it must never substitute the client clock for a server
   * timestamp (W8-R3-F4).
   */
  timestamp: Date | null;
  storeName: string;
  storeId: string;
  type: string;
  status: string;
  /** Null when the writer recorded no duration — never coerced to 0ms. */
  executionTimeMs: number | null;
  payload: Record<string, any>;
}

export interface GatewayMetrics {
  connectedStoresCount: number;
  totalStoresCount: number;
  syncSuccessRate: number;
  openBreakersCount: number;
  queueStatusLabel: string;
  timeSeries: Array<{
    time: string;
    latency: number;
    processingTime: number;
    volume: number;
    retries: number;
    queueGrowth: number;
  }>;
  menuSyncDuration: Array<{
    date: string;
    duration: number;
    created: number;
    updated: number;
    deleted: number;
  }>;
  prometheusText: string;
  simulated: boolean;
}

export interface GatewayAlert {
  id: string;
  type: "warning" | "error" | "info";
  title: string;
  message: string;
  timestamp: string;
}

export interface PetpoojaMenuSyncResult {
  itemsSynced: number;
  syncedAt: string;
  categoriesCount: number;
  addonGroupsCount: number;
  /** Additive readiness fields (optional for deployed-client compatibility). */
  catalogueReady?: boolean | null;
  availabilityWarning?: string | null;
  syncState?: "ok" | "degraded" | "failed" | "unknown" | null;
  degradedReasons?: string[];
  prunedCount?: number | null;
  skippedPruneReason?: string | null;
  simulated?: boolean | null;
  error?: string | null;
}

/**
 * POST /petpooja/pushOrder answers `{ success }` only
 * (functions/src/index.ts:715-729) — the server keeps the provider's KOT /
 * order id. There is deliberately NO kotNumber field: the UI must not display
 * an id the client never received, and a stray `kotNumber?: string` invited
 * exactly that.
 */
export interface PetpoojaOrderPushResult {
  acknowledged: boolean;
  payload: PetpoojaSaveOrderPayload;
}

/**
 * Store identity the breaker controls of one outlet are derived from.
 *
 * W7-R3-F2: the stores page used to call `resetBreaker(store.id)` with the
 * STOREFRONT id. Order-push breakers are keyed by the Petpooja terminal restID
 * (`push:<restId>`) and menu breakers by the server branch id, so that call
 * never reached the breaker the operator was looking at. `resetStoreBreakers`
 * takes the whole identity instead of guessing from one id.
 */
export interface PetpoojaStoreBreakerTarget {
  /** Storefront id (`stores/{id}`). */
  id: string;
  /** Server branch id — the `menu:<branchId>` identity. */
  partnerBranchId?: string | null;
  /** Petpooja terminal restID — the `push:<restId>` identity. */
  petpoojaRestId?: string | null;
}

/**
 * Narrow a replay to one outlet's queued pushes.
 *
 * Omitted = replay the whole outbox (the queues page's "retry everything"
 * action). `restId` = replay only entries whose payload carries that Petpooja
 * terminal id, leaving every other outlet's KOTs queued.
 */
export interface ReplayWebhookScope {
  restId?: string | null;
}

export interface ReplayWebhookResult {
  /**
   * True only when every entry IN SCOPE was explicitly acknowledged — entries
   * belonging to other outlets do not make a scoped replay unacknowledged.
   */
  acknowledged: boolean;
  /** Entries the POS acknowledged during this replay. */
  replayed?: number;
  /** Entries still queued after this replay, in and out of scope. */
  remaining?: number;
}

export interface PetpoojaGateway {
  readonly implementation: GatewayImplementation;
  getStores(): Promise<GatewayStore[]>;
  getStoreStatus(storeId: string): Promise<StoreOperationalState>;
  runSync(storeId: string, mode: "full" | "incremental" | "stock" | "status"): Promise<SyncReport>;
  getQueues(): Promise<QueueOverview>;
  getHealth(): Promise<GatewayHealth>;
  getSyncLogs(storeId?: string): Promise<SyncLogRecord[]>;
  getWebhookLogs(): Promise<WebhookRecord[]>;
  subscribeWebhookLogs(
    onLogs: (logs: WebhookRecord[]) => void,
    onError?: (err: Error) => void,
  ): () => void;
  replayWebhook(id: string, scope?: ReplayWebhookScope): Promise<ReplayWebhookResult>;
  /**
   * Trip/reset a breaker by its real key (`push:<restId>`, `menu:<branchId>`,
   * `global`) or by a store id (legacy shorthand: both call paths).
   */
  tripBreaker(target: string): Promise<void>;
  resetBreaker(target: string): Promise<void>;
  /**
   * Close and zero every breaker that belongs to ONE outlet, using the
   * outlet's real identities (`push:<petpoojaRestId>`, `menu:<branchId>`).
   * Returns the keys it reset, so a caller can report what actually changed
   * instead of asserting a state it never read.
   */
  resetStoreBreakers(store: PetpoojaStoreBreakerTarget): Promise<string[]>;
  flushCache(): Promise<{ flushed: boolean; message: string }>;
  getMetrics(): Promise<GatewayMetrics>;
  getAlerts(): Promise<GatewayAlert[]>;
  pushMenu(storeId: string): Promise<PetpoojaMenuSyncResult>;
  pushOrder(orderId: string, customOrder?: any, store?: any): Promise<PetpoojaOrderPushResult>;
}
