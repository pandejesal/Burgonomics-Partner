import React, { useState, useEffect, useCallback } from "react";
import { motion } from "motion/react";
import { AdminCard } from "@/admin/components/Cards";
import { AdminButton, DangerButton } from "@/admin/components/Buttons";
import { ConfirmDialog } from "@/admin/components/Utilities";
import {
  petpoojaGateway,
  type GatewayHealth,
  type GatewayStore,
  type StoreOperationalState,
  type SyncReport,
} from "@/core/integrations/petpooja";
import { useAuthStore } from "@/stores/authStore";
import { canSyncPetpoojaMenu, MENU_SYNC_DENIED_COPY } from "@/services/petpoojaMenuSyncRoles";
import {
  RefreshCw,
  Sliders,
  CheckCircle,
  Database,
  ShieldCheck,
  Zap,
  Activity,
  Trash2,
  Search,
  ArrowRight,
  Wifi,
  KeyRound,
  FileCode,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";

// Honest "no data yet" defaults — no fabricated store or metrics.
const STANDBY_STATE: StoreOperationalState = {
  storeId: "",
  menuVersion: "Standby",
  lastSuccessfulVersion: "Standby",
  lastSyncTime: "Awaiting sync",
  webhookStatus: "standby",
  circuitBreaker: "closed",
  queueState: "idle",
  retryCount: 0,
  apiCredentialsLinked: false,
  webhookSecretLinked: false,
  posTerminalOnline: false,
};

/**
 * M16: per-store operational status is fetched with `Promise.allSettled`, not
 * a bare `Promise.all` hidden inside an unreturned chain. The old inner chain
 * neither returned nor caught, so ONE store's rejection became an unhandled
 * rejection that also discarded every successful store's measured state.
 * Successful reads land in `states`, failures in `errors` (message per store).
 */
export async function loadStoreStatuses(
  storeIds: string[],
  read: (storeId: string) => Promise<StoreOperationalState>,
): Promise<{
  states: Record<string, StoreOperationalState>;
  errors: Record<string, string>;
}> {
  const settled = await Promise.allSettled(
    // Resolve the (possibly proxied) access inside the promise chain so a
    // synchronous throw is captured per store instead of escaping.
    storeIds.map((storeId) =>
      Promise.resolve()
        .then(() => read(storeId))
        .then((state) => ({ storeId, state })),
    ),
  );
  const states: Record<string, StoreOperationalState> = {};
  const errors: Record<string, string> = {};
  settled.forEach((result, index) => {
    const storeId = storeIds[index];
    if (result.status === "fulfilled") {
      states[storeId] = result.value.state;
    } else {
      const reason = result.reason;
      errors[storeId] = reason instanceof Error ? reason.message : String(reason);
    }
  });
  return { states, errors };
}

export type SyncReportOutcome = "ok" | "degraded" | "failed";

/**
 * An operation's own honest closing note (e.g. "replayed 1 KOT for REST
 * rest_1; 1 other queued order left untouched"). Operations that return a
 * SyncReport are judged by `syncReportOutcome`; anything else used to earn a
 * blanket "Success: <title> completed successfully." toast even when it had
 * replayed nothing.
 */
export interface OperationNote {
  message: string;
  tone?: "success" | "warning" | "info";
}

function isOperationNote(value: unknown): value is OperationNote {
  return (
    !!value &&
    typeof value === "object" &&
    !("errors" in (value as Record<string, unknown>)) &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

/**
 * The breaker state the gateway ACTUALLY reports for one outlet.
 *
 * W7-R3-F2: after "Reconnect Store" the page optimistically wrote
 * `circuitBreaker: "closed"` and toasted success. The row must instead show
 * what the gateway's readback says, derived from the outlet's real identities
 * (menu branch id and Petpooja REST id) — never from the storefront id alone.
 * No breaker for the outlet is the gateway's closed default (each key starts
 * closed), so "closed" is a real answer and not an assumption of success.
 */
export function reportedBreakerState(
  health: Pick<GatewayHealth, "circuitBreakers">,
  store: Pick<GatewayStore, "id" | "partnerBranchId" | "petpoojaRestId">,
): StoreOperationalState["circuitBreaker"] {
  const branchId = (store.partnerBranchId ?? "").trim() || store.id;
  const restId = (store.petpoojaRestId ?? "").trim();
  const mine = (health.circuitBreakers ?? []).filter(
    (breaker) =>
      breaker.key === `menu:${branchId}` ||
      (!!restId && breaker.key === `push:${restId}`) ||
      breaker.storeId === store.id ||
      breaker.storeId === branchId ||
      (!!restId && breaker.storeId === restId),
  );
  if (mine.some((breaker) => breaker.state === "open")) return "open";
  if (mine.some((breaker) => breaker.state === "half-open")) return "half-open";
  return "closed";
}

/** What the last report actually covered — a ping is not a synchronization. */
export type SyncReportScope = "catalogue" | "stock" | "ping";

const SYNC_REPORT_TITLE: Record<SyncReportScope, string> = {
  catalogue: "Last Synchronization Report",
  stock: "Last Stock & Availability Pull",
  ping: "Last Gateway Ping",
};

/**
 * The honest verdict for one sync report. `runSync` RESOLVES even on failure
 * (errors: 1, syncState: "failed") — the old page toasted "Success" and
 * stamped `lastSyncTime: "Just now"` / `lastSuccessfulVersion` regardless.
 * Only a clean report (errors === 0, no error text, and an ok/absent-legacy
 * syncState with no warnings) is `ok`; a degraded ingest is a warning, a
 * failed one is an error, and neither may stamp success fields.
 */
export function syncReportOutcome(
  rep: Pick<SyncReport, "errors" | "warnings" | "syncState" | "degradedReasons" | "catalogueReady" | "simulated" | "error">,
): SyncReportOutcome {
  if (rep.syncState === "failed" || (rep.errors > 0 && rep.syncState !== "degraded")) {
    return "failed";
  }
  if (
    rep.syncState === "degraded" ||
    rep.syncState === "unknown" ||
    rep.warnings > 0 ||
    rep.catalogueReady === false ||
    rep.simulated === true ||
    (rep.degradedReasons?.length ?? 0) > 0 ||
    rep.error
  ) {
    return "degraded";
  }
  if (rep.errors > 0) return "failed";
  return "ok";
}

export function PetpoojaStoresPage() {
  const [stores, setStores] = useState<GatewayStore[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStoreId, setSelectedStoreId] = useState<string>("");
  const [storeStates, setStoreStates] = useState<Record<string, StoreOperationalState>>({});
  // M16: stores whose status read failed — rendered as unavailable, never as
  // standby defaults pretending to be measured.
  const [storeStatusErrors, setStoreStatusErrors] = useState<Record<string, string>>({});
  // Null until a real sync operation runs; honest empty state.
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null);
  // Which surface produced the report: a gateway ping must never be rendered
  // with catalogue/stock mutation counters.
  const [syncReportScope, setSyncReportScope] = useState<SyncReportScope>("catalogue");
  // A failed directory read is an ERROR, not "no outlets connected": the old
  // code caught every failure into setStores([]), so a broken read looked like
  // an empty fleet forever.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoadingStores, setIsLoadingStores] = useState(true);
  // POST /petpooja/syncMenu refuses every role outside
  // brand_owner/developer/regional_manager/branch_owner. The sync controls are
  // disabled for the rest instead of dialling a guaranteed 403.
  const { user } = useAuthStore();
  const maySync = canSyncPetpoojaMenu(user?.role);

  // Manual Operations state management
  const [isOpRunning, setIsOpRunning] = useState(false);
  const [confirmOp, setConfirmOp] = useState<{
    type: string;
    title: string;
    description: string;
    action: () => Promise<void>;
  } | null>(null);

  const loadStores = useCallback(() => {
    setIsLoadingStores(true);
    setLoadError(null);
    // P0-2: the gateway Proxy throws synchronously when the flag is off —
    // defer the property access into the promise chain so the effect can
    // never escape React and hit the app-level error boundary.
    void Promise.resolve()
      .then(() => petpoojaGateway.getStores())
      .then(async (list) => {
        setStores(list);
        if (list.length > 0) {
          setSelectedStoreId((current) => current || list[0].id);
          // Pre-fetch operational states — M16: settle each read independently
          // so one failing store cannot discard the others or reject unhandled.
          const { states, errors } = await loadStoreStatuses(
            list.map((s) => s.id),
            (storeId) => petpoojaGateway.getStoreStatus(storeId),
          );
          setStoreStates(states);
          setStoreStatusErrors(errors);
        }
      })
      .catch((err: unknown) => {
        setStores([]);
        setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setIsLoadingStores(false));
  }, []);

  useEffect(() => {
    loadStores();
  }, [loadStores]);

  const selectedStore = stores.find((s) => s.id === selectedStoreId) || stores[0] || null;
  // Server branch id for sync calls (distinct from the storefront display id);
  // the storefront id is only the legacy fallback when the server sent none.
  const selectedSyncId = selectedStore
    ? selectedStore.partnerBranchId?.trim() || selectedStore.id
    : "";

  const selectedState: StoreOperationalState = selectedStore
    ? storeStates[selectedStore.id] || STANDBY_STATE
    : STANDBY_STATE;

  // Filter stores based on search query
  const filteredStores = stores.filter(
    (store) =>
      store.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      store.city.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (store.petpoojaRestId &&
        store.petpoojaRestId.toLowerCase().includes(searchQuery.toLowerCase())),
  );

  // Record a sync report; stamp success fields ONLY on a clean `ok` outcome.
  // A degraded/failed report is shown in the panel but must not move
  // `lastSyncTime`/`lastSuccessfulVersion` — those claim a successful sync.
  // A gateway ping passes `stampSyncTime: false`: the bridge answering is not
  // a catalogue pull, so the "last sync" clock must not move.
  const applySyncReport = (
    rep: SyncReport,
    stampVersion: boolean,
    options: { scope?: SyncReportScope; stampSyncTime?: boolean } = {},
  ) => {
    const scope = options.scope ?? "catalogue";
    const stampSyncTime = options.stampSyncTime ?? true;
    setSyncReport(rep);
    setSyncReportScope(scope);
    if (syncReportOutcome(rep) !== "ok" || !selectedStore) return;
    setStoreStates((prev) => ({
      ...prev,
      [selectedStore.id]: {
        ...prev[selectedStore.id],
        ...(stampVersion
          ? {
              menuVersion: rep.currentVersion,
              lastSuccessfulVersion: rep.lastSuccessfulVersion,
            }
          : {}),
        ...(stampSyncTime ? { lastSyncTime: "Just now", queueState: "idle" } : {}),
      },
    }));
  };

  const handleTriggerOperation = (
    opName: string,
    opTitle: string,
    opDescription: string,
    actionFn: () => Promise<SyncReport | OperationNote | void>,
  ) => {
    setConfirmOp({
      type: opName,
      title: opTitle,
      description: opDescription,
      action: async () => {
        setIsOpRunning(true);
        toast.info(`Executing administrative command: ${opName.toUpperCase()}`);
        try {
          const rep = await actionFn();
          // A sync report RESOLVES even when it failed/degraded — its verdict
          // decides the toast, never the mere absence of a throw.
          if (isOperationNote(rep)) {
            // The operation reports its own measured result (nothing replayed,
            // N left queued, readback state) — never a blanket "Success".
            const tone = rep.tone ?? "success";
            toast[tone](rep.message);
          } else if (rep && typeof rep === "object" && "errors" in rep) {
            const outcome = syncReportOutcome(rep);
            const reasons = (rep.degradedReasons ?? []).filter(Boolean).join(", ");
            if (outcome === "ok") {
              toast.success(`Success: ${opTitle} completed successfully.`);
            } else if (outcome === "degraded") {
              toast.warning(
                `Completed with warnings: ${opTitle} finished degraded (errors: ${rep.errors}` +
                  `${reasons ? `; ${reasons}` : ""})${rep.error ? ` — ${rep.error}` : ""}.`,
              );
            } else {
              toast.error(
                `Failed: ${opTitle} did not sync (errors: ${rep.errors}` +
                  `${rep.error ? ` — ${rep.error}` : ""}).`,
              );
            }
          } else {
            toast.success(`Success: ${opTitle} completed successfully.`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Operation failed";
          toast.error(`Failed: ${msg}`);
        } finally {
          setIsOpRunning(false);
        }
      },
    });
  };

  return (
    <div className="space-y-6">
      {/* Filters and search bar */}
      <div className="flex flex-col sm:flex-row gap-4 items-center justify-between">
        <div className="relative w-full sm:w-96 font-sans">
          <Search size={15} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            placeholder="Search stores by name, city, or Restaurant ID..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-11 pr-4 py-2.5 bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800 rounded-2xl text-xs font-bold font-sans outline-none focus:border-emerald-500 transition-colors"
          />
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-gray-400">
            Total match: {filteredStores.length} stores
          </span>
        </div>
      </div>

      {/* A failed directory read is shown as an error with a retry — never as
          an empty "no outlets" state (api-contract-audit item 5). */}
      {loadError && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900/40 bg-red-50/40 dark:bg-red-950/10 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertTriangle className="w-5 h-5 text-red-500 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-black text-red-700 dark:text-red-300 uppercase tracking-wide">
                Store directory could not be loaded
              </p>
              <p className="text-[11px] font-semibold text-red-600/90 dark:text-red-300/80 mt-0.5 break-words">
                {loadError}
              </p>
            </div>
          </div>
          <AdminButton variant="outline" size="sm" onClick={loadStores} isLoading={isLoadingStores}>
            <RefreshCw size={12} />
            <span>Retry</span>
          </AdminButton>
        </div>
      )}

      {/* Main Grid View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT / TOP Pane: Store Cards Grid */}
        <div className="lg:col-span-7 space-y-4">
          <span className="block text-xs font-bold text-gray-400 uppercase tracking-wider">
            Connected Terminal Fleet ({filteredStores.length})
          </span>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {filteredStores.map((store) => {
              const statusError = storeStatusErrors[store.id];
              // M16: an unmeasured store says so — no standby defaults dressed
              // up as a live operational state.
              if (statusError) {
                return (
                  <motion.div
                    key={store.id}
                    className="rounded-[20px] p-5 border border-red-200 dark:border-red-900/40 bg-red-50/40 dark:bg-red-950/10 text-left"
                  >
                    <h4 className="text-xs font-black text-gray-900 dark:text-white truncate">
                      {store.name}
                    </h4>
                    <p className="text-[10px] font-bold text-gray-400 mt-0.5 uppercase tracking-wider font-mono">
                      ID: {store.petpoojaRestId || "N/A"}
                    </p>
                    <p className="text-[10px] font-bold text-red-600 dark:text-red-400 mt-2">
                      Operational status unavailable — {statusError}. Reload to retry this store.
                    </p>
                  </motion.div>
                );
              }
              const state = storeStates[store.id] || selectedState;
              const isSelected = selectedStoreId === store.id;

              return (
                <motion.div
                  key={store.id}
                  whileHover={{ y: -3 }}
                  transition={{ duration: 0.15 }}
                  onClick={() => setSelectedStoreId(store.id)}
                  className={`rounded-[20px] p-5 border text-left cursor-pointer transition-all duration-200 shadow-sm relative overflow-hidden ${
                    isSelected
                      ? "border-primary bg-primary/[0.02] dark:border-accent dark:bg-accent/[0.02] ring-2 ring-[#0E4825]/5 dark:ring-accent/10"
                      : "border-gray-100 dark:border-gray-800/80 bg-white dark:bg-[#1A1A1A] hover:border-gray-200"
                  }`}
                >
                  {/* Subtle selection visual indicator */}
                  {isSelected && (
                    <div className="absolute top-0 right-0 h-10 w-10 overflow-hidden">
                      <div className="absolute top-1 right-1 h-3 w-3 rounded-full bg-primary dark:bg-accent animate-pulse" />
                    </div>
                  )}

                  <div className="space-y-3 font-sans">
                    <div>
                      <h4 className="text-xs font-black text-gray-900 dark:text-white truncate">
                        {store.name}
                      </h4>
                      <p className="text-[10px] font-bold text-gray-400 mt-0.5 uppercase tracking-wider font-mono">
                        ID: {store.petpoojaRestId || "N/A"}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[10px] font-bold border-t border-b border-gray-50 dark:border-gray-800/40 py-2 mt-2 font-mono">
                      <div>
                        <span className="text-gray-400 block uppercase">Version</span>
                        <span className="text-gray-700 dark:text-gray-200">
                          {state.menuVersion}
                        </span>
                      </div>
                      <div>
                        <span className="text-gray-400 block uppercase">Last Sync</span>
                        <span className="text-gray-700 dark:text-gray-200 truncate">
                          {state.lastSyncTime}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[9px] font-black uppercase tracking-wider font-mono">
                      {/* Webhook badge */}
                      <span
                        className={`px-2 py-0.5 rounded-md ${
                          state.webhookSecretLinked
                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/10 dark:text-emerald-400"
                            : "bg-amber-50 text-amber-700 dark:bg-amber-950/10 dark:text-amber-400"
                        }`}
                      >
                        WEBHOOK: {state.webhookSecretLinked ? "ACTIVE" : "STANDBY"}
                      </span>

                      {/* Circuit breaker state */}
                      <span
                        className={`px-2 py-0.5 rounded-md ${
                          state.circuitBreaker === "closed"
                            ? "bg-primary/5 text-primary dark:bg-emerald-500/10 dark:text-emerald-400"
                            : state.circuitBreaker === "half-open"
                              ? "bg-amber-50 text-amber-600"
                              : "bg-red-50 text-red-600"
                        }`}
                      >
                        CB: {state.circuitBreaker}
                      </span>

                      {/* POS link */}
                      <span
                        className={`px-2 py-0.5 rounded-md flex items-center gap-1 ${
                          state.posTerminalOnline
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-50 text-amber-700 dark:bg-amber-950/10 dark:text-amber-400"
                        }`}
                      >
                        <Wifi size={8} />
                        {state.posTerminalOnline ? "ONLINE" : "STANDBY"}
                      </span>
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t border-gray-50 dark:border-gray-800/40 mt-1">
                      <span className="text-[10px] font-bold text-gray-400 uppercase">
                        Retries:{" "}
                        <span className="font-bold text-gray-800 dark:text-gray-200">
                          {state.retryCount}
                        </span>
                      </span>
                      <span className="text-[10px] text-gray-400 flex items-center gap-1 hover:text-primary font-black uppercase">
                        <span>Details</span>
                        <ArrowRight size={10} />
                      </span>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        </div>

        {/* RIGHT / BOTTOM Pane: store controls & operations */}
        <div className="lg:col-span-5 space-y-6">
          <span className="block text-xs font-bold text-gray-400 tracking-wider">
            Petpooja store controls
          </span>

          {selectedStore ? (
          <AdminCard
            title={selectedStore.name}
            subtitle={`Integrated with POS node terminal ${selectedStore.petpoojaRestId || "N/A"}`}
            extra={
              <span
                className={`px-3 py-1 rounded-full text-[10px] font-black uppercase font-mono ${
                  selectedState.apiCredentialsLinked === true
                    ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                    : selectedState.apiCredentialsLinked === 'unknown'
                      ? 'bg-gray-500/10 text-gray-600 dark:text-gray-300'
                      : 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
                }`}
              >
                {selectedState.apiCredentialsLinked === true
                  ? 'GATEWAY LIVE'
                  : selectedState.apiCredentialsLinked === 'unknown'
                    ? 'GATEWAY UNVERIFIED'
                    : 'GATEWAY STANDBY'}
              </span>
            }
          >
            {/* Split Details info */}
            <div className="space-y-5 font-sans">
              {/* Credentials mapping */}
              <div className="grid grid-cols-2 gap-4 border-b border-gray-50 dark:border-gray-800/50 pb-4">
                <div className="space-y-1">
                  <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                    API KEY MAPPING
                  </span>
                  <div className="flex items-center gap-1.5 text-xs font-bold text-gray-700 dark:text-gray-300">
                    <KeyRound size={13} className="text-primary dark:text-emerald-400" />
                    <span>
                      {selectedState.apiCredentialsLinked === true
                        ? 'CONFIGURED'
                        : selectedState.apiCredentialsLinked === 'unknown'
                          ? 'UNVERIFIED'
                          : 'STANDBY'}
                    </span>
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                    WEBHOOK SECRET
                  </span>
                  <div className="flex items-center gap-1.5 text-xs font-bold text-gray-700 dark:text-gray-300">
                    <ShieldCheck size={13} className="text-emerald-600" />
                    <span>{selectedState.webhookSecretLinked ? "VALIDATED" : "STANDBY"}</span>
                  </div>
                </div>
              </div>

              {/* Version mapping */}
              <div className="grid grid-cols-2 gap-4 border-b border-gray-50 dark:border-gray-800/50 pb-4">
                <div className="space-y-1">
                  <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                    CURRENT MENU VERSION
                  </span>
                  <div className="flex items-center gap-1.5 text-xs font-bold font-mono text-primary dark:text-emerald-400">
                    <FileCode size={13} />
                    <span>{selectedState.menuVersion}</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                    LAST SOLID SUCCESS
                  </span>
                  <div className="flex items-center gap-1.5 text-xs font-bold font-mono text-gray-600 dark:text-gray-400">
                    <CheckCircle size={13} />
                    <span>{selectedState.lastSuccessfulVersion}</span>
                  </div>
                </div>
              </div>

              {/* Active Sync mutations overview */}
              {!syncReport ? (
              <div className="p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-dashed border-gray-200 dark:border-gray-800/50 text-xs text-gray-500">
                No sync run yet this session — trigger an operation below for a live report.
              </div>
              ) : (
              <div className="p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800/50 space-y-3 font-sans text-xs">
                <div className="flex justify-between items-center font-bold">
                  <span className="text-primary dark:text-emerald-400 uppercase text-[10px] tracking-wider">
                    {SYNC_REPORT_TITLE[syncReportScope]}
                  </span>
                  <span className="font-mono text-[10px]">{syncReport.duration}</span>
                </div>

                {syncReportScope === "ping" ? (
                  <div className="rounded-xl border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-3 text-[11px] font-semibold text-gray-600 dark:text-gray-300">
                    {syncReportOutcome(syncReport) === "ok"
                      ? "GET /health answered. This is a reachability check only — no menu, stock or credential state was pulled."
                      : "GET /health did not answer. No menu or stock data was pulled by this check."}
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-2 text-[10px] font-bold font-mono text-center pt-1">
                      <div className="p-2 bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800/80 rounded-xl">
                        <span className="text-gray-400 block text-[9px] uppercase">Created</span>
                        <span className="text-emerald-600 text-sm font-black">
                          {syncReport.created}
                        </span>
                      </div>
                      <div className="p-2 bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800/80 rounded-xl">
                        <span className="text-gray-400 block text-[9px] uppercase">Updated</span>
                        <span className="text-accent dark:text-accent-light text-sm font-black">{syncReport.updated}</span>
                      </div>
                      <div className="p-2 bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800/80 rounded-xl">
                        <span className="text-gray-400 block text-[9px] uppercase">Deleted</span>
                        <span className="text-red-500 text-sm font-black">{syncReport.deleted}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[10px] font-semibold text-gray-500 pt-1">
                      <div className="flex justify-between">
                        <span>Categories Updated</span>
                        <span className="font-bold text-gray-800 dark:text-gray-200">
                          {syncReport.categories}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Modifiers Updated</span>
                        <span className="font-bold text-gray-800 dark:text-gray-200">
                          {syncReport.modifiers}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Sync Warnings</span>
                        <span className="font-bold text-amber-500">{syncReport.warnings}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>Sync Errors</span>
                        <span className={`font-bold ${syncReport.errors > 0 ? "text-red-500" : "text-gray-800 dark:text-gray-200"}`}>
                          {syncReport.errors}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Menu Conflicts</span>
                        <span className="font-bold text-gray-800 dark:text-gray-200">
                          {syncReport.conflicts}
                        </span>
                      </div>
                    </div>
                  </>
                )}

                {syncReportOutcome(syncReport) !== "ok" && (
                  <div
                    role="alert"
                    className={`rounded-xl border px-3 py-2 text-[11px] font-semibold ${
                      syncReportOutcome(syncReport) === "failed"
                        ? "border-red-200 bg-red-50/60 text-red-700 dark:border-red-900/40 dark:bg-red-950/10 dark:text-red-300"
                        : "border-amber-200 bg-amber-50/60 text-amber-700 dark:border-amber-900/40 dark:bg-amber-950/10 dark:text-amber-300"
                    }`}
                  >
                    {syncReportOutcome(syncReport) === "failed"
                      ? `Sync failed — ${syncReport.errors} error(s)${syncReport.error ? `: ${syncReport.error}` : ""}. Last successful sync unchanged.`
                      : `Sync completed with warnings${(syncReport.degradedReasons ?? []).length > 0 ? `: ${(syncReport.degradedReasons ?? []).join(", ")}` : ""}${syncReport.error ? ` — ${syncReport.error}` : ""}. Not stamped as a clean success.`}
                  </div>
                )}
              </div>
              )}

              {/* MANUAL OPERATIONS GRID */}
              <div className="space-y-3">
                <span className="block text-[10px] font-black text-gray-400 uppercase tracking-wider">
                  Operational Control Switches (Admin Only)
                </span>

                <div className="grid grid-cols-2 gap-3">
                  <AdminButton
                    variant="outline"
                    size="sm"
                    className="justify-start gap-2"
                    isLoading={isOpRunning}
                    disabled={!maySync}
                    title={!maySync ? MENU_SYNC_DENIED_COPY : undefined}
                    onClick={() =>
                      handleTriggerOperation(
                        "full sync",
                        "Run Full Catalog Sync",
                        "Rebuild the entire store menu structure via Petpooja gateway. This triggers a full catalog synchronization and persists audit logs.",
                        async () => {
                          const rep = await petpoojaGateway.runSync(selectedSyncId, "full");
                          applySyncReport(rep, true);
                          return rep;
                        },
                      )
                    }
                  >
                    <RefreshCw size={12} />
                    <span>Full Menu Sync</span>
                  </AdminButton>

                  <AdminButton
                    variant="outline"
                    size="sm"
                    className="justify-start gap-2"
                    isLoading={isOpRunning}
                    disabled={!maySync}
                    title={!maySync ? MENU_SYNC_DENIED_COPY : undefined}
                    onClick={() =>
                      handleTriggerOperation(
                        "incremental sync",
                        "Run Incremental Sync",
                        "Fetch items with modified flags only via the Petpooja gateway.",
                        async () => {
                          const rep = await petpoojaGateway.runSync(
                            selectedSyncId,
                            "incremental",
                          );
                          applySyncReport(rep, false);
                          return rep;
                        },
                      )
                    }
                  >
                    <Sliders size={12} />
                    <span>Incremental Sync</span>
                  </AdminButton>

                  <AdminButton
                    variant="outline"
                    size="sm"
                    className="justify-start gap-2"
                    isLoading={isOpRunning}
                    onClick={() =>
                      handleTriggerOperation(
                        "stock & availability pull",
                        "Pull Stock & Availability",
                        "Pull the Petpooja catalogue and its item availability flags through POST /petpooja/syncMenu, then reconcile stock with the Burgonomics catalog. An empty pull is reported as degraded, never as a successful sync.",
                        async () => {
                          const rep = await petpoojaGateway.runSync(selectedSyncId, "stock");
                          applySyncReport(rep, false, { scope: "stock" });
                          return rep;
                        },
                      )
                    }
                  >
                    <Database size={12} />
                    <span>Stock &amp; Availability</span>
                  </AdminButton>

                  <AdminButton
                    variant="outline"
                    size="sm"
                    className="justify-start gap-2"
                    isLoading={isOpRunning}
                    onClick={() =>
                      handleTriggerOperation(
                        "gateway ping",
                        "Ping Gateway",
                        "Call GET /health to check whether the Functions bridge answers. Reachability only: no menu or stock data is pulled by this check.",
                        async () => {
                          const rep = await petpoojaGateway.runSync(selectedSyncId, "status");
                          applySyncReport(rep, false, { scope: "ping", stampSyncTime: false });
                          return rep;
                        },
                      )
                    }
                  >
                    <Wifi size={12} />
                    <span>Ping Gateway</span>
                  </AdminButton>

                  <AdminButton
                    variant="outline"
                    size="sm"
                    className="justify-start gap-2"
                    isLoading={isOpRunning}
                    onClick={() =>
                      handleTriggerOperation(
                        "refresh cache",
                        "Invalidate Menu Cache",
                        "Flush local Petpooja cache for this store.",
                        async () => {
                          await petpoojaGateway.flushCache();
                        },
                      )
                    }
                  >
                    <Activity size={12} />
                    <span>Refresh Cache</span>
                  </AdminButton>

                  <AdminButton
                    variant="outline"
                    size="sm"
                    className="justify-start gap-2"
                    isLoading={isOpRunning}
                    onClick={() =>
                      handleTriggerOperation(
                        "replay queued pushes",
                        "Replay This Store's Queued Pushes",
                        "Re-post queued KOT pushes for THIS store's Petpooja terminal (matched by its REST id). Queued orders for other outlets are left untouched.",
                        async () => {
                          const restId = (selectedStore.petpoojaRestId ?? "").trim();
                          if (!restId) {
                            throw new Error(
                              "This store has no linked Petpooja REST id, so its queued pushes cannot be scoped — nothing was replayed.",
                            );
                          }
                          const res = await petpoojaGateway.replayWebhook(selectedStore.id, {
                            restId,
                          });
                          const replayed = res.replayed ?? 0;
                          const remaining = res.remaining ?? 0;
                          if (replayed === 0 && res.acknowledged) {
                            return {
                              tone: "info" as const,
                              message:
                                remaining > 0
                                  ? `No queued KOT for REST ${restId} — nothing was replayed. ${remaining} queued order(s) for other outlets were left untouched.`
                                  : `No queued KOT for REST ${restId} — the outbox is empty, so nothing was replayed.`,
                            };
                          }
                          if (!res.acknowledged) {
                            return {
                              tone: "warning" as const,
                              message: `Replay reached REST ${restId}: ${replayed} acknowledged, ${remaining} still queued (the POS did not confirm the rest).`,
                            };
                          }
                          return {
                            tone: "success" as const,
                            message:
                              remaining > 0
                                ? `Replayed ${replayed} queued KOT(s) for REST ${restId}. ${remaining} queued order(s) for other outlets were left untouched.`
                                : `Replayed ${replayed} queued KOT(s) for REST ${restId}. The outbox is now empty.`,
                          };
                        },
                      )
                    }
                  >
                    <Zap size={12} />
                    <span>Replay Store Queue</span>
                  </AdminButton>

                  <DangerButton
                    size="sm"
                    className="justify-start gap-2 border-red-200 hover:bg-red-50"
                    isLoading={isOpRunning}
                    onClick={() =>
                      handleTriggerOperation(
                        "clear cache",
                        "Purge Gateway Cache State",
                        "Forcefully delete cached metadata, token mappings and metrics from local cache.",
                        async () => {
                          await petpoojaGateway.flushCache();
                        },
                      )
                    }
                  >
                    <Trash2 size={12} />
                    <span>Purge Cache</span>
                  </DangerButton>

                  <AdminButton
                    variant="ghost"
                    size="sm"
                    className="justify-start gap-2 bg-primary/5 hover:bg-primary/10 text-primary"
                    isLoading={isOpRunning}
                    onClick={() =>
                      handleTriggerOperation(
                        "reconnect store",
                        "Reset Breaker & Reconnect Store",
                        "Close this outlet's circuit breakers (menu sync and order push) by its real identities, then re-read the gateway's reported state. Nothing is claimed until the readback arrives.",
                        async () => {
                          const keys = await petpoojaGateway.resetStoreBreakers({
                            id: selectedStore.id,
                            partnerBranchId: selectedStore.partnerBranchId ?? null,
                            petpoojaRestId: selectedStore.petpoojaRestId ?? null,
                          });
                          // Read the state back — the row shows what the gateway
                          // reports, never an optimistic "closed".
                          const health = await petpoojaGateway.getHealth();
                          const circuitBreaker = reportedBreakerState(health, selectedStore);
                          setStoreStates((prev) => ({
                            ...prev,
                            [selectedStore.id]: {
                              ...(prev[selectedStore.id] ?? {
                                ...STANDBY_STATE,
                                storeId: selectedStore.id,
                              }),
                              circuitBreaker,
                            },
                          }));
                          return {
                            tone: circuitBreaker === "closed" ? ("success" as const) : ("warning" as const),
                            message:
                              `Closed ${keys.length} breaker(s) for this outlet (${keys.join(", ")}). ` +
                              `Gateway readback: breaker ${circuitBreaker}.`,
                          };
                        },
                      )
                    }
                  >
                    <Wifi size={12} />
                    <span>Reconnect Store</span>
                  </AdminButton>
                </div>
              </div>
            </div>
          </AdminCard>
          ) : loadError ? (
            <div className="p-4 rounded-2xl bg-red-50/40 dark:bg-red-950/10 border border-red-200 dark:border-red-900/40 text-xs text-red-600 dark:text-red-300 font-semibold">
              Store list unavailable — the control room needs a successful directory read that
              failed above. Retry the load; nothing here is known to be disconnected.
            </div>
          ) : isLoadingStores ? (
            <div className="p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-dashed border-gray-200 dark:border-gray-800/50 text-xs text-gray-500">
              Loading the store directory…
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-dashed border-gray-200 dark:border-gray-800/50 text-xs text-gray-500">
              No Petpooja stores connected yet — connect a store to manage sync, cache, and circuit breakers.
            </div>
          )}
        </div>
      </div>

      {/* Confirmation dialogues */}
      {confirmOp && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setConfirmOp(null)}
          onConfirm={() => {
            void confirmOp.action();
            setConfirmOp(null);
          }}
          title={`${confirmOp.title}?`}
          description={confirmOp.description}
          confirmLabel="Execute Command"
        />
      )}
    </div>
  );
}
